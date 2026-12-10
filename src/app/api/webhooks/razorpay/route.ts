import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import {
  confirmRazorpayPayment,
  recordRazorpayPaymentAuthorization,
  recordRazorpayPaymentFailure,
} from '../../../../lib/razorpayOrderService';
import { syncRazorpayRefundEntity } from '../../../../lib/refundService';
import { verifyRazorpayWebhookSignature } from '../../../../lib/razorpay';

function extractPaymentEntity(payload: any): any | null {
  return payload?.payload?.payment?.entity || null;
}

function extractRefundEntity(payload: any): any | null {
  return payload?.payload?.refund?.entity || null;
}

function buildOrderDataFromPaymentEntity(paymentEntity: any, amount: number): any {
  const notes = paymentEntity?.notes || {};
  if (notes.orderData) {
    try { return JSON.parse(notes.orderData); } catch { /* ignore malformed orderData */ }
  }
  return {
    buyerId: 'guest_buyer', sellerId: 'seller_placeholder', subtotal: amount,
    shippingAmount: 0, taxAmount: 0, discountAmount: 0, totalAmount: amount,
    items: [{ productId: 'prod_placeholder', title: 'Product Purchase', price: amount, quantity: 1 }],
    shippingAddress: { address: 'Address details from gateway', city: 'City', state: 'State', pincode: '000000' },
  };
}

async function markWebhookEvent(eventId: string | undefined, status: 'PROCESSED' | 'FAILED' | 'IGNORED', errorMessage?: string) {
  if (!eventId) return;
  try {
    await prisma.webhookEvent.update({
      where: { eventId },
      data: { status, errorMessage: errorMessage ?? null, processedAt: status === 'PROCESSED' || status === 'FAILED' ? new Date() : null },
    });
  } catch (e) { console.warn(`Failed to mark webhook event ${eventId} as ${status}:`, e); }
}

export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    const signature = request.headers.get('x-razorpay-signature');

    if (!signature) {
      return NextResponse.json({ error: 'Signature header missing' }, { status: 400 });
    }

    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) {
      return NextResponse.json({ error: 'Webhook verification failed: missing configuration' }, { status: 500 });
    }

    const isValid = verifyRazorpayWebhookSignature({ rawBody, signature, secret });

    const webhookId = request.headers.get('x-razorpay-event-id') || undefined;



    
    if (!isValid) {
      console.error('Invalid Razorpay webhook signature');
      return NextResponse.json({ error: 'Invalid signature verification' }, { status: 400 });
    }

    let payload: any;
    try { payload = JSON.parse(rawBody); } catch {
      return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
    }

    const event: string = payload?.event || '';
    const eventId = payload?.id || webhookId || '';

    if (eventId) {
      const existing = await prisma.webhookEvent.findUnique({ where: { eventId } });
      if (existing) {
        return NextResponse.json({
          success: true, message: `Event ${event} already processed`,
          alreadyProcessed: existing.status === 'PROCESSED', eventId,
        });
      }
      await prisma.webhookEvent.create({
        data: {
          eventId, gateway: 'RAZORPAY', eventType: event,
          razorpayOrderId: extractPaymentEntity(payload)?.order_id || null,
          razorpayPaymentId: extractPaymentEntity(payload)?.id || null,
          signatureVerified: true, status: 'RECEIVED',
          payload: rawBody.slice(0, 5000),
        },
      });
    }

    try {
      if (event === 'payment.authorized') {
        const pe = extractPaymentEntity(payload);
        if (pe) {
          await recordRazorpayPaymentAuthorization({
            razorpayOrderId: pe.order_id, razorpayPaymentId: pe.id,
            paymentEntity: pe,
            gatewayLogs: { source: 'WEBHOOK', event, reconciledAt: new Date().toISOString() },
          });
        }
        await markWebhookEvent(eventId, 'PROCESSED');
        return NextResponse.json({ success: true, message: `Event ${event} processed` });
      }

      if (event === 'payment.captured') {
        const pe = extractPaymentEntity(payload);
        if (!pe) { await markWebhookEvent(eventId, 'FAILED', 'No payment entity'); return NextResponse.json({ error: 'No payment entity' }, { status: 400 }); }
        const result = await confirmRazorpayPayment({
          razorpayOrderId: pe.order_id, razorpayPaymentId: pe.id,
          razorpaySignature: null, paymentEntity: pe, source: 'WEBHOOK',
          gatewayLogs: { event, payload, amount: pe.amount / 100, verifiedAt: new Date().toISOString() },
        });
        await markWebhookEvent(eventId, 'PROCESSED');
        return NextResponse.json({ success: true, message: `Event ${event} processed`, data: result });
      }

      if (event === 'payment.failed') {
        const pe = extractPaymentEntity(payload);
        if (pe) {
          await recordRazorpayPaymentFailure({
            razorpayOrderId: pe.order_id, razorpayPaymentId: pe.id,
            failureCode: pe.error_code || 'PAYMENT_FAILED',
            failureReason: pe.error_description || pe.error_reason || 'Payment failed or declined',
            paymentEntity: pe, source: 'WEBHOOK',
            gatewayLogs: { event, payload, reconciledAt: new Date().toISOString() },
          });
        }
        await markWebhookEvent(eventId, 'PROCESSED');
        return NextResponse.json({ success: true, message: `Event ${event} processed` });
      }

      if (event === 'order.paid') {
        const pe = extractPaymentEntity(payload);
        if (pe) {
          const result = await confirmRazorpayPayment({
            razorpayOrderId: pe.order_id, razorpayPaymentId: pe.id,
            razorpaySignature: null, paymentEntity: pe, source: 'WEBHOOK',
            gatewayLogs: { event, payload, amount: pe.amount / 100, verifiedAt: new Date().toISOString() },
          });
          await markWebhookEvent(eventId, 'PROCESSED');
          return NextResponse.json({ success: true, message: `Event ${event} processed`, data: result });
        }
        await markWebhookEvent(eventId, 'PROCESSED');
        return NextResponse.json({ success: true, message: `Event ${event} processed (no payment entity)` });
      }

      if (event === 'refund.created' || event === 'refund.processed' || event === 'refund.failed') {
        const re = extractRefundEntity(payload);
        if (re) {
          await syncRazorpayRefundEntity({
            razorpayRefundId: re.id, razorpayPaymentId: re.payment_id,
            amountPaise: Number(re.amount || 0), currency: re.currency || 'INR',
            status: re.status || 'pending',
            speed: re.speed_processed || re.speed_requested || 'normal',
            reason: re.notes?.reason || 'Refund', notes: re.notes || null,
            failureReason: re.failure_reason || null, initiatedBy: 'WEBHOOK',
          });
        }
        await markWebhookEvent(eventId, 'PROCESSED');
        return NextResponse.json({ success: true, message: `Event ${event} processed` });
      }

      await markWebhookEvent(eventId, 'IGNORED');
      return NextResponse.json({ success: true, message: `Event ${event} ignored` });
    } catch (dispatchError: any) {
      if (eventId) { await markWebhookEvent(eventId, 'FAILED', dispatchError?.message || 'Dispatch error'); }
      console.error(`Error dispatching webhook event ${event}:`, dispatchError);
      return NextResponse.json({ error: `Event processing failed: ${dispatchError?.message || 'Unknown error'}` }, { status: 500 });
    }
  } catch (error: any) {
    console.error('Error processing Razorpay webhook:', error);
    return NextResponse.json({ error: error.message || 'Webhook parsing failed' }, { status: 500 });
  }
}
