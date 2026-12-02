import { NextResponse } from 'next/server';
import { prisma } from '../../../lib/prisma';
import { classifyDbError } from '../../../lib/authUtils';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const awb = searchParams.get('awb') || '';
    const orderNumber = searchParams.get('order') || '';
    const phone = searchParams.get('phone') || '';

    if (awb) {
      const shipment = await prisma.shipment.findFirst({
        where: {
          OR: [
            { awbNumber: awb },
            { trackingNumber: awb },
            { shipmentNumber: awb },
          ],
        },
        select: {
          id: true,
          shipmentNumber: true,
          awbNumber: true,
          trackingNumber: true,
          status: true,
          codAmount: true,
          weight: true,
          dispatchDate: true,
          trackingLink: true,
          courierPartner: { select: { name: true } },
          // Only the order NUMBER is returned below. Selecting the whole order
          // row would pull the buyer's address, totals and buyer link into
          // memory on an unauthenticated endpoint for no reason.
          //
          // NOTE: `estimatedDelivery` is deliberately absent — it is NOT a column
          // on Shipment in the Prisma schema. It was previously read off an
          // `include`, where a missing key silently yielded `undefined`. Naming
          // it in a `select` makes Prisma THROW at runtime and turned this public
          // endpoint into a 500, so it must stay out of the select entirely.
          order: { select: { orderNumber: true } },
          trackingUpdates: { orderBy: { timestamp: 'desc' } },
        },
      });

      if (shipment) {
        return NextResponse.json({
          success: true,
          data: {
            shipmentNumber: shipment.shipmentNumber,
            awbNumber: shipment.awbNumber,
            status: shipment.status,
            // Honest: the carrier is only known once a shipment record exists.
            courierName: shipment.courierPartner?.name || 'Carrier not assigned',
            trackingLink: shipment.trackingLink || null,
            codAmount: shipment.codAmount,
            weight: shipment.weight,
            orderNumber: shipment.order?.orderNumber,
            dispatchDate: shipment.dispatchDate,
            updates: shipment.trackingUpdates,
            // `estimatedDelivery` is not a Shipment column; see the note above.
          },
        });
      }

      return NextResponse.json({ error: 'Shipment tracking information not found' }, { status: 404 });
    }

    if (orderNumber && phone) {
      const dbOrder = await prisma.order.findFirst({
        where: {
          OR: [
            { orderNumber: orderNumber },
            { id: orderNumber },
          ],
        },
        include: {
          shipments: {
            include: {
              courierPartner: true,
              trackingUpdates: { orderBy: { timestamp: 'desc' } },
            },
          },
        },
      });

      if (dbOrder) {
        let address: any = {};
        try {
          address = typeof dbOrder.shippingAddress === 'string' ? JSON.parse(dbOrder.shippingAddress) : (dbOrder.shippingAddress || {});
        } catch {
          address = {};
        }
        let rawPhone = address?.phone || '';
        if (!rawPhone && dbOrder.buyerId) {
          const buyerRow = await prisma.user.findUnique({ where: { id: dbOrder.buyerId } });
          rawPhone = buyerRow?.phone || '';
        }
        const addrPhone = String(rawPhone).replace(/\D/g, '');
        const searchPhone = phone.replace(/\D/g, '');

        // Guard against degenerate matches. The previous check was
        // `addrPhone.endsWith(searchPhone) || searchPhone.endsWith(addrPhone)`,
        // and `'anything'.endsWith('')` is ALWAYS true — so a non-numeric
        // phone (e.g. "abc" → "") passed verification for ANY order, letting
        // anyone holding only an order number read that order's shipments.
        // Both sides must now contain a real numeric tail before endsWith
        // is allowed to decide.
        const MIN_PHONE_DIGITS = 6;
        const phoneMatches =
          addrPhone.length >= MIN_PHONE_DIGITS &&
          searchPhone.length >= MIN_PHONE_DIGITS &&
          (addrPhone.endsWith(searchPhone) || searchPhone.endsWith(addrPhone));

        if (phoneMatches) {
          return NextResponse.json({
            success: true,
            orderNumber: dbOrder.orderNumber,
            status: dbOrder.status,
            shipments: dbOrder.shipments.map((ship: any) => ({
              id: ship.id,
              shipmentNumber: ship.shipmentNumber,
              status: ship.status,
              awbNumber: ship.awbNumber,
              trackingNumber: ship.trackingNumber,
              courierName: ship.courierPartner?.name || 'Carrier not assigned',
              trackingLink: ship.trackingLink || null,
              dispatchDate: ship.dispatchDate,
              // NOTE: `estimatedDelivery` is deliberately NOT read here. It is
              // not a column on Shipment (verified against prisma/schema.prisma),
              // so reading it off an `include` only ever yields `undefined` and
              // JSON.stringify then drops the key. /views/Tracking.tsx types it
              // as optional and guards the render, so omitting it is safe.
              updates: ship.trackingUpdates,
            })),
          });
        }

        return NextResponse.json({ error: 'Phone number verification failed. Please enter the phone number used during checkout.' }, { status: 403 });
      }

      return NextResponse.json({ error: 'Order not found. Please check the order number and try again.' }, { status: 404 });
    }

    return NextResponse.json({ error: 'Missing query parameters. Provide AWB/Tracking Number, or Order ID + Phone' }, { status: 400 });
  } catch (error: any) {
    // This route is PUBLIC, so a raw Prisma/Postgres message (which can name the
    // database user, the connector and the SQL) must never reach the caller.
    console.error('[tracking] DB error:', error?.code || error?.message);
    const classified = classifyDbError(error);
    if (classified) {
      return NextResponse.json({ error: classified }, { status: 503 });
    }
    return NextResponse.json({ error: 'Tracking verification failed. Please try again.' }, { status: 500 });
  }
}