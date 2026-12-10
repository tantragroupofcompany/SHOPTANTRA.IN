import { nextOrderNumbers } from './orderNumbers';
import { checkoutGst } from './money';
import { isProductPubliclyVisible } from './productPolicy';
import { MasterCourierService } from './masterCourierService';
import { prisma } from './prisma';
import { sendOrderConfirmationAlert } from './alerts';
import {
  resolveServerDiscount,
} from './razorpay';

/**
 * The ONLY payment methods ShopTantra supports.
 *
 * Cashfree and PhonePe were removed from the product: their integrations were
 * never fully configured in production and their checkout/reconcile paths are
 * gone (src/app/api/checkout/cashfree, .../phonepe and the matching webhooks
 * have been deleted). A request naming one of them is REJECTED — it is never
 * silently downgraded to Razorpay, because that would take no money while
 * creating a PAID order.
 */
export const SUPPORTED_GATEWAYS = ['RAZORPAY', 'COD'] as const;
export type SupportedGateway = (typeof SUPPORTED_GATEWAYS)[number];

/**
 * Payment methods that used to exist and are now retired. Requests naming these
 * must fail loudly via `isRetiredGateway()` (see `processVerifiedOrder` and
 * POST /api/checkout/verify) instead of falling through.
 */
export const RETIRED_GATEWAYS = ['CASHFREE', 'PHONEPE'] as const;

export function isRetiredGateway(value: unknown): boolean {
  const key = String(value || '').trim().toUpperCase();
  return (RETIRED_GATEWAYS as readonly string[]).includes(key);
}

interface ProcessOrderParams {
  gateway: SupportedGateway;
  transactionReference: string;
  amount: number;
  orderData: {
    buyerId: string;
    buyerName?: string;
    buyerEmail?: string;
    buyerPhone?: string;
    sellerId: string;
    couponCode?: string;
    subtotal: number;
    shippingAmount: number;
    taxAmount: number;
    discountAmount: number;
    totalAmount: number;
    items: Array<{
      productId: string;
      title: string;
      price: number;
      quantity: number;
      category?: string;
    }>;
    shippingAddress: any;
  };
  method?: string;
  // Free-form diagnostic payload. The Payment.gatewayLogs column is a String?
  // in the Prisma schema, so this is ALWAYS serialized with
  // serializeGatewayLogs() before the payment.create call — never written raw.
  gatewayLogs?: unknown;
}

/**
 * Serialize the gateway diagnostic payload for the Payment.gatewayLogs column.
 *
 * Prisma declares gatewayLogs as `String?`, so passing a raw object throws
 * "Invalid prisma.payment.create() invocation ... Expected String or Null,
 * provided Object" and aborts the whole checkout transaction. Every write
 * path (COD default, COD with caller logs, Razorpay verification, Razorpay
 * webhook) funnels through here so none of them can repeat that failure.
 *
 * - null/undefined/'' → a default `{ verifiedAt }` envelope (never null, so
 *   the payment row always carries an audit trace).
 * - string → passed through unchanged (already schema-compatible).
 * - anything else → JSON.stringify; on circular/unserializable input falls
 *   back to a safe envelope instead of throwing.
 */
export function serializeGatewayLogs(value: unknown): string {
  if (value == null) {
    return JSON.stringify({ verifiedAt: new Date().toISOString() });
  }
  if (typeof value === 'string') {
    return value === ''
      ? JSON.stringify({ verifiedAt: new Date().toISOString() })
      : value;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify({
      verifiedAt: new Date().toISOString(),
      note: 'gatewayLogs payload was not JSON-serializable',
    });
  }
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Resolve the fallback commission rate OUTSIDE the checkout transaction.
 *
 * Product-agnostic priority:
 *   1. CATEGORY CommissionRule
 *   2. GLOBAL  CommissionRule
 *   3. GlobalSettings.defaultCommissionRate
 *
 * Returns `null` (never throws) if no rule/setting can be read - e.g. a
 * not-yet-migrated production DB. The caller then falls back to the per-seller
 * rate, so a missing table/column degrades gracefully instead of 500ing.
 *
 * CRITICAL: this runs on the STANDALONE `prisma` client, never on `tx`. Postgres
 * aborts the entire transaction the instant any statement inside an interactive
 * transaction throws (error 25P02). These reads previously ran on `tx`; when
 * GlobalSettings.parentCompanyLogoUrl was missing in production, Prisma's default
 * full-row SELECT threw P2022 and poisoned the transaction, which then made the
 * subsequent `commission.create` fail with 25P02. Selecting only the column we
 * actually need makes the lookup robust even if sibling columns drift.
 */
export async function resolveFallbackCommissionRate(client: any, category: string): Promise<number | null> {
  try {
    const categoryRule = await client.commissionRule.findFirst({
      where: { scope: 'CATEGORY', category, isActive: true },
    });
    if (categoryRule) return Number(categoryRule.rate);
  } catch (e) {
    console.warn('Commission (category rule) lookup fell back:', e);
  }
  try {
    const globalRule = await client.commissionRule.findFirst({
      where: { scope: 'GLOBAL', isActive: true },
    });
    if (globalRule) return Number(globalRule.rate);
  } catch (e) {
    console.warn('Commission (global rule) lookup fell back:', e);
  }
  try {
    const settings = await client.globalSettings.findUnique({
      where: { id: 'settings' },
      select: { defaultCommissionRate: true },
    });
    if (settings && settings.defaultCommissionRate != null) {
      return Number(settings.defaultCommissionRate);
    }
  } catch (e) {
    console.warn('Commission (global settings) lookup fell back:', e);
  }
  return null;
}

export async function processVerifiedOrder(params: ProcessOrderParams) {
  const { gateway, transactionReference, amount, orderData, method, gatewayLogs } = params;

  // HARD STOP for retired gateways. This processor writes PAID orders and
  // settlement ledgers, so a Cashfree/PhonePe call must never reach it — the
  // money was never collected by ShopTantra.
  if (isRetiredGateway(gateway) || isRetiredGateway(method)) {
    throw Object.assign(
      new Error('Payment method is no longer supported. Use Razorpay or Cash on Delivery.'),
      { code: 'GATEWAY_RETIRED', status: 410 }
    );
  }

  // Prepaid orders are fulfilled only by confirmRazorpayPayment after capture verification.
  if (gateway !== 'COD' || (method && method !== 'COD')) throw new Error('Verified capture required.');

  try {
    // Make sure the marketplace schema (settlement ledger etc.) exists
    const { ensureSchema } = await import('./dbBootstrap');
    await ensureSchema();

    // 1. Check for duplicate payments in the DB
    const existingPayment = await prisma.payment.findUnique({
      where: { transactionReference },
    });

    if (existingPayment) {
      // `Payment.transactionReference` is UNIQUE, so a reference that already
      // has a payment row is spent: the request has already been processed and
      // must never create a second order, a second ledger row, or decrement
      // the stock twice.
      //
      // The old guard only skipped when `status === 'PAID'`. A COD payment is
      // `PENDING` (the cash is collected on delivery, so it is never PAID at
      // checkout time), so a retried COD request fell straight through to
      // `tx.payment.create()` and crashed on the unique constraint:
      //   P2002: Unique constraint failed on the fields: (`transactionReference`)
      // The buyer then saw "Unable to process this order" for an order that
      // had in fact been created. The reference is now consumed by ANY status.
      //
      // A FAILED payment is skipped as well: the unique constraint would make a
      // second row impossible anyway, and re-running the whole fulfilment
      // transaction for a reference that already produced an order would
      // double-count the ledger.
      console.warn(
        `Payment with reference ${transactionReference} already processed (status=${existingPayment.status}). Skipping duplicate.`
      );

      // Return the order that was already created so the caller can show the
      // customer their existing order instead of an empty receipt.
      const existingOrder = existingPayment.orderId
        ? await prisma.order.findUnique({ where: { id: existingPayment.orderId } })
        : null;

      if (!existingOrder || existingOrder.buyerId !== orderData.buyerId) throw new Error('Order reference unavailable.');
      return {
        success: true,
        message: 'Duplicate payment skipped',
        alreadyProcessed: true,
        data: existingOrder
          ? { order: existingOrder, payment: existingPayment }
          : { payment: existingPayment },
        order: existingOrder ?? undefined,
        payment: existingPayment,
      };
    }

    const {
      buyerId,
      buyerName = 'Customer Account',
      buyerEmail = 'customer@my-shop.in',
      buyerPhone = '9999999999',
      items: cartItems,
      shippingAddress,
    } = orderData;

    if (!Array.isArray(cartItems) || !cartItems.length || !/^\d{6}$/.test(shippingAddress?.pincode)) {
      throw new Error('Invalid cart or delivery address.');
    }
    const products = await prisma.product.findMany({where:{id:{in:cartItems.map(i => i.productId)}}});
    const validated = cartItems.map(item => {
      const p = products.find(row => row.id === item.productId);
      if (!p || !isProductPubliclyVisible(p) || !Number.isSafeInteger(item.quantity) || item.quantity <= 0)
        throw new Error('Invalid order item.');
      return {productId:p.id, sellerId:p.sellerId, price:p.price, weight:p.weight || 0.5,
        category:p.category, title:p.title, quantity:item.quantity};
    });
    const goods = round2(validated.reduce((sum, i) => sum + i.price * i.quantity, 0));
    const {discountAmount: discount} = await resolveServerDiscount({couponCode:orderData.couponCode,
      clientDiscountAmount:orderData.discountAmount, subtotal:goods, sellerIds:validated.map(i => i.sellerId)});
    const tax = checkoutGst(goods - discount);
    const rates = await Promise.all(validated.map(i => MasterCourierService.calculateRates('', shippingAddress.pincode,
      i.weight * i.quantity, 'COD', i.price * i.quantity)));
    const shipping = rates.reduce((sum,r) => {
      const eligible = r.find(option => option.isCodSupported);
      if (!eligible) throw new Error('COD delivery is unavailable.');
      return sum + eligible.rate;
    },0);
    const total = round2(goods - discount + tax + shipping);
    if (goods !== round2(orderData.subtotal) || orderData.discountAmount !== discount ||
        orderData.taxAmount !== tax || orderData.shippingAmount !== shipping ||
        round2(orderData.totalAmount) !== total || round2(amount) !== total) throw new Error('Order total changed.');
    const {buildSellerBuckets} = await import('./razorpayOrderService');
    const buckets = buildSellerBuckets({items:validated, shippingAmount:shipping, taxAmount:tax, discountAmount:discount});
    const groupId = crypto.randomUUID();
    const commissions = await Promise.all(buckets.map(b => resolveFallbackCommissionRate(prisma, b.items[0].category || 'General')));
    const results = await prisma.$transaction(async (tx) => {
      // 1. Ensure User profile exists.
      //    The upsert create branch MUST include all required fields (password is NOT NULL).
      //    For authenticated buyers the user row already exists (update path).
      //    For edge-case guest/anonymous IDs we generate a locked placeholder password
      //    so the record can be created without exposing a usable credential.
      //
      //    SECURITY: the update branch must NOT overwrite an EXISTING account's
      //    identity from the request body. `buyerName`/`buyerPhone` come from the
      //    checkout form, so before this was pinned to the session (buyerAuth) an
      //    attacker could post someone else's user id together with their own name
      //    and phone and silently rewrite that customer's profile. A real account
      //    is now left completely untouched; only the guest rows this processor
      //    creates itself get their details filled in.
      const { hashPassword: hp } = await import('./authUtils');
      const lockedPassword = hp(`LOCKED_${buyerId}_${Date.now()}`);
      const existingUser = await tx.user.findUnique({
        where: { id: buyerId },
        select: { id: true },
      });
      let user;
      if (existingUser) {
        user = await tx.user.findUniqueOrThrow({ where: { id: buyerId } });
      } else {
        // Avoid unique email collisions when creating a placeholder guest buyer row
        // (e.g. if an unregistered shopper enters an email belonging to an existing account).
        const emailOwner = await tx.user.findUnique({
          where: { email: buyerEmail },
          select: { id: true },
        });
        const safeEmail = emailOwner
          ? `guest+${Date.now()}_${Math.floor(Math.random() * 10000)}@shoptantra.in`
          : buyerEmail;
        user = await tx.user.create({
          data: {
            id: buyerId,
            email: safeEmail,
            password: lockedPassword,
            fullName: buyerName,
            phone: buyerPhone,
            role: 'BUYER',
          },
        });
      }

      const numbers = await nextOrderNumbers(tx, buckets.length);
      const rows = [];
      for (const [index, bucket] of buckets.entries()) {
        const {sellerId:effectiveSellerId, items, subtotal, taxAmount, shippingAmount, discountAmount, totalAmount} = bucket;
        const fallbackCommissionRate = commissions[index];
        const dbProducts = await tx.product.findMany({where:{sellerId:effectiveSellerId, id:{in:items.map(i => i.productId)}}});
        const productMap = new Map(dbProducts.map(p => [p.id,p]));
        const seller = await tx.seller.findUnique({
          where: { id: effectiveSellerId },
          include: { pickupAddress: true }
        });
        if (!seller) {
          throw new Error(`Seller profile with ID ${effectiveSellerId} not found.`);
        }

        for (const item of items) {
          const dbProduct = productMap.get(item.productId);
          if (!dbProduct) {
            throw new Error(`Product "${item.title}" was not found in the catalogue.`);
          }
          if (!isProductPubliclyVisible(dbProduct) || dbProduct.price !== item.price) {
            throw new Error(`Product "${dbProduct.title}" is currently unavailable.`);
          }
          // SECURITY: quantity is browser-supplied and was only ever compared with
          // `> stock`. A NEGATIVE quantity therefore slipped through: it satisfied
          // `quantity > stock`, produced a negative line total, and - because the
          // stock write below uses `decrement` - INVENTED stock (-3 became +3).
          // A fractional quantity likewise corrupted the ledger. Require a
          // positive whole number before anything is computed or written.
          const qty = Number(item.quantity);
          if (!Number.isInteger(qty) || qty <= 0) {
            throw new Error(
              `Invalid quantity for "${dbProduct.title}". Quantity must be a positive whole number.`
            );
          }
          if (qty > dbProduct.stock) {
            throw new Error(`Insufficient stock for "${dbProduct.title}". Available: ${dbProduct.stock}.`);
          }
        }

        const computedSubtotal = round2(
          items.reduce((sum: number, item) => {
            const dbProduct = productMap.get(item.productId);
            const unitPrice = dbProduct ? dbProduct.price : item.price;
            return sum + unitPrice * item.quantity;
          }, 0)
        );

        if (computedSubtotal !== subtotal) throw new Error('Catalogue price changed.');
        for (const item of items) {
          const updated = await tx.product.updateMany({
            where: {id:item.productId, sellerId:effectiveSellerId, stock:{gte:item.quantity}, price:item.price},
            data: {stock:{decrement:item.quantity}},
          });
          if (updated.count !== 1) throw new Error('Stock or price changed.');
        }

        const orderNumber = numbers[index];
        const isPendingMethod = gateway === 'COD' || String(gateway) === 'MANUAL_UPI' || method === 'COD' || method === 'UPI';
        const finalPaymentStatus = isPendingMethod
          ? (method === 'COD' || gateway === 'COD' ? 'COD_PENDING' : 'UPI_VERIFICATION_PENDING')
          : 'PAID';
        const finalPaymentRecordStatus = isPendingMethod ? 'PENDING' : 'PAID';
        const finalCommissionStatus = isPendingMethod ? 'PENDING' : 'PROCESSED';

        // 5. Create Order
        //
        // `Order.status` is the FULFILMENT lifecycle (PENDING -> CONFIRMED ->
        // PROCESSING -> PACKED -> SHIPPED -> OUT_FOR_DELIVERY -> DELIVERED /
        // CANCELLED), which is what every filter in the app reads:
        //   /api/corporate/orders      status IN (PENDING, CONFIRMED, PROCESSING, ...)
        //   /api/analytics             PENDING|CONFIRMED|PROCESSING|SHIPPED => pendingOrders
        //   seller Orders / admin Orders status filters
        //   /api/shipment/update-status overwrites it with the shipment status
        //
        // This line used to write `status: 'PAID'`, which is a PAYMENT value. Every
        // brand-new order therefore matched no lifecycle bucket at all: it was
        // invisible in the corporate order list, uncounted as pending/completed/
        // cancelled in analytics, and unfilterable on the seller dashboard. A new
        // order is accepted, not yet dispatched, so it starts at CONFIRMED; money
        // state lives in `paymentStatus` and the Payment row.
        const order = await tx.order.create({
          data: {
            orderNumber,
            checkoutGroupId: groupId,
            buyerId: user.id,
            sellerId: seller.id,
            status: 'CONFIRMED',
            paymentStatus: finalPaymentStatus,
            paymentMethod: 'COD',
            isCod: true,
            couponCode: orderData.couponCode?.trim().toUpperCase() || null,
            subtotal: computedSubtotal,
            discountAmount,
            shippingAmount,
            taxAmount,
            totalAmount,
            shippingAddress: typeof shippingAddress === 'string' ? shippingAddress : JSON.stringify(shippingAddress || {}),
            items: {
              create: items.map((item: any) => {
                const dbProduct = productMap.get(item.productId);
                const unitPrice = dbProduct ? dbProduct.price : item.price;
                return {
                  productId: item.productId,
                  title: item.title,
                  price: unitPrice,
                  quantity: item.quantity,
                  total: unitPrice * item.quantity,
                };
              }),
            },
          },
        });

        // 6. Create/Upsert Payment record
        const payment = await tx.payment.create({
          data: {
            orderId: order.id,
            gateway,
            amount: totalAmount,
            status: finalPaymentRecordStatus,
            method: method || gateway,
            webhookVerified: !isPendingMethod,
            transactionReference: index ? transactionReference + ':' + index : transactionReference,
            // gatewayLogs is a String? column: serialize first. Passing a raw
            // object throws "Invalid prisma.payment.create() ... Expected String
            // or Null, provided Object" and kills COD/Razorpay checkout.
            gatewayLogs: serializeGatewayLogs(gatewayLogs),
          },
        });

        // 7. Calculate Commission fee (server-side resolution).
        //    The rate was pre-resolved BEFORE this transaction - see
        //    resolveFallbackCommissionRate above. The product-specific override is a
        //    pure in-memory lookup on rows already fetched in this tx, so it can
        //    neither fail nor abort the transaction.
        const productSpecific = dbProducts.find((p: any) => p.commissionPercent != null);
        const commissionRate = productSpecific && productSpecific.commissionPercent != null
          ? Number(productSpecific.commissionPercent)
          : (fallbackCommissionRate ?? (Number(seller.commissionRate) || 10));
        const commissionAmount = round2((totalAmount * commissionRate) / 100);
        const sellerPayout = round2(totalAmount - commissionAmount);

        // 8. Create Commission entry
        const commission = await tx.commission.create({
          data: {
            orderId: order.id,
            sellerId: seller.id,
            orderAmount: totalAmount,
            grossAmount: totalAmount,
            commissionRate,
            commissionAmount,
            sellerPayout,
            status: finalCommissionStatus,
          },
        });

        // 9. Update Vendor Wallet (route to pendingEarnings for pending payments)
        const walletUpdate = isPendingMethod
          ? { pendingEarnings: { increment: sellerPayout } }
          : { balance: { increment: sellerPayout } };

        const walletCreate = isPendingMethod
          ? { sellerId: seller.id, balance: 0.0, pendingEarnings: sellerPayout }
          : { sellerId: seller.id, balance: sellerPayout, pendingEarnings: 0.0 };

        const wallet = await tx.vendorWallet.upsert({
          where: { sellerId: seller.id },
          update: walletUpdate,
          create: walletCreate,
        });

        // 10. Log Wallet Transaction
        await tx.walletTransaction.create({
          data: {
            walletId: wallet.id,
            amount: sellerPayout,
            type: 'CREDIT',
            description: isPendingMethod
              ? `Pending earnings logged for Order ${orderNumber} (${finalPaymentStatus})`
              : `Earnings credited for Order ${orderNumber}`,
          },
        });

        // 13. Create Admin Notification
        await tx.adminNotification.create({
          data: {
            title: isPendingMethod ? 'New Order Awaiting Verification' : 'New Paid Marketplace Order',
            message: isPendingMethod
              ? `Order ${orderNumber} of ₹${totalAmount} placed via ${method || gateway} (Status: ${finalPaymentStatus}).`
              : `Order ${orderNumber} of ₹${totalAmount} paid. Platform commission ₹${commissionAmount}, seller payout ₹${sellerPayout}.`,
            type: 'ORDER',
          },
        });

        rows.push({
          order,
          payment,
          commission,
          wallet,
          seller,
          isPendingMethod,
          commissionRate,
          commissionAmount,
          sellerPayout,
          totalAmount,
        });
      }
      return rows;
    });

    for (const result of results) {

      // 11. Payment split bookkeeping (platform amount vs seller transfer amount).
      //     POST-COMMIT and non-fatal: these columns are added by migration
      //     20260825000000. If that migration is still pending in production the
      //     already-committed order must still complete, so a missing column only
      //     logs a warning. Running on the standalone client (not `tx`) means the
      //     write can never poison the fulfilment transaction it's no longer in.
      try {
        await prisma.payment.update({
          where: { id: result.payment.id },
          data: {
            platformAmount: result.commissionAmount,
            sellerTransferAmount: result.sellerPayout,
          },
        });
      } catch (splitError: any) {
        console.warn('Payment split columns not yet available (migration pending). Skipping split bookkeeping.', splitError?.message);
      }

      // 12. Seller Settlement ledger. POST-COMMIT and non-fatal: a prepaid order is
      //     recorded as PENDING until the official Razorpay Route / linked-account
      //     transfer actually executes. The seller is NEVER silently marked paid
      //     when a transfer cannot happen. A missing SellerSettlement table
      //     (migration 20260825000000 pending) only skips the ledger row.
      try {
        await prisma.sellerSettlement.create({data:{
          orderId:result.order.id, sellerId:result.seller.id, paymentId:result.payment.id,
          grossAmount:result.totalAmount, commissionPercent:result.commissionRate,
          commissionAmount:result.commissionAmount, sellerAmount:result.sellerPayout,
          status:'PENDING', failureReason:'Cash on delivery not yet collected',
        }});
      } catch (settlementError: any) {
        console.warn('Could not record COD settlement:', settlementError?.code || settlementError?.name);
      }

      try {
        await sendOrderConfirmationAlert(shippingAddress.email || '', buyerPhone, buyerName, result.order.orderNumber, result.totalAmount, 'COD');
      } catch (e) {
        console.error('Failed to trigger customer alerts:', e);
      }

      // 14b. Auto-create marketplace shipments (Shipping Xpress when enabled).
      //      Fire-and-forget: never block order confirmation on carrier availability.
      //      Stocks were already decremented inside this transaction; shipment
      //      creation only books a label / creates the carrier order.
      try {
        const { triggerAutoShipment } = await import('./shipping/shipmentService');
        const paymentMode = (gateway === 'COD' || method === 'COD') ? 'COD' : 'PREPAID';
        void triggerAutoShipment(result.order.id, paymentMode);
      } catch (shipError: any) {
        console.warn('Auto-shipment trigger could not be scheduled:', shipError?.message || shipError);
      }

    }
    return {
      success: true,
      message: 'Payment verified and transaction logged successfully',
      data: results[0],
      orders: results.map(r => ({id:r.order.id, orderNumber:r.order.orderNumber})),
    };
  } catch (error: any) {
    console.error('Order processing failed:', error?.code || error?.name);
    throw error;
  }
}
