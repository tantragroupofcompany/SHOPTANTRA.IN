import { checkoutGst } from '../../../../lib/money';
import { NextResponse } from 'next/server';
import { isProductPubliclyVisible } from '../../../../lib/productPolicy';
import { randomUUID } from 'node:crypto';
import { getRazorpayConfig, resolveServerDiscount } from '../../../../lib/razorpay';
import { buildSellerBuckets, createPendingRazorpayOrders } from '../../../../lib/razorpayOrderService';
import { MasterCourierService } from '../../../../lib/masterCourierService';
import { prisma } from '../../../../lib/prisma';
import { resolveBuyerId } from '../../../../lib/buyerAuth';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export async function POST(request: Request) {
  try {
    const rzpConfig = getRazorpayConfig();
    if (!rzpConfig) {
      return NextResponse.json(
        { error: 'Razorpay payment gateway is not configured on this server.' },
        { status: 503 }
      );
    }
    // A malformed body is a client error, not a server fault. `request.json()`
    // rejects on invalid JSON and that rejection used to reach the catch below,
    // which answered 500 and echoed the raw V8 parser text
    // ("Expected property name or '}' in JSON at position 1 ...").
    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'A JSON request body is required.' }, { status: 400 });
    }

    // Ensure additive marketplace schema exists (Seller columns etc.)
    const { ensureSchema } = await import('../../../../lib/dbBootstrap');
    await ensureSchema();

    const { currency = 'INR', orderData } = body;

    if (currency !== 'INR') return NextResponse.json({ error: 'Only INR is supported.' }, {status: 400});
    if (!/^\d{6}$/.test(orderData?.shippingAddress?.pincode ?? '')) return NextResponse.json({error:'Enter a valid delivery pincode.'},{status:400});

    // SECURITY: the buyer is the SESSION, never the request body.
    // `orderData.buyerId` is attacker-controlled and used to be passed straight
    // through into the order. An authenticated customer could therefore post
    // `buyerId: '<someone else's user id>'` and have the resulting order filed
    // under that other customer (order-history pollution, and their
    // fullName/phone overwritten by the user upsert in orderProcessor).
    // resolveBuyerId returns the session user when one exists and only falls
    // back to the guest id for a genuinely anonymous checkout.
    const buyerId = await resolveBuyerId(request, undefined);
    if (orderData) orderData.buyerId = buyerId;

    // SECURITY: compute the payable amount server-side from the product catalogue.
    // Never accept a client-supplied total directly.
    if (!orderData || !Array.isArray(orderData.items) || orderData.items.length === 0) {
      return NextResponse.json({ error: 'Order items are required' }, { status: 400 });
    }

    const productIds = orderData.items.map((i: any) => i.productId).filter(Boolean);
    const dbProducts = productIds.length
      ? await prisma.product.findMany({ where: { id: { in: productIds } } })
      : [];
    const productMap = new Map(dbProducts.map((p: any) => [p.id, p]));

    const quantities = new Map<string, number>();
    const items = [];
    let shippingAmount = 0;
    let subtotal = 0;
    for (const item of orderData.items) {
      const dbProduct = productMap.get(item.productId);
      if (!dbProduct || !isProductPubliclyVisible(dbProduct)) {
        return NextResponse.json(
          { error: `Product "${item.title}" was not found in the catalogue.` },
          { status: 400 }
        );
      }
      // SECURITY: reject a non-positive / fractional quantity BEFORE any amount is
      // computed or the gateway is called. A negative quantity previously passed
      // the `> stock` test and produced a negative subtotal here, which would
      // create a Razorpay order for a negative amount.
      const qty = Number(item.quantity);
      if (!Number.isInteger(qty) || qty <= 0) {
        return NextResponse.json(
          { error: `Invalid quantity for "${dbProduct.title}". Quantity must be a positive whole number.` },
          { status: 400 }
        );
      }
      const cumulative = (quantities.get(dbProduct.id) ?? 0) + qty;
      quantities.set(dbProduct.id, cumulative);
      if (cumulative > dbProduct.stock) {
        return NextResponse.json(
          { error: `Insufficient stock for "${dbProduct.title}". Available: ${dbProduct.stock}.` },
          { status: 400 }
        );
      }
      items.push({productId: dbProduct.id, sellerId: dbProduct.sellerId, title: dbProduct.title, price: dbProduct.price, quantity: qty, category: dbProduct.category});
      const rates = await MasterCourierService.calculateRates('', orderData.shippingAddress.pincode, (dbProduct.weight || 0.5) * qty, 'PREPAID', 0);
      shippingAmount += rates[0].rate;
      subtotal += dbProduct.price * qty;
    }

    const computedSubtotal = round2(subtotal);
    if (Math.abs(computedSubtotal - round2(Number(orderData.subtotal) || 0)) > 0.49) {
      return NextResponse.json(
        { error: 'Order subtotal mismatch. Amounts are computed server-side.' },
        { status: 400 }
      );
    }

    let discount;
    try {
      discount = await resolveServerDiscount({couponCode: orderData.couponCode, clientDiscountAmount: orderData.discountAmount, subtotal: computedSubtotal, sellerIds: items.map(i => i.sellerId)});
    } catch {
      return NextResponse.json({error:'This coupon cannot be applied.'},{status:400});
    }
    const discountAmount = discount.discountAmount;
    const taxAmount = checkoutGst(computedSubtotal - discountAmount);
    if (discountAmount !== orderData.discountAmount || taxAmount !== orderData.taxAmount || shippingAmount !== orderData.shippingAmount) {
      return NextResponse.json({error:'Your order total changed. Refresh checkout before paying.'},{status:409});
    }
    const buckets = buildSellerBuckets({items, taxAmount, shippingAmount, discountAmount});
    const chargePaise = buckets.reduce((sum, bucket) => sum + Math.round(bucket.totalAmount * 100), 0);
    const totalAmount = chargePaise / 100;

    if (totalAmount <= 0) {
      return NextResponse.json({ error: 'Invalid amount requested' }, { status: 400 });
    }

    const receipt = randomUUID();
    // Razorpay accepts amounts in paise (multiply by 100).
    // Keep each note value strictly under Razorpay's 256-char limit so
    // orders.create() never fails on large carts/addresses.
    const options = {
      amount: chargePaise,
      currency,
      receipt,
      notes: {
        buyerId: String(buyerId).slice(0, 200),
        subtotal: String(computedSubtotal),
        totalAmount: String(totalAmount),
        itemCount: String(orderData.items.length),
      },
    };

    const order = await rzpConfig.client.orders.create(options);

    await createPendingRazorpayOrders({
      buyerId, buyerName: orderData.buyerName, buyerEmail: orderData.buyerEmail, buyerPhone: orderData.buyerPhone,
      shippingAddress: orderData.shippingAddress, couponCode: discount.couponCode, checkoutGroupId: randomUUID(), razorpayOrderId: order.id,
      buckets,
    });
    return NextResponse.json({
      success: true,
      keyId: rzpConfig.keyId,
      id: order.id,
      amount: order.amount,
      currency: order.currency,
      totalAmount,
      subtotal: computedSubtotal,
      shippingAmount,
      taxAmount,
      discountAmount,
    });
  } catch (error: any) {
    console.error('Error creating Razorpay Order:', error?.code || error?.name);
    return NextResponse.json(
      { error: 'Razorpay order creation failed. Please try again.' },
      { status: 500 }
    );
  }
}