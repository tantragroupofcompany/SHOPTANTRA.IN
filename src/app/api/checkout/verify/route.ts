import { NextResponse } from 'next/server';
import {getRazorpayConfig, verifyRazorpayPaymentSignature} from '../../../../lib/razorpay';
import {confirmRazorpayPayment} from '../../../../lib/razorpayOrderService';
import { isRetiredGateway } from '../../../../lib/orderProcessor';
import { resolveBuyerId } from '../../../../lib/buyerAuth';

export async function POST(request: Request) {
  try {
    // A malformed body is a client error. `request.json()` rejects on invalid
    // JSON, and that rejection used to fall into the catch below, which answered
    // 500 and echoed the raw V8 parser message
    // ("Expected property name or '}' in JSON at position 1 ..."). That both
    // mis-reported a caller mistake as a server fault and leaked engine internals
    // to whoever sent the request.
    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: 'Invalid JSON request body.' },
        { status: 400 }
      );
    }
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'A JSON request body is required.' },
        { status: 400 }
      );
    }

    // SECURITY: bind the order to the SESSION, never to the browser.
    // This route is public by necessity (Razorpay's callback arrives from the
    // browser, and COD needs no login), so `orderData.buyerId` used to be taken
    // at face value and passed into the order. Any caller could file an order
    // under an arbitrary account. A valid session now always wins.
    if (body.orderData && typeof body.orderData === 'object') {
      body.orderData.buyerId = await resolveBuyerId(request, undefined);
    }

    // 0. RETIRED GATEWAYS. Cashfree and PhonePe are no longer offered by
    //    ShopTantra: their checkout routes and webhooks were deleted. A stale
    //    client (or a cached page) could still POST here, and previously the
    //    generic branch below would have created a REAL PAID order for a
    //    payment ShopTantra never collected. Fail loudly with 410 Gone instead.
    //    This is never silently converted into a Razorpay/COD success.
    if (isRetiredGateway(body.gateway) || isRetiredGateway(body.method)) {
      return NextResponse.json(
        {
          error:
            'This payment method is no longer supported. Please choose Razorpay or Cash on Delivery.',
          retiredPaymentMethod: true,
        },
        { status: 410 }
      );
    }

    // 1. Generic path — COD (the only non-Razorpay method ShopTantra offers).
    if (body.gateway === 'COD' && (!body.method || body.method === 'COD') && typeof body.transactionReference === 'string' && body.transactionReference.startsWith('txn_cod_')) {
      const { processVerifiedOrder } = await import('../../../../lib/orderProcessor');
      const result = await processVerifiedOrder({
        gateway: body.gateway,
        transactionReference: body.transactionReference,
        amount: body.amount,
        orderData: body.orderData,
        method: body.method || body.gateway,
      });
      // Receipts need identifiers only. Never serialize seller banking or wallet rows.
      const receipt = result.data?.order;
      return NextResponse.json({success:true, order:{id:receipt?.id, orderNumber:receipt?.orderNumber},
        payment:{transactionReference:result.data?.payment.transactionReference}, orders:'orders' in result ? result.orders : undefined});
    }

    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
    } = body;
    const config = getRazorpayConfig();
    if (!config) return NextResponse.json({error:'Payment verification is unavailable.'},{status:503});
    if (typeof razorpay_signature !== 'string' || typeof razorpay_order_id !== 'string' || typeof razorpay_payment_id !== 'string' ||
        !verifyRazorpayPaymentSignature({orderId:razorpay_order_id,paymentId:razorpay_payment_id,signature:razorpay_signature})) {
      return NextResponse.json({error:'Payment signature verification failed'},{status:400});
    }
    const entity = await config.client.payments.fetch(razorpay_payment_id);
    if (entity.status !== 'captured') return NextResponse.json({error:'Payment has not been captured. Check order history before retrying.'},{status:409});
    const result = await confirmRazorpayPayment({razorpayOrderId:razorpay_order_id,razorpayPaymentId:razorpay_payment_id,paymentEntity:entity,source:'VERIFY'});
    if (!result) return NextResponse.json({error:'Payment order not found. Contact support before retrying.'},{status:409});
    if (result.order.paymentStatus === 'CAPTURED_REVIEW') return NextResponse.json({error:'Payment received, but stock changed. Support will review your order. Do not pay again.',orderNumber:result.order.orderNumber},{status:409});
    if (result.order.paymentStatus !== 'PAID') return NextResponse.json({error:'Check order history for the current payment status.'},{status:409});
    return NextResponse.json({success:true,order:{id:result.order.id,orderNumber:result.order.orderNumber}});
  } catch (error: any) {
    // Defence in depth: if any nested parse still rejects, report it as a 400
    // with a fixed message rather than echoing the engine's parser text.
    if (error instanceof SyntaxError) {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }
    console.error('Error verifying payment:', error?.name || 'Error');
    // NEVER echo error.message to the browser: a Prisma validation failure
    // (e.g. "Invalid prisma.payment.create() invocation ... Expected String
    // or Null, provided Object") would leak schema internals and the failed
    // order's internals into the checkout page.
    return NextResponse.json(
      { error: 'Unable to process this order. Please try again.' },
      { status: 500 }
    );
  }
}