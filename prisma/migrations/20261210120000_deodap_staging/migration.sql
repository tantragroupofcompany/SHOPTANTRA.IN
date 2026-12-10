BEGIN;
-- CreateTable
CREATE TABLE IF NOT EXISTS "DeoDapImport" (
    "id" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "authorizationRef" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "expectedProducts" INTEGER NOT NULL,
    "expectedSkus" INTEGER NOT NULL,
    "processed" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'READY',
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeoDapImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "DeoDapRow" (
    "importId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "sku" TEXT,
    "productKey" TEXT,
    "data" JSONB,
    "error" TEXT,

    CONSTRAINT "DeoDapRow_pkey" PRIMARY KEY ("importId","number")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DeoDapImport_sellerId_digest_expectedProducts_expectedSkus__key" ON "DeoDapImport"("sellerId", "digest", "expectedProducts", "expectedSkus", "authorizationRef");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "DeoDapRow_importId_productKey_idx" ON "DeoDapRow"("importId", "productKey");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DeoDapRow_importId_sku_key" ON "DeoDapRow"("importId", "sku");

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "DeoDapImport" ADD CONSTRAINT "DeoDapImport_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "DeoDapRow" ADD CONSTRAINT "DeoDapRow_importId_fkey" FOREIGN KEY ("importId") REFERENCES "DeoDapImport"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "DeoDapRow" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DeoDapImport" ENABLE ROW LEVEL SECURITY;
DO $$ DECLARE role_name text; BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE "DeoDapImport", "DeoDapRow" FROM %I', role_name);
    END IF;
  END LOOP;
END $$;
COMMIT;
