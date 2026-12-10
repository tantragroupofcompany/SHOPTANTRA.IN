-- SHOPTANTRA Enterprise Razorpay Payment Gateway Migration
-- Date: 2026-12-10
-- Additive & idempotent: safe to run repeatedly on PostgreSQL / Supabase PgBouncer.

-- 1. Order additions
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "checkoutGroupId" TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "razorpayOrderId" TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "couponCode" TEXT;

CREATE INDEX IF NOT EXISTS "Order_checkoutGroupId_idx" ON "Order"("checkoutGroupId");
CREATE INDEX IF NOT EXISTS "Order_razorpayOrderId_idx" ON "Order"("razorpayOrderId");

-- 2. Payment additions & multi-seller index alignment
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "currency" TEXT NOT NULL DEFAULT 'INR';
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "methodDetails" TEXT;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "refundedAmount" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "refundStatus" TEXT;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "checkoutGroupId" TEXT;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "failureCode" TEXT;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "failureReason" TEXT;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "authorizedAt" TIMESTAMP(3);
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "capturedAt" TIMESTAMP(3);
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "failedAt" TIMESTAMP(3);

-- Allow multi-seller sub-orders to share the same Razorpay order/payment IDs while remaining unique per (orderId, razorpayPaymentId)
DROP INDEX IF EXISTS "Payment_razorpayOrderId_key";
DROP INDEX IF EXISTS "Payment_razorpayPaymentId_key";
CREATE INDEX IF NOT EXISTS "Payment_razorpayOrderId_idx" ON "Payment"("razorpayOrderId");
CREATE INDEX IF NOT EXISTS "Payment_razorpayPaymentId_idx" ON "Payment"("razorpayPaymentId");
CREATE INDEX IF NOT EXISTS "Payment_checkoutGroupId_idx" ON "Payment"("checkoutGroupId");
CREATE UNIQUE INDEX IF NOT EXISTS "Payment_idempotencyKey_key" ON "Payment"("idempotencyKey");
CREATE UNIQUE INDEX IF NOT EXISTS "Payment_orderId_razorpayPaymentId_key" ON "Payment"("orderId", "razorpayPaymentId");

-- 3. SellerSettlement refund adjustments
ALTER TABLE "SellerSettlement" ADD COLUMN IF NOT EXISTS "refundAdjustment" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "SellerSettlement" ADD COLUMN IF NOT EXISTS "netSellerAmount" DOUBLE PRECISION;

-- 4. Refund table
CREATE TABLE IF NOT EXISTS "Refund" (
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
);

CREATE UNIQUE INDEX IF NOT EXISTS "Refund_razorpayRefundId_key" ON "Refund"("razorpayRefundId");
CREATE INDEX IF NOT EXISTS "Refund_orderId_idx" ON "Refund"("orderId");
CREATE INDEX IF NOT EXISTS "Refund_paymentId_idx" ON "Refund"("paymentId");
CREATE INDEX IF NOT EXISTS "Refund_status_idx" ON "Refund"("status");

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Refund_orderId_fkey') THEN
        ALTER TABLE "Refund" ADD CONSTRAINT "Refund_orderId_fkey"
            FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Refund_paymentId_fkey') THEN
        ALTER TABLE "Refund" ADD CONSTRAINT "Refund_paymentId_fkey"
            FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- 5. WebhookEvent table (idempotent webhook log)
CREATE TABLE IF NOT EXISTS "WebhookEvent" (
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
);

CREATE UNIQUE INDEX IF NOT EXISTS "WebhookEvent_eventId_key" ON "WebhookEvent"("eventId");
CREATE INDEX IF NOT EXISTS "WebhookEvent_eventType_idx" ON "WebhookEvent"("eventType");
CREATE INDEX IF NOT EXISTS "WebhookEvent_razorpayOrderId_idx" ON "WebhookEvent"("razorpayOrderId");
CREATE INDEX IF NOT EXISTS "WebhookEvent_razorpayPaymentId_idx" ON "WebhookEvent"("razorpayPaymentId");
