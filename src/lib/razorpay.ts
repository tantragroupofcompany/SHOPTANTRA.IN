import crypto from 'crypto';
import Razorpay from 'razorpay';
import { prisma } from './prisma';

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export const SUPPORTED_CURRENCY = 'INR' as const;

/**
 * Built-in platform promotional coupons matching AppContext.tsx.
 * Database `Coupon` records are also checked dynamically in `validateCouponDiscount`.
 */
const PLATFORM_PROMO_PERCENTS: Record<string, number> = {
  SHOPTANTRA10: 10,
  WELCOME: 20,
  FESTIVE50: 50,
};

export interface RazorpayClientConfig {
  keyId: string;
  keySecret: string;
  client: Razorpay;
}

/**
 * Create a server-side Razorpay SDK instance.
 * Never exposes RAZORPAY_KEY_SECRET to callers that serialize responses to clients.
 */
export function getRazorpayConfig(): RazorpayClientConfig | null {
  const keyId = String(process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = String(process.env.RAZORPAY_KEY_SECRET || '').trim();
  const testOnly = process.env.VERCEL_ENV === 'preview' || process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development';
  if (!keyId || !keySecret || (testOnly && !keyId.startsWith('rzp_test_'))) {
    return null;
  }
  return {
    keyId,
    keySecret,
    client: new Razorpay({
      key_id: keyId,
      key_secret: keySecret,
    }),
  };
}

export function getRazorpayWebhookSecret(): string {
  return String(process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
}

/**
 * Constant-time hex signature comparison to prevent timing side-channels.
 */
export function timingSafeHexCompare(expectedHex: string, providedHex: string): boolean {
  if (!expectedHex || !providedHex) return false;
  const expected = expectedHex.trim().toLowerCase();
  const provided = providedHex.trim().toLowerCase();
  if (!/^[a-f0-9]+$/.test(expected) || !/^[a-f0-9]+$/.test(provided)) {
    return false;
  }
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Verify Razorpay Checkout payment signature:
 * HMAC-SHA256(key_secret, `${razorpay_order_id}|${razorpay_payment_id}`).
 */
export function verifyRazorpayPaymentSignature(params: {
  orderId: string;
  paymentId: string;
  signature: string;
  secret?: string;
}): boolean {
  const secret = (params.secret ?? process.env.RAZORPAY_KEY_SECRET ?? '').trim();
  if (!secret || !params.orderId || !params.paymentId || !params.signature) {
    return false;
  }
  const generated = crypto
    .createHmac('sha256', secret)
    .update(`${params.orderId}|${params.paymentId}`)
    .digest('hex');
  return timingSafeHexCompare(generated, params.signature);
}

/**
 * Verify Razorpay Webhook signature using raw request body:
 * HMAC-SHA256(webhook_secret, rawBody).
 */
export function verifyRazorpayWebhookSignature(params: {
  rawBody: string;
  signature: string;
  secret?: string;
}): boolean {
  const secret = (params.secret ?? getRazorpayWebhookSecret()).trim();
  if (!secret || !params.rawBody || !params.signature) {
    return false;
  }
  const expected = crypto
    .createHmac('sha256', secret)
    .update(params.rawBody)
    .digest('hex');
  return timingSafeHexCompare(expected, params.signature);
}

/**
 * Mask a UPI VPA so no full PII handle is stored or returned in admin/buyer logs.
 */
export function maskUpiVpa(vpa?: string | null): string | null {
  if (!vpa || typeof vpa !== 'string') return null;
  const atIndex = vpa.indexOf('@');
  if (atIndex <= 0) return '***';
  const local = vpa.slice(0, atIndex);
  const handle = vpa.slice(atIndex);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***${handle}`;
}

/**
 * Infer popular UPI app name from VPA handle when available (informational only).
 */
export function inferUpiAppFromVpa(vpa?: string | null): string | null {
  if (!vpa || typeof vpa !== 'string') return null;
  const lower = vpa.toLowerCase();
  if (/@(ybl|ibl|axl)\b/.test(lower)) return 'PhonePe';
  if (/@ok(axis|hdfcbank|icici|sbi)\b/.test(lower)) return 'Google Pay';
  if (/@paytm\b|@pt(axis|hdfc|sbi|yes)\b/.test(lower)) return 'Paytm';
  if (/@upi\b/.test(lower)) return 'BHIM / UPI';
  return 'UPI';
}

/**
 * Extract safe, non-sensitive display metadata from a Razorpay payment entity.
 */
export function extractPaymentMethodDetails(paymentEntity: any): {
  method: string;
  displayMethod: string;
  details: Record<string, unknown>;
} {
  const rawMethod = String(paymentEntity?.method || 'razorpay').toLowerCase();
  const upiVpa = paymentEntity?.vpa || paymentEntity?.upi?.vpa || null;
  const upiFlow = paymentEntity?.upi?.flow || null; // intent, collect, qr
  const upiApp = rawMethod === 'upi' ? inferUpiAppFromVpa(upiVpa) : null;

  const card = paymentEntity?.card || null;
  const acquirer = paymentEntity?.acquirer_data || {};

  const details: Record<string, unknown> = {
    method: rawMethod,
    upiApp: upiApp || undefined,
    upiFlow: upiFlow || undefined,
    vpaMasked: upiVpa ? maskUpiVpa(upiVpa) : undefined,
    cardNetwork: card?.network || undefined,
    cardType: card?.type || undefined,
    cardLast4: card?.last4 || undefined,
    bank: paymentEntity?.bank || undefined,
    wallet: paymentEntity?.wallet || undefined,
    rrn: acquirer?.rrn || undefined,
    upiTransactionId: acquirer?.upi_transaction_id || undefined,
    bankTransactionId: acquirer?.bank_transaction_id || undefined,
    feeInr: typeof paymentEntity?.fee === 'number' ? round2(paymentEntity.fee / 100) : undefined,
    taxInr: typeof paymentEntity?.tax === 'number' ? round2(paymentEntity.tax / 100) : undefined,
  };

  let displayMethod = rawMethod.toUpperCase();
  if (rawMethod === 'upi') {
    displayMethod = upiApp ? `UPI (${upiApp})` : 'UPI';
  } else if (rawMethod === 'card') {
    displayMethod = card?.network ? `CARD (${card.network})` : 'CARD';
  } else if (rawMethod === 'netbanking') {
    displayMethod = paymentEntity?.bank ? `NETBANKING (${paymentEntity.bank})` : 'NETBANKING';
  } else if (rawMethod === 'wallet') {
    displayMethod = paymentEntity?.wallet ? `WALLET (${paymentEntity.wallet})` : 'WALLET';
  } else if (!paymentEntity?.method) {
    displayMethod = 'RAZORPAY';
  }

  return {
    method: rawMethod,
    displayMethod,
    details,
  };
}

/**
 * Validate coupon discount server-side against DB Coupon table and platform promos.
 */
export async function resolveServerDiscount(params: {
  couponCode?: string | null;
  clientDiscountAmount?: number;
  subtotal: number;
  sellerIds: string[];
}): Promise<{ couponCode: string | null; discountAmount: number }> {
  const { couponCode, clientDiscountAmount = 0, subtotal, sellerIds } = params;
  const normalizedCode = typeof couponCode === 'string' ? couponCode.trim().toUpperCase() : '';

  if (!normalizedCode) {
    if (clientDiscountAmount > 0) {
      throw new Error('Coupon code is required when claiming a discount.');
    }
    return { couponCode: null, discountAmount: 0 };
  }

  // 1. Check active database coupon first
  try {
    const dbCoupon = await prisma.coupon.findUnique({
      where: { code: normalizedCode },
    });
    if (dbCoupon) {
      if (String(dbCoupon.status).toLowerCase() !== 'active') {
        throw new Error(`Coupon "${normalizedCode}" is no longer active.`);
      }
      if (dbCoupon.expiryDate && new Date(dbCoupon.expiryDate).getTime() < Date.now()) {
        throw new Error(`Coupon "${normalizedCode}" has expired.`);
      }
      if (subtotal < Number(dbCoupon.minSpend || 0)) {
        throw new Error(`Coupon "${normalizedCode}" requires a minimum spend of ₹${dbCoupon.minSpend}.`);
      }
      if (dbCoupon.sellerId && sellerIds.length > 0 && !sellerIds.includes(dbCoupon.sellerId)) {
        throw new Error(`Coupon "${normalizedCode}" does not apply to items in your cart.`);
      }
      const computed =
        String(dbCoupon.discountType).toLowerCase() === 'percentage'
          ? Math.round(subtotal * (Number(dbCoupon.discountValue) / 100))
          : round2(Math.min(subtotal, Number(dbCoupon.discountValue)));
      return { couponCode: normalizedCode, discountAmount: Math.min(subtotal, Math.max(0, computed)) };
    }
  } catch (err: any) {
    // Re-throw explicit coupon validation errors; swallow only schema-unavailable errors
    if (err?.message?.startsWith('Coupon ')) throw err;
  }

  // 2. Fallback to built-in platform promo codes (matches AppContext.tsx)
  const promoPct = PLATFORM_PROMO_PERCENTS[normalizedCode];
  if (promoPct) {
    const computed = Math.round(subtotal * (promoPct / 100));
    return { couponCode: normalizedCode, discountAmount: Math.min(subtotal, Math.max(0, computed)) };
  }

  throw new Error(`Invalid coupon code "${normalizedCode}".`);
}

/**
 * Split a numeric total proportionally across buckets so the parts sum EXACTLY
 * to the target total (rounded to 2 decimal places).
 */
export function allocateProportionally(total: number, weights: number[]): number[] {
  if (weights.length === 0) return [];
  if (weights.length === 1) return [round2(total)];
  const weightSum = weights.reduce((acc, w) => acc + Math.max(0, w), 0);
  if (weightSum <= 0) {
    const even = round2(total / weights.length);
    const arr = weights.map(() => even);
    const diff = round2(total - arr.reduce((a, b) => a + b, 0));
    arr[0] = round2(arr[0] + diff);
    return arr;
  }
  const allocated = weights.map((w) => round2((total * Math.max(0, w)) / weightSum));
  const allocatedSum = round2(allocated.reduce((a, b) => a + b, 0));
  const remainder = round2(total - allocatedSum);
  if (remainder !== 0) {
    allocated[0] = round2(allocated[0] + remainder);
  }
  return allocated;
}
