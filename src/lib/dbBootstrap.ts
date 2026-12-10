/**
 * Self-healing database schema bootstrap.
 *
 * The production database sits behind Supabase's PgBouncer pooler where
 * `prisma migrate deploy` cannot run (it needs session-level advisory locks).
 * This module applies the additive marketplace DDL directly through Prisma at
 * runtime, once per server process, before critical flows touch new tables.
 *
 * Every statement is additive + idempotent and failures are caught so startup
 * is never blocked.
 */

import { prisma } from './prisma';
import { hasDatabaseUrl } from './databaseUrl';
import { dbErrorReason } from './authUtils';

/**
 * Reasons that mean the database itself is unreachable (as opposed to one
 * statement failing). Every remaining statement would fail identically, so the
 * bootstrap aborts after the first one instead of retrying all of them — which
 * is what made a dead database turn a login attempt into a 20s+ hang.
 */
const CONNECTION_FAILURE_REASONS = new Set([
  'pooler_tenant_unresolved',
  'credentials_rejected',
  'credentials_placeholder',
  'unreachable',
]);

const globalForSchema = global as unknown as { __shoptantraSchemaReady?: Promise<void> };

// `hasDatabaseUrl` normalises the configured value first (see lib/databaseUrl.ts),
// so a dashboard value pasted as `DATABASE_URL="postgresql://..."` no longer
// makes the bootstrap think the database is unconfigured.
function hasValidDatabaseUrl(): boolean {
  return hasDatabaseUrl();
}

const STATEMENTS: string[] = [
  `ALTER TABLE "Seller" ADD COLUMN IF NOT EXISTS "razorpayLinkedAccountId" TEXT`,
  `ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "commissionPercent" DOUBLE PRECISION`,
  // --- Product approval workflow (admin Products screen) ---
  // `approvalStatus` stays NULL for rows created before this column existed, and
  // the polyfill derives their state from `status` (ACTIVE ⇒ APPROVED) so no
  // historical row is rewritten here.
  `ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "approvalStatus" TEXT`,
  `ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "videoUrl" TEXT`,
  `ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "isFeatured" BOOLEAN NOT NULL DEFAULT false`,
  // --- Account enable/disable (admin Users screen) ---
  // Existing accounts stay active: the default backfills every row with true.
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "isActive" BOOLEAN NOT NULL DEFAULT true`,
  `ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "refundAmount" DOUBLE PRECISION NOT NULL DEFAULT 0`,
  `ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "refundStatus" TEXT`,
  `ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "platformAmount" DOUBLE PRECISION NOT NULL DEFAULT 0`,
  `ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "sellerTransferAmount" DOUBLE PRECISION NOT NULL DEFAULT 0`,
  `ALTER TABLE "Commission" ADD COLUMN IF NOT EXISTS "grossAmount" DOUBLE PRECISION`,
  `ALTER TABLE "Commission" ADD COLUMN IF NOT EXISTS "transferId" TEXT`,
  `ALTER TABLE "Commission" ADD COLUMN IF NOT EXISTS "failureReason" TEXT`,
  `ALTER TABLE "Commission" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP`,
  // --- Company logo + marketplace telemetry ---
  // GlobalSettings.parentCompanyLogoUrl is declared in schema.prisma but was never
  // added to a migration, so it is MISSING in production. A default full-row SELECT
  // throws P2022 ("column does not exist"); inside the checkout transaction that
  // aborted the tx and surfaced downstream as a 500 on commission.create (25P02).
  // Self-heal on every cold start behind Supabase's pooler.
  `ALTER TABLE "GlobalSettings" ADD COLUMN IF NOT EXISTS "parentCompanyLogoUrl" TEXT`,
  // --- Shipping Xpress integration (Phase 8/9) — supplier pickup → carrier ---
  // Applied at runtime because production runs behind Supabase's pooler where
  // `prisma migrate deploy` cannot take its advisory locks. Every statement is
  // additive + idempotent, so re-running on each cold start is safe.
  `ALTER TABLE "PickupAddress" ADD COLUMN IF NOT EXISTS "pickupLocationId" TEXT`,
  `ALTER TABLE "PickupAddress" ADD COLUMN IF NOT EXISTS "verificationStatus" TEXT NOT NULL DEFAULT 'PENDING'`,
  `ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "length" DOUBLE PRECISION`,
  `ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "width" DOUBLE PRECISION`,
  `ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "height" DOUBLE PRECISION`,
  `ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "declaredValue" DOUBLE PRECISION`,
  `ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "provider" TEXT NOT NULL DEFAULT 'MASTER_ACCOUNT'`,
  `ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "providerShipmentId" TEXT`,
  `ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "providerOrderId" TEXT`,
  `ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "paymentMode" TEXT`,
  `ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "clientRef" TEXT`,
  `ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "failureReason" TEXT`,
  `ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "rawResponse" JSONB`,
  `ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "lastProviderSyncAt" TIMESTAMP(3)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "Shipment_providerShipmentId_key" ON "Shipment" ("providerShipmentId") WHERE "providerShipmentId" IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "Shipment_clientRef_key" ON "Shipment" ("clientRef") WHERE "clientRef" IS NOT NULL AND "clientRef" <> ''`,
  // --- Buyer Address table (additive, idempotent) ---
  `CREATE TABLE IF NOT EXISTS "Address" (
    "id"           TEXT NOT NULL,
    "userId"       TEXT NOT NULL,
    "label"        TEXT NOT NULL,
    "fullName"     TEXT,
    "phone"        TEXT,
    "addressLine1" TEXT NOT NULL,
    "addressLine2" TEXT,
    "city"         TEXT NOT NULL,
    "state"        TEXT NOT NULL,
    "country"      TEXT NOT NULL DEFAULT 'India',
    "pincode"      TEXT NOT NULL,
    "isDefault"    BOOLEAN NOT NULL DEFAULT false,
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Address_pkey" PRIMARY KEY ("id")
  )`,
  `DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Address_userId_fkey') THEN
       ALTER TABLE "Address" ADD CONSTRAINT "Address_userId_fkey"
         FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
     END IF;
   END $$`,
  `CREATE INDEX IF NOT EXISTS "Address_userId_idx" ON "Address" ("userId")`,
  // --- Permanent Seller ID + registration PDF records (additive, idempotent) ---
  `ALTER TABLE "Seller" ADD COLUMN IF NOT EXISTS "sellerId" TEXT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "Seller_sellerId_key" ON "Seller" ("sellerId") WHERE "sellerId" IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS "SellerIdCounter" (
     "date"      TEXT NOT NULL,
     "lastSeq"   INTEGER NOT NULL DEFAULT 0,
     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     CONSTRAINT "SellerIdCounter_pkey" PRIMARY KEY ("date")
   )`,
  `CREATE TABLE IF NOT EXISTS "SellerDocument" (
     "id"                 TEXT NOT NULL,
     "sellerProfileId"    TEXT NOT NULL,
     "sellerBusinessId"   TEXT,
     "documentType"       TEXT NOT NULL DEFAULT 'SELLER_REGISTRATION_PDF',
     "storageKey"         TEXT,
     "documentVersion"    INTEGER NOT NULL DEFAULT 1,
     "generationStatus"   TEXT NOT NULL DEFAULT 'PENDING',
     "generatedAt"        TIMESTAMP(3),
     "lastDeliveryStatus" TEXT,
     "createdAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     "updatedAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     CONSTRAINT "SellerDocument_pkey" PRIMARY KEY ("id")
   )`,
  `DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SellerDocument_sellerProfileId_fkey') THEN
       ALTER TABLE "SellerDocument" ADD CONSTRAINT "SellerDocument_sellerProfileId_fkey"
         FOREIGN KEY ("sellerProfileId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;
     END IF;
   END $$`,
  `CREATE INDEX IF NOT EXISTS "SellerDocument_sellerProfileId_idx" ON "SellerDocument" ("sellerProfileId")`,
  `CREATE INDEX IF NOT EXISTS "SellerDocument_generationStatus_idx" ON "SellerDocument" ("generationStatus")`,
  // --- Enterprise Razorpay Payment Gateway columns & indexes ---
  `ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "checkoutGroupId" TEXT`,
  `ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "razorpayOrderId" TEXT`,
  `ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "couponCode" TEXT`,
  `CREATE INDEX IF NOT EXISTS "Order_checkoutGroupId_idx" ON "Order"("checkoutGroupId")`,
  `CREATE INDEX IF NOT EXISTS "Order_razorpayOrderId_idx" ON "Order"("razorpayOrderId")`,
  `ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "currency" TEXT NOT NULL DEFAULT 'INR'`,
  `ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "methodDetails" TEXT`,
  `ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "refundedAmount" DOUBLE PRECISION NOT NULL DEFAULT 0`,
  `ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "refundStatus" TEXT`,
  `ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT`,
  `ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "checkoutGroupId" TEXT`,
  `ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "failureCode" TEXT`,
  `ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "failureReason" TEXT`,
  `ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "authorizedAt" TIMESTAMP(3)`,
  `ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "capturedAt" TIMESTAMP(3)`,
  `ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "failedAt" TIMESTAMP(3)`,
  `DROP INDEX IF EXISTS "Payment_razorpayOrderId_key"`,
  `DROP INDEX IF EXISTS "Payment_razorpayPaymentId_key"`,
  `CREATE INDEX IF NOT EXISTS "Payment_razorpayOrderId_idx" ON "Payment"("razorpayOrderId")`,
  `CREATE INDEX IF NOT EXISTS "Payment_razorpayPaymentId_idx" ON "Payment"("razorpayPaymentId")`,
  `CREATE INDEX IF NOT EXISTS "Payment_checkoutGroupId_idx" ON "Payment"("checkoutGroupId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "Payment_idempotencyKey_key" ON "Payment"("idempotencyKey")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "Payment_orderId_razorpayPaymentId_key" ON "Payment"("orderId", "razorpayPaymentId")`,
  `ALTER TABLE "SellerSettlement" ADD COLUMN IF NOT EXISTS "refundAdjustment" DOUBLE PRECISION NOT NULL DEFAULT 0`,
  `ALTER TABLE "SellerSettlement" ADD COLUMN IF NOT EXISTS "netSellerAmount" DOUBLE PRECISION`,
];

export async function applyStatements(): Promise<void> {
  if (!hasValidDatabaseUrl()) {
    console.warn('[db-bootstrap] Skipping schema bootstrap: DATABASE_URL is missing or invalid in this environment.');
    return;
  }

  let applied = 0;
  let connectionFailed = false;
  for (const sql of STATEMENTS) {
    try {
      await prisma.$executeRawUnsafe(sql);
      applied += 1;
    } catch (error: any) {
      const reason = dbErrorReason(error);
      if (CONNECTION_FAILURE_REASONS.has(reason)) {
        console.error(`[db-bootstrap] Aborting schema bootstrap: database not reachable (${reason}).`);
        connectionFailed = true;
        break;
      }
      console.error('[db-bootstrap] Statement failed:', error?.message || error);
    }
  }

  if (connectionFailed) {
    // Clear the ready flag so the next request retries once the database is
    // reachable again. Callers fall through to their own query, which reports
    // the outage through the normal error classifier.
    globalForSchema.__shoptantraSchemaReady = undefined;
    return;
  }

  await createMarketplaceTables();
  console.log(`[db-bootstrap] Marketplace schema ensured (${applied}/${STATEMENTS.length} column statements applied).`);
}

async function createMarketplaceTables(): Promise<void> {
  // implemented in dbBootstrapTables.ts to keep this module small
  const { ensureMarketplaceTables } = await import('./dbBootstrapTables');
  await ensureMarketplaceTables();
}

async function bootstrapInternal(): Promise<void> {
  try {
    await applyStatements();
  } catch (error: any) {
    console.error('[db-bootstrap] Unexpected bootstrap error:', error);
    globalForSchema.__shoptantraSchemaReady = undefined;
  }
}

export function ensureSchema(): Promise<void> {
  if (!globalForSchema.__shoptantraSchemaReady) {
    console.log('[db-bootstrap] Ensuring marketplace schema...');
    globalForSchema.__shoptantraSchemaReady = bootstrapInternal();
  }
  return globalForSchema.__shoptantraSchemaReady ?? Promise.resolve();
}