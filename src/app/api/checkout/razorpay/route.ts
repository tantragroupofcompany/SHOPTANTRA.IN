import { NextResponse } from 'next/server';
import Razorpay from 'razorpay';
import { prisma } from '../../../../lib/prisma';
import { resolveBuyerId } from '../../../../lib/buyerAuth';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

function createRazorpayClient() {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    return null;
  }
  return {
    keyId,
    client: new Razorpay({
      key_id: keyId,
      key_secret: keySecret,
    }),
  };
}

export async function POST(request: Request) {
  try {
    const rzpConfig = createRazorpayClient();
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

    const { amount, currency = 'INR', orderData } = body;

    // SECURITY: the buyer is the SESSION, never the request body.
    // `orderData.buyerId` is attacker-controlled and used to be passed straight
    // through into the order. An authenticated customer could therefore post
    // `buyerId: '<someone else's user id>'` and have the resulting order filed
    // under that other customer (order-history pollution, and their
    // fullName/phone overwritten by the user upsert in orderProcessor).
    // resolveBuyerId returns the session user when one exists and only falls
    // back to the guest id for a genuinely anonymous checkout.
    const buyerId = await resolveBuyerId(request, orderData?.buyerId);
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

    let subtotal = 0;
    for (const item of orderData.items) {
      const dbProduct = productMap.get(item.productId);
      if (!dbProduct) {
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
      if (qty > dbProduct.stock) {
        return NextResponse.json(
          { error: `Insufficient stock for "${dbProduct.title}". Available: ${dbProduct.stock}.` },
          { status: 400 }
        );
      }
      subtotal += dbProduct.price * qty;
    }

    const computedSubtotal = round2(subtotal);
    if (Math.abs(computedSubtotal - round2(Number(orderData.subtotal) || 0)) > 0.49) {
      return NextResponse.json(
        { error: 'Order subtotal mismatch. Amounts are computed server-side.' },
        { status: 400 }
      );
    }

    const shippingAmount = round2(Number(orderData.shippingAmount) || 0);
    const taxAmount = round2(Number(orderData.taxAmount) || 0);
    const discountAmount = round2(Number(orderData.discountAmount) || 0);

    // SECURITY: shipping, tax and discount are all browser-supplied and were
    // accepted verbatim. A negative shipping/tax value simply reduced the total,
    // and `discountAmount` was only bounded by the `totalAmount > 0` check below —
    // so posting `discountAmount: 99999` bought the whole basket for ₹1. These
    // three must never make the payable amount negative, and a discount may not
    // exceed the goods value it discounts.
    if (!Number.isFinite(shippingAmount) || shippingAmount < 0) {
      return NextResponse.json({ error: 'Invalid shipping charge.' }, { status: 400 });
    }
    if (!Number.isFinite(taxAmount) || taxAmount < 0) {
      return NextResponse.json({ error: 'Invalid tax amount.' }, { status: 400 });
    }
    if (!Number.isFinite(discountAmount) || discountAmount < 0) {
      return NextResponse.json({ error: 'Invalid discount amount.' }, { status: 400 });
    }
    if (discountAmount > computedSubtotal) {
      return NextResponse.json(
        { error: 'Discount cannot exceed the order subtotal.' },
        { status: 400 }
      );
    }

    const totalAmount = round2(computedSubtotal + shippingAmount + taxAmount - discountAmount);

    if (totalAmount <= 0) {
      return NextResponse.json({ error: 'Invalid amount requested' }, { status: 400 });
    }

    const receipt = `rcpt_${Date.now()}`;
    const resolvedSellerId =
      orderData.sellerId && orderData.sellerId !== 'seller_placeholder'
        ? String(orderData.sellerId)
        : String(dbProducts[0]?.sellerId || '');

    // Razorpay accepts amounts in paise (multiply by 100).
    // Keep each note value strictly under Razorpay's 256-char limit so
    // orders.create() never fails on large carts/addresses.
    const options = {
      amount: Math.round(totalAmount * 100),
      currency,
      receipt,
      notes: {
        buyerId: String(buyerId).slice(0, 200),
        sellerId: resolvedSellerId.slice(0, 200),
        subtotal: String(computedSubtotal),
        totalAmount: String(totalAmount),
        itemCount: String(orderData.items.length),
      },
    };

    const order = await rzpConfig.client.orders.create(options);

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
    console.error('Error creating Razorpay Order:', error);
    return NextResponse.json(
      { error: error.message || 'Razorpay order creation failed' },
      { status: 500 }
    );
  }
}