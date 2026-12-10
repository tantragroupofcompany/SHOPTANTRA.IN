import crypto from 'crypto';
import { prisma } from './prisma';
import { sendOrderConfirmationAlert } from './alerts';
import { serializeGatewayLogs } from './orderProcessor';
import {
  allocateProportionally,
  extractPaymentMethodDetails,
  getRazorpayConfig,
  round2,
  SUPPORTED_CURRENCY,
} from './razorpay';
import { syncRazorpayRefundEntity } from './refundService';

export interface SellerOrderBucket {
  sellerId: string;
  items: Array<{
    productId: string;
    title: string;
    price: number;
    quantity: number;
    category?: string;
  }>;
  subtotal: number;
  shippingAmount: number;
  taxAmount: number;
  discountAmount: number;
  totalAmount: number;
}

export interface CreatePendingOrdersParams {
  buyerId: string;
  buyerName?: string;
  buyerEmail?: string;
  buyerPhone?: string;
  couponCode?: string | null;
  shippingAddress: unknown;
  razorpayOrderId: string;
  checkoutGroupId: string;
  idempotencyKey?: string | null;
  retryCheckoutGroupId?: string | null;
  buckets: SellerOrderBucket[];
}

async function resolveFallbackCommissionRate(category: string): Promise<number | null> {
  try {
    const categoryRule = await prisma.commissionRule.findFirst({
      where: { scope: 'CATEGORY', category, isActive: true },
    });
    if (categoryRule) return Number(categoryRule.rate);
  } catch {
    // non-fatal
  }
  try {
    const globalRule = await prisma.commissionRule.findFirst({
      where: { scope: 'GLOBAL', isActive: true },
    });
    if (globalRule) return Number(globalRule.rate);
  } catch {
    // non-fatal
  }
  try {
    const settings = await prisma.globalSettings.findUnique({
      where: { id: 'settings' },
      select: { defaultCommissionRate: true },
    });
    if (settings && settings.defaultCommissionRate != null) {
      return Number(settings.defaultCommissionRate);
    }
  } catch {
    // non-fatal
  }
  return null;
}

async function ensureBuyerRow(
  tx: any,
  params: { buyerId: string; buyerName?: string; buyerEmail?: string; buyerPhone?: string }
) {
  const { buyerId, buyerName = 'Customer Account', buyerEmail = 'customer@shoptantra.in', buyerPhone = '9999999999' } = params;
  const existingUser = await tx.user.findUnique({
    where: { id: buyerId },
    select: { id: true },
  });
  if (existingUser) {
    return tx.user.findUniqueOrThrow({ where: { id: buyerId } });
  }
  const { hashPassword } = await import('./authUtils');
  const lockedPassword = hashPassword(`LOCKED_${buyerId}_${Date.now()}`);
  const emailOwner = await tx.user.findUnique({
    where: { email: buyerEmail },
    select: { id: true },
  });
  const safeEmail = emailOwner
    ? `guest+${Date.now()}_${Math.floor(Math.random() * 10000)}@shoptantra.in`
    : buyerEmail;
  return tx.user.create({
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

async function generateSequentialOrderNumbers(tx: any, count: number): Promise<string[]> {
  const currentYear = new Date().getFullYear();
  const lastOrder = await tx.order.findFirst({
    where: { orderNumber: { startsWith: `SHP-${currentYear}-` } },
    orderBy: { createdAt: 'desc' },
    select: { orderNumber: true },
  });

  let nextSequence = 1;
  if (lastOrder?.orderNumber) {
    const parts = lastOrder.orderNumber.split('-');
    if (parts.length === 3) {
      const seq = parseInt(parts[2], 10);
      if (!Number.isNaN(seq)) {
        nextSequence = seq + 1;
      }
    }
  }

  const numbers: string[] = [];
  for (let i = 0; i < count; i++) {
    numbers.push(`SHP-${currentYear}-${String(nextSequence + i).padStart(6, '0')}`);
  }
  return numbers;
}

/**
 * Group validated items into one SellerOrderBucket per distinct seller and
 * distribute discount, shipping, and tax proportionally so the bucket totals sum
 * to the exact grand total.
 */
export function buildSellerBuckets(params: {
  items: Array<{ productId: string; title: string; price: number; quantity: number; category?: string; sellerId: string }>;
  shippingAmount: number;
  taxAmount: number;
  discountAmount: number;
}): SellerOrderBucket[] {
  const map = new Map<string, SellerOrderBucket>();
  for (const item of params.items) {
    const existing = map.get(item.sellerId) || {
      sellerId: item.sellerId,
      items: [],
      subtotal: 0,
      shippingAmount: 0,
      taxAmount: 0,
      discountAmount: 0,
      totalAmount: 0,
    };
    existing.items.push({
      productId: item.productId,
      title: item.title,
      price: item.price,
      quantity: item.quantity,
      category: item.category,
    });
    existing.subtotal = round2(existing.subtotal + item.price * item.quantity);
    map.set(item.sellerId, existing);
  }

  const buckets = Array.from(map.values());
  const weights = buckets.map((b) => b.subtotal);
  const discounts = allocateProportionally(params.discountAmount, weights);
  const shippings = allocateProportionally(params.shippingAmount, weights);
  const taxes = allocateProportionally(params.taxAmount, weights);

  buckets.forEach((b, idx) => {
    b.discountAmount = discounts[idx] || 0;
    b.shippingAmount = shippings[idx] || 0;
    b.taxAmount = taxes[idx] || 0;
    b.totalAmount = round2(b.subtotal - b.discountAmount + b.shippingAmount + b.taxAmount);
  });

  return buckets;
}

/**
 * Persist PENDING internal Order(s) & Payment(s) before opening Razorpay Checkout.
 * Supports multi-seller carts and retries without creating duplicate orders.
 */
export async function createPendingRazorpayOrders(params: CreatePendingOrdersParams) {
  const { ensureSchema } = await import('./dbBootstrap');
  await ensureSchema();

  const serializedAddress =
    typeof params.shippingAddress === 'string'
      ? params.shippingAddress
      : JSON.stringify(params.shippingAddress || {});

  // If retrying an existing unpaid checkout group, rebind the new razorpayOrderId
  // to the existing PENDING/FAILED orders instead of creating duplicate orders.
  if (params.retryCheckoutGroupId) {
    const existingGroupOrders = await prisma.order.findMany({
      where: { checkoutGroupId: params.retryCheckoutGroupId, buyerId: params.buyerId },
      include: { payments: true },
    });

    if (existingGroupOrders.length > 0) {
      const anyPaid = existingGroupOrders.some((o) => o.paymentStatus === 'PAID');
      if (anyPaid) {
        throw Object.assign(new Error('This order has already been paid.'), { status: 409 });
      }

      const updated = await prisma.$transaction(async (tx) => {
        const ordersOut = [];
        for (const ord of existingGroupOrders) {
          const updatedOrd = await tx.order.update({
            where: { id: ord.id },
            data: {
              razorpayOrderId: params.razorpayOrderId,
              paymentStatus: 'PENDING',
              status: 'PENDING',
            },
          });
          ordersOut.push(updatedOrd);

          const pendingPayment = ord.payments[0];
          if (pendingPayment) {
            await tx.payment.update({
              where: { id: pendingPayment.id },
              data: {
                razorpayOrderId: params.razorpayOrderId,
                status: 'PENDING',
                failureCode: null,
                failureReason: null,
                failedAt: null,
                gatewayLogs: serializeGatewayLogs({
                  event: 'checkout.retry',
                  razorpayOrderId: params.razorpayOrderId,
                  retriedAt: new Date().toISOString(),
                }),
              },
            });
          } else {
            await tx.payment.create({
              data: {
                orderId: ord.id,
                gateway: 'RAZORPAY',
                amount: ord.totalAmount,
                currency: SUPPORTED_CURRENCY,
                status: 'PENDING',
                method: 'RAZORPAY',
                razorpayOrderId: params.razorpayOrderId,
                checkoutGroupId: params.retryCheckoutGroupId!,
                gatewayLogs: serializeGatewayLogs({
                  event: 'checkout.retry',
                  razorpayOrderId: params.razorpayOrderId,
                  createdAt: new Date().toISOString(),
                }),
              },
            });
          }
        }
        return ordersOut;
      });

      return {
        checkoutGroupId: params.retryCheckoutGroupId,
        orders: updated,
      };
    }
  }

  // Create fresh pending orders with concurrent-safe orderNumber allocation retry
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const orders = await prisma.$transaction(async (tx) => {
        const user = await ensureBuyerRow(tx, {
          buyerId: params.buyerId,
          buyerName: params.buyerName,
          buyerEmail: params.buyerEmail,
          buyerPhone: params.buyerPhone,
        });

        const orderNumbers = await generateSequentialOrderNumbers(tx, params.buckets.length);
        const createdOrders = [];

        for (let idx = 0; idx < params.buckets.length; idx++) {
          const bucket = params.buckets[idx];
          const orderNumber =
            attempt === 0
              ? orderNumbers[idx]
              : `${orderNumbers[idx]}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

          const order = await tx.order.create({
            data: {
              orderNumber,
              checkoutGroupId: params.checkoutGroupId,
              razorpayOrderId: params.razorpayOrderId,
              buyerId: user.id,
              sellerId: bucket.sellerId,
              status: 'PENDING',
              paymentStatus: 'PENDING',
              paymentMethod: 'RAZORPAY',
              couponCode: params.couponCode || null,
              subtotal: bucket.subtotal,
              discountAmount: bucket.discountAmount,
              shippingAmount: bucket.shippingAmount,
              taxAmount: bucket.taxAmount,
              totalAmount: bucket.totalAmount,
              isCod: false,
              shippingAddress: serializedAddress,
              items: {
                create: bucket.items.map((item) => ({
                  productId: item.productId,
                  title: item.title,
                  price: item.price,
                  quantity: item.quantity,
                  total: round2(item.price * item.quantity),
                })),
              },
            },
            include: { items: true },
          });

          const paymentIdempotencyKey = params.idempotencyKey
            ? `${params.idempotencyKey}:${order.id}`
            : `rzp_init:${params.razorpayOrderId}:${order.id}`;

          await tx.payment.create({
            data: {
              orderId: order.id,
              gateway: 'RAZORPAY',
              amount: bucket.totalAmount,
              currency: SUPPORTED_CURRENCY,
              status: 'PENDING',
              method: 'RAZORPAY',
              razorpayOrderId: params.razorpayOrderId,
              checkoutGroupId: params.checkoutGroupId,
              idempotencyKey: paymentIdempotencyKey,
              gatewayLogs: serializeGatewayLogs({
                event: 'order.created',
                razorpayOrderId: params.razorpayOrderId,
                checkoutGroupId: params.checkoutGroupId,
                createdAt: new Date().toISOString(),
              }),
            },
          });

          createdOrders.push(order);
        }

        return createdOrders;
      });

      return {
        checkoutGroupId: params.checkoutGroupId,
        orders,
      };
    } catch (err: any) {
      const isOrderNumberCollision =
        err?.code === 'P2002' && String(err?.meta?.target || '').includes('orderNumber');
      if (isOrderNumberCollision && attempt < 2) {
        continue;
      }
      throw err;
    }
  }

  throw new Error('Could not allocate unique order numbers after retries.');
}

export interface ConfirmRazorpayParams {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature?: string | null;
  paymentEntity?: any;
  source: 'VERIFY' | 'WEBHOOK' | 'RECONCILE';
  gatewayLogs?: unknown;
}

/**
 * Confirm one or more pre-created pending Orders after verified Razorpay capture.
 * Idempotent: concurrent /verify + webhook calls never double-confirm, double-decrement
 * stock, or double-credit seller wallets.
 */
export async function confirmRazorpayPayment(params: ConfirmRazorpayParams) {
  const { ensureSchema } = await import('./dbBootstrap');
  await ensureSchema();

  const { razorpayOrderId, razorpayPaymentId, razorpaySignature, paymentEntity, source, gatewayLogs } = params;

  const pendingOrders = await prisma.order.findMany({
    where: { razorpayOrderId },
    include: {
      items: true,
      payments: true,
      buyer: true,
      seller: { include: { pickupAddress: true } },
    },
    orderBy: { createdAt: 'asc' },
  });

  if (pendingOrders.length === 0) {
    return null; // Caller can fall back to legacy processVerifiedOrder if needed
  }

  // Validate currency & total against authoritative Razorpay paymentEntity when available
  if (paymentEntity) {
    const rzpCurrency = String(paymentEntity.currency || '').toUpperCase();
    if (rzpCurrency && rzpCurrency !== SUPPORTED_CURRENCY) {
      throw Object.assign(
        new Error(`Currency mismatch: expected ${SUPPORTED_CURRENCY}, got ${rzpCurrency}`),
        { status: 400 }
      );
    }
    if (typeof paymentEntity.amount === 'number') {
      const paidInr = round2(paymentEntity.amount / 100);
      const expectedTotal = round2(pendingOrders.reduce((sum, o) => sum + Number(o.totalAmount || 0), 0));
      if (Math.abs(paidInr - expectedTotal) > 0.5) {
        throw Object.assign(
          new Error(`Amount mismatch: Razorpay paid ₹${paidInr}, server order total is ₹${expectedTotal}`),
          { status: 400 }
        );
      }
    }
  }

  // Fast idempotency check: if all orders in this group are already PAID
  const allAlreadyPaid = pendingOrders.every((o) => o.paymentStatus === 'PAID');
  if (allAlreadyPaid) {
    if (source === 'WEBHOOK') {
      await prisma.payment.updateMany({
        where: { razorpayOrderId, razorpayPaymentId },
        data: { webhookVerified: true },
      });
    }
    return {
      success: true,
      alreadyProcessed: true,
      message: 'Payment already confirmed',
      data: {
        order: pendingOrders[0],
        orders: pendingOrders,
        payment: pendingOrders[0].payments[0] || null,
      },
      order: pendingOrders[0],
      orders: pendingOrders,
      payment: pendingOrders[0].payments[0] || null,
    };
  }

  const methodInfo = extractPaymentMethodDetails(paymentEntity);
  const confirmedOrders: any[] = [];
  const confirmedPayments: any[] = [];
  const postCommitTasks: Array<{
    order: any;
    payment: any;
    seller: any;
    commissionRate: number;
    commissionAmount: number;
    sellerPayout: number;
  }> = [];

  for (let idx = 0; idx < pendingOrders.length; idx++) {
    const targetOrder = pendingOrders[idx];
    if (targetOrder.paymentStatus === 'PAID') {
      confirmedOrders.push(targetOrder);
      if (targetOrder.payments[0]) confirmedPayments.push(targetOrder.payments[0]);
      continue;
    }

    const firstCategory = 'General';
    const fallbackRate = await resolveFallbackCommissionRate(firstCategory);

    const txResult = await prisma.$transaction(async (tx) => {
      // Re-read inside transaction to guard against concurrent confirm race
      const freshOrder = await tx.order.findUniqueOrThrow({
        where: { id: targetOrder.id },
        include: { items: true, payments: true, seller: true, buyer: true },
      });

      if (freshOrder.paymentStatus === 'PAID') {
        return {
          alreadyPaid: true,
          order: freshOrder,
          payment: freshOrder.payments[0] || null,
          seller: freshOrder.seller,
          commissionRate: 0,
          commissionAmount: 0,
          sellerPayout: 0,
        };
      }

      // Fetch products & decrement stock safely
      const productIds = freshOrder.items.map((i) => i.productId).filter(Boolean) as string[];
      const dbProducts = productIds.length
        ? await tx.product.findMany({ where: { id: { in: productIds } } })
        : [];
      const productMap = new Map(dbProducts.map((p) => [p.id, p]));

      for (const item of freshOrder.items) {
        if (!item.productId) continue;
        const prod = productMap.get(item.productId);
        if (prod && prod.stock >= item.quantity) {
          await tx.product.update({
            where: { id: prod.id },
            data: { stock: { decrement: item.quantity } },
          });
        }
      }

      // Mark Order CONFIRMED & PAID
      const order = await tx.order.update({
        where: { id: freshOrder.id },
        data: {
          status: 'CONFIRMED',
          paymentStatus: 'PAID',
          paymentMethod: methodInfo.displayMethod,
        },
        include: { items: true },
      });

      const productSpecific = dbProducts.find((p) => p.commissionPercent != null);
      const commissionRate =
        productSpecific?.commissionPercent != null
          ? Number(productSpecific.commissionPercent)
          : fallbackRate ?? (Number(freshOrder.seller?.commissionRate) || 10);
      const commissionAmount = round2((order.totalAmount * commissionRate) / 100);
      const sellerPayout = round2(order.totalAmount - commissionAmount);

      const txRef =
        pendingOrders.length === 1
          ? razorpayPaymentId
          : `${razorpayPaymentId}:${order.id}`;

      const existingPayment = freshOrder.payments[0];
      const serializedLogs = serializeGatewayLogs(
        gatewayLogs ?? {
          source,
          razorpay_order_id: razorpayOrderId,
          razorpay_payment_id: razorpayPaymentId,
          method: methodInfo.method,
          details: methodInfo.details,
          verifiedAt: new Date().toISOString(),
        }
      );

      let payment;
      if (existingPayment) {
        payment = await tx.payment.update({
          where: { id: existingPayment.id },
          data: {
            status: 'PAID',
            currency: SUPPORTED_CURRENCY,
            method: methodInfo.method,
            methodDetails: JSON.stringify(methodInfo.details),
            razorpayOrderId,
            razorpayPaymentId,
            razorpaySignature: razorpaySignature ?? existingPayment.razorpaySignature,
            transactionReference: txRef,
            webhookVerified: source === 'WEBHOOK' ? true : existingPayment.webhookVerified,
            platformAmount: commissionAmount,
            sellerTransferAmount: sellerPayout,
            failureCode: null,
            failureReason: null,
            failedAt: null,
            capturedAt: existingPayment.capturedAt ?? new Date(),
            gatewayLogs: serializedLogs,
          },
        });
      } else {
        payment = await tx.payment.create({
          data: {
            orderId: order.id,
            gateway: 'RAZORPAY',
            amount: order.totalAmount,
            currency: SUPPORTED_CURRENCY,
            status: 'PAID',
            method: methodInfo.method,
            methodDetails: JSON.stringify(methodInfo.details),
            razorpayOrderId,
            razorpayPaymentId,
            razorpaySignature: razorpaySignature ?? null,
            transactionReference: txRef,
            checkoutGroupId: order.checkoutGroupId,
            webhookVerified: source === 'WEBHOOK',
            platformAmount: commissionAmount,
            sellerTransferAmount: sellerPayout,
            capturedAt: new Date(),
            gatewayLogs: serializedLogs,
          },
        });
      }

      if (freshOrder.sellerId) {
        const existingCommission = await tx.commission.findUnique({ where: { orderId: order.id } });
        if (!existingCommission) {
          await tx.commission.create({
            data: {
              orderId: order.id,
              sellerId: freshOrder.sellerId,
              orderAmount: order.totalAmount,
              grossAmount: order.totalAmount,
              commissionRate,
              commissionAmount,
              sellerPayout,
              status: 'PROCESSED',
            },
          });

          const wallet = await tx.vendorWallet.upsert({
            where: { sellerId: freshOrder.sellerId },
            update: { balance: { increment: sellerPayout } },
            create: { sellerId: freshOrder.sellerId, balance: sellerPayout, pendingEarnings: 0 },
          });

          await tx.walletTransaction.create({
            data: {
              walletId: wallet.id,
              amount: sellerPayout,
              type: 'CREDIT',
              description: `Earnings credited for Order ${order.orderNumber} (${methodInfo.displayMethod})`,
            },
          });
        }
      }

      await tx.adminNotification.create({
        data: {
          title: 'New Paid Marketplace Order',
          message: `Order ${order.orderNumber} of ₹${order.totalAmount} paid via ${methodInfo.displayMethod}. Commission ₹${commissionAmount}, seller payout ₹${sellerPayout}.`,
          type: 'ORDER',
        },
      });

      return {
        alreadyPaid: false,
        order,
        payment,
        seller: freshOrder.seller,
        buyer: freshOrder.buyer,
        commissionRate,
        commissionAmount,
        sellerPayout,
      };
    });

    confirmedOrders.push(txResult.order);
    if (txResult.payment) confirmedPayments.push(txResult.payment);

    if (!txResult.alreadyPaid) {
      postCommitTasks.push({
        order: txResult.order,
        payment: txResult.payment,
        seller: txResult.seller,
        commissionRate: txResult.commissionRate,
        commissionAmount: txResult.commissionAmount,
        sellerPayout: txResult.sellerPayout,
      });
    }
  }

  // Post-commit: SellerSettlement, optional Razorpay Route (only if enabled & eligible), Alerts & Auto-Shipment
  for (const task of postCommitTasks) {
    if (task.seller) {
      let settlementStatus = 'PENDING';
      let settlementReason: string | null = null;
      if (process.env.RAZORPAY_ROUTE_ENABLED === 'true' && task.seller.razorpayLinkedAccountId) {
        settlementStatus = 'PROCESSING';
      } else {
        settlementReason = task.seller.razorpayLinkedAccountId
          ? 'AUTO_TRANSFER_NOT_CONFIGURED'
          : 'SELLER_LINKED_ACCOUNT_MISSING';
      }

      let settlement: any = null;
      try {
        const existingSettlement = await prisma.sellerSettlement.findUnique({
          where: { orderId: task.order.id },
        });
        if (!existingSettlement) {
          settlement = await prisma.sellerSettlement.create({
            data: {
              orderId: task.order.id,
              sellerId: task.seller.id,
              paymentId: task.payment.id,
              grossAmount: task.order.totalAmount,
              commissionPercent: task.commissionRate,
              commissionAmount: task.commissionAmount,
              sellerAmount: task.sellerPayout,
              netSellerAmount: task.sellerPayout,
              status: settlementStatus,
              failureReason: settlementReason,
            },
          });
        }
      } catch (err: any) {
        console.warn('SellerSettlement create skipped:', err?.message);
      }

      if (settlement && settlement.status === 'PROCESSING') {
        try {
          const rzpConfig = getRazorpayConfig();
          if (rzpConfig) {
            const transfer: any = await rzpConfig.client.payments.transfer(razorpayPaymentId, {
              transfers: [
                {
                  account: task.seller.razorpayLinkedAccountId,
                  amount: Math.round(settlement.sellerAmount * 100),
                  currency: SUPPORTED_CURRENCY,
                },
              ],
            });
            const transferId = transfer?.id || transfer?.items?.[0]?.id || null;
            await prisma.sellerSettlement.update({
              where: { id: settlement.id },
              data: { status: 'TRANSFERRED', transferId, failureReason: null },
            });
            await prisma.commission.update({
              where: { orderId: task.order.id },
              data: { status: 'PROCESSED', transferId },
            });
          }
        } catch (transferErr: any) {
          await prisma.sellerSettlement.update({
            where: { id: settlement.id },
            data: {
              status: 'FAILED',
              failureReason: transferErr?.message || 'Razorpay Route transfer failed',
            },
          });
        }
      }
    }

    try {
      let addr: any = {};
      try {
        addr = typeof task.order.shippingAddress === 'string'
          ? JSON.parse(task.order.shippingAddress)
          : (task.order.shippingAddress || {});
      } catch {
        addr = {};
      }
      sendOrderConfirmationAlert(
        addr.email || 'customer@shoptantra.in',
        addr.phone || '9999999999',
        addr.fullName || 'Customer',
        task.order.orderNumber,
        task.order.totalAmount
      );
    } catch {
      // non-fatal
    }

    try {
      const { triggerAutoShipment } = await import('./shipping/shipmentService');
      void triggerAutoShipment(task.order.id, 'PREPAID');
    } catch {
      // non-fatal
    }
  }

  return {
    success: true,
    alreadyProcessed: postCommitTasks.length === 0,
    message: 'Payment verified and order(s) confirmed successfully',
    data: {
      order: confirmedOrders[0],
      orders: confirmedOrders,
      payment: confirmedPayments[0] || null,
      payments: confirmedPayments,
    },
    order: confirmedOrders[0],
    orders: confirmedOrders,
    payment: confirmedPayments[0] || null,
  };
}

/**
 * Record payment.authorized without prematurely confirming/fulfilling the order.
 */
export async function recordRazorpayPaymentAuthorization(params: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  paymentEntity?: any;
  gatewayLogs?: unknown;
}) {
  const { ensureSchema } = await import('./dbBootstrap');
  await ensureSchema();

  const methodInfo = extractPaymentMethodDetails(params.paymentEntity);
  const payments = await prisma.payment.findMany({
    where: { razorpayOrderId: params.razorpayOrderId },
  });

  for (const p of payments) {
    if (p.status === 'PAID' || p.status === 'REFUNDED' || p.status === 'PARTIALLY_REFUNDED') {
      continue;
    }
    await prisma.payment.update({
      where: { id: p.id },
      data: {
        status: 'AUTHORIZED',
        razorpayPaymentId: params.razorpayPaymentId,
        method: methodInfo.method,
        methodDetails: JSON.stringify(methodInfo.details),
        authorizedAt: p.authorizedAt ?? new Date(),
        webhookVerified: true,
        gatewayLogs: serializeGatewayLogs(params.gatewayLogs),
      },
    });
    await prisma.order.update({
      where: { id: p.orderId },
      data: {
        paymentStatus: 'AUTHORIZED',
        paymentMethod: methodInfo.displayMethod,
      },
    });
  }

  return { updatedCount: payments.length };
}

/**
 * Record a failed Razorpay payment attempt without confirming the order or deleting it,
 * enabling clean retry on the same pending order.
 */
export async function recordRazorpayPaymentFailure(params: {
  razorpayOrderId: string;
  razorpayPaymentId?: string | null;
  failureCode?: string | null;
  failureReason?: string | null;
  paymentEntity?: any;
  gatewayLogs?: unknown;
  source: 'CLIENT' | 'WEBHOOK' | 'RECONCILE';
}) {
  const { ensureSchema } = await import('./dbBootstrap');
  await ensureSchema();

  const methodInfo = params.paymentEntity
    ? extractPaymentMethodDetails(params.paymentEntity)
    : null;

  const orders = await prisma.order.findMany({
    where: { razorpayOrderId: params.razorpayOrderId },
    include: { payments: true },
  });

  let updated = 0;
  for (const order of orders) {
    if (order.paymentStatus === 'PAID' || order.paymentStatus === 'REFUNDED') {
      continue;
    }
    await prisma.order.update({
      where: { id: order.id },
      data: {
        paymentStatus: 'FAILED',
        status: 'PENDING', // never confirm a failed order
      },
    });

    const p = order.payments[0];
    if (p && p.status !== 'PAID') {
      await prisma.payment.update({
        where: { id: p.id },
        data: {
          status: 'FAILED',
          razorpayPaymentId: params.razorpayPaymentId ?? p.razorpayPaymentId,
          method: methodInfo?.method ?? p.method,
          methodDetails: methodInfo ? JSON.stringify(methodInfo.details) : p.methodDetails,
          failureCode: params.failureCode || 'PAYMENT_FAILED',
          failureReason: params.failureReason || 'Payment failed or declined',
          failedAt: new Date(),
          webhookVerified: params.source === 'WEBHOOK' ? true : p.webhookVerified,
          gatewayLogs: serializeGatewayLogs(params.gatewayLogs),
        },
      });
    }
    updated++;
  }

  return { updatedCount: updated };
}

/**
 * Reconcile an order against live Razorpay Orders + Payments + Refunds APIs.
 */
export async function reconcileRazorpayOrder(razorpayOrderId: string) {
  const { ensureSchema } = await import('./dbBootstrap');
  await ensureSchema();

  const rzpConfig = getRazorpayConfig();
  if (!rzpConfig) {
    throw Object.assign(new Error('Razorpay is not configured on this server.'), { status: 503 });
  }

  const [rzpOrder, rzpPaymentsResp] = await Promise.all([
    rzpConfig.client.orders.fetch(razorpayOrderId) as Promise<any>,
    rzpConfig.client.orders.fetchPayments(razorpayOrderId) as Promise<any>,
  ]);

  const items: any[] = Array.isArray(rzpPaymentsResp?.items) ? rzpPaymentsResp.items : [];
  const captured = items.find((p) => p.status === 'captured');
  const authorized = items.find((p) => p.status === 'authorized');
  const failed = items.find((p) => p.status === 'failed');

  let actionTaken = 'NO_CHANGE';
  let result: any = null;

  if (captured) {
    result = await confirmRazorpayPayment({
      razorpayOrderId,
      razorpayPaymentId: captured.id,
      paymentEntity: captured,
      source: 'RECONCILE',
      gatewayLogs: {
        source: 'reconcile',
        orderStatus: rzpOrder?.status,
        payment: { id: captured.id, status: captured.status, method: captured.method, amount: captured.amount },
        reconciledAt: new Date().toISOString(),
      },
    });
    actionTaken = result?.alreadyProcessed ? 'ALREADY_PAID' : 'CONFIRMED_FROM_CAPTURED';

    // Sync any refunds present on this captured payment
    try {
      const refundsResp: any = await rzpConfig.client.payments.fetchMultipleRefund(captured.id, {});
      const refundItems: any[] = Array.isArray(refundsResp?.items) ? refundsResp.items : [];
      for (const rf of refundItems) {
        await syncRazorpayRefundEntity({
          razorpayRefundId: rf.id,
          razorpayPaymentId: captured.id,
          amountPaise: Number(rf.amount || 0),
          currency: rf.currency || 'INR',
          status: rf.status || 'pending',
          speed: rf.speed_processed || rf.speed_requested || 'normal',
          notes: rf.notes || null,
          initiatedBy: 'RECONCILE',
        });
      }
    } catch {
      // non-fatal if no refunds
    }
  } else if (authorized) {
    result = await recordRazorpayPaymentAuthorization({
      razorpayOrderId,
      razorpayPaymentId: authorized.id,
      paymentEntity: authorized,
      gatewayLogs: {
        source: 'reconcile',
        payment: { id: authorized.id, status: authorized.status },
        reconciledAt: new Date().toISOString(),
      },
    });
    actionTaken = 'RECORDED_AUTHORIZED';
  } else if (failed) {
    result = await recordRazorpayPaymentFailure({
      razorpayOrderId,
      razorpayPaymentId: failed.id,
      failureCode: failed.error_code || 'PAYMENT_FAILED',
      failureReason: failed.error_description || failed.error_reason || 'Payment failed',
      paymentEntity: failed,
      source: 'RECONCILE',
      gatewayLogs: {
        source: 'reconcile',
        payment: { id: failed.id, status: failed.status, error_code: failed.error_code },
        reconciledAt: new Date().toISOString(),
      },
    });
    actionTaken = 'RECORDED_FAILED';
  }

  return {
    success: true,
    razorpayOrderId,
    razorpayOrderStatus: rzpOrder?.status || null,
    paymentCount: items.length,
    actionTaken,
    result,
  };
}
