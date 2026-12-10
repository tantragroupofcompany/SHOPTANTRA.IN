import { prisma } from './prisma';
import { hasValidDatabaseUrl } from './databaseUrl';

/**
 * Creates the marketplace tables (CommissionRule, SellerSettlement) and their
 * indexes/constraints. Idempotent and safe to run on every cold start.
 */
export async function ensureMarketplaceTables(): Promise<void> {
  if (!hasValidDatabaseUrl()) {
    console.warn('[db-bootstrap] Skipping marketplace table bootstrap: DATABASE_URL is missing or invalid in this environment.');
    return;
  }

  const statements: string[] = [
    `CREATE TABLE IF NOT EXISTS "CommissionRule" (
        "id" TEXT NOT NULL,
        "scope" TEXT NOT NULL DEFAULT 'GLOBAL',
        "category" TEXT,
        "productId" TEXT,
        "sellerId" TEXT,
        "rate" DOUBLE PRECISION NOT NULL,
        "isActive" BOOLEAN NOT NULL DEFAULT true,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "CommissionRule_pkey" PRIMARY KEY ("id")
    )`,
    `CREATE TABLE IF NOT EXISTS "SellerSettlement" (
        "id" TEXT NOT NULL,
        "orderId" TEXT NOT NULL,
        "sellerId" TEXT NOT NULL,
        "paymentId" TEXT,
        "grossAmount" DOUBLE PRECISION NOT NULL,
        "commissionPercent" DOUBLE PRECISION NOT NULL,
        "commissionAmount" DOUBLE PRECISION NOT NULL,
        "sellerAmount" DOUBLE PRECISION NOT NULL,
        "transferId" TEXT,
        "status" TEXT NOT NULL DEFAULT 'PENDING',
        "failureReason" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "SellerSettlement_pkey" PRIMARY KEY ("id")
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "SellerSettlement_orderId_key" ON "SellerSettlement"("orderId")`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "SellerSettlement_paymentId_key" ON "SellerSettlement"("paymentId")`,
    `CREATE INDEX IF NOT EXISTS "SellerSettlement_sellerId_idx" ON "SellerSettlement"("sellerId")`,
    `CREATE INDEX IF NOT EXISTS "SellerSettlement_status_idx" ON "SellerSettlement"("status")`,
  // --- DownloadAnalytics: marketplace download telemetry ---
  // The Prisma model long existed, but the table was never created in production,
  // so /api/download threw "Could not find the table 'public.DownloadAnalytics'".
  // Idempotent: safe to re-run on every cold start.
  `CREATE TABLE IF NOT EXISTS "DownloadAnalytics" (
      "id"           TEXT PRIMARY KEY DEFAULT gen_random_uuid(),
      "platform"     TEXT NOT NULL,
      "url"          TEXT NOT NULL,
      "userAgent"    TEXT,
      "downloadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE INDEX IF NOT EXISTS "DownloadAnalytics_platform_idx" ON "DownloadAnalytics" ("platform")`,
  `CREATE INDEX IF NOT EXISTS "DownloadAnalytics_downloadedAt_idx" ON "DownloadAnalytics" ("downloadedAt")`,
  // --- AuditLog: corporate & moderation audit trail ---
  `CREATE TABLE IF NOT EXISTS "AuditLog" (
      "id"         TEXT PRIMARY KEY DEFAULT gen_random_uuid(),
      "operation"  TEXT NOT NULL,
      "model"      TEXT NOT NULL,
      "targetId"   TEXT,
      "actor"      TEXT,
      "reason"     TEXT,
      "before"     JSONB,
      "after"      JSONB,
      "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE INDEX IF NOT EXISTS "AuditLog_operation_model_idx" ON "AuditLog" ("operation", "model")`,
  `CREATE INDEX IF NOT EXISTS "AuditLog_createdAt_idx" ON "AuditLog" ("createdAt")`,
  // --- Review unique constraint (one review per user per product) ---
  `DO $$
  DECLARE
    dup_count INTEGER;
  BEGIN
    SELECT COUNT(*) INTO dup_count
    FROM (
      SELECT "productId", "userId"
      FROM "Review"
      GROUP BY "productId", "userId"
      HAVING COUNT(*) > 1
    ) d;
    IF dup_count = 0 AND NOT EXISTS (
      -- Prisma db push can enforce the same rule with a standalone unique index.
      SELECT 1 FROM pg_index
      WHERE indrelid = '"Review"'::regclass AND indisunique AND indisvalid
        AND indpred IS NULL AND indnkeyatts = 2
        AND pg_get_indexdef(indexrelid, 1, true) = '"productId"'
        AND pg_get_indexdef(indexrelid, 2, true) = '"userId"'
    ) THEN
      ALTER TABLE "Review" ADD CONSTRAINT "Review_productId_userId_key" UNIQUE ("productId", "userId");
    END IF;
  END $$;`,
  // --- Refund & WebhookEvent tables (Enterprise Razorpay Gateway) ---
  `CREATE TABLE IF NOT EXISTS "Refund" (
      "id" TEXT NOT NULL,
      "orderId" TEXT NOT NULL,
      "paymentId" TEXT NOT NULL,
      "razorpayRefundId" TEXT,
      "amount" DOUBLE PRECISION NOT NULL,
      "currency" TEXT NOT NULL DEFAULT 'INR',
      "status" TEXT NOT NULL DEFAULT 'PENDING',
      "speed" TEXT NOT NULL DEFAULT 'normal',
      "reason" TEXT,
      "notes" TEXT,
      "initiatedBy" TEXT,
      "failureReason" TEXT,
      "processedAt" TIMESTAMP(3),
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "Refund_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "Refund_razorpayRefundId_key" ON "Refund"("razorpayRefundId")`,
  `CREATE INDEX IF NOT EXISTS "Refund_orderId_idx" ON "Refund"("orderId")`,
  `CREATE INDEX IF NOT EXISTS "Refund_paymentId_idx" ON "Refund"("paymentId")`,
  `CREATE INDEX IF NOT EXISTS "Refund_status_idx" ON "Refund"("status")`,
  `CREATE TABLE IF NOT EXISTS "WebhookEvent" (
      "id" TEXT NOT NULL,
      "eventId" TEXT NOT NULL,
      "gateway" TEXT NOT NULL DEFAULT 'RAZORPAY',
      "eventType" TEXT NOT NULL,
      "razorpayOrderId" TEXT,
      "razorpayPaymentId" TEXT,
      "razorpayRefundId" TEXT,
      "signatureVerified" BOOLEAN NOT NULL DEFAULT false,
      "status" TEXT NOT NULL DEFAULT 'RECEIVED',
      "payload" TEXT,
      "errorMessage" TEXT,
      "processedAt" TIMESTAMP(3),
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "WebhookEvent_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "WebhookEvent_eventId_key" ON "WebhookEvent"("eventId")`,
  `CREATE INDEX IF NOT EXISTS "WebhookEvent_eventType_idx" ON "WebhookEvent"("eventType")`,
  `CREATE INDEX IF NOT EXISTS "WebhookEvent_razorpayOrderId_idx" ON "WebhookEvent"("razorpayOrderId")`,
  `CREATE INDEX IF NOT EXISTS "WebhookEvent_razorpayPaymentId_idx" ON "WebhookEvent"("razorpayPaymentId")`,
];

  for (const sql of statements) {
    try {
      await prisma.$executeRawUnsafe(sql);
    } catch (error: any) {
      console.error('[db-bootstrap] Table statement failed:', error?.message || error);
    }
  }

  try {
    await prisma.$executeRawUnsafe(`
      DO $$
      BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SellerSettlement_orderId_fkey') THEN
              ALTER TABLE "SellerSettlement" ADD CONSTRAINT "SellerSettlement_orderId_fkey"
                  FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SellerSettlement_sellerId_fkey') THEN
              ALTER TABLE "SellerSettlement" ADD CONSTRAINT "SellerSettlement_sellerId_fkey"
                  FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SellerSettlement_paymentId_fkey') THEN
              ALTER TABLE "SellerSettlement" ADD CONSTRAINT "SellerSettlement_paymentId_fkey"
                  FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Refund_orderId_fkey') THEN
              ALTER TABLE "Refund" ADD CONSTRAINT "Refund_orderId_fkey"
                  FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Refund_paymentId_fkey') THEN
              ALTER TABLE "Refund" ADD CONSTRAINT "Refund_paymentId_fkey"
                  FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
          END IF;
      END $$;
    `);
  } catch (error: any) {
    console.error('[db-bootstrap] Constraint bootstrap failed:', error?.message || error);
  }
}