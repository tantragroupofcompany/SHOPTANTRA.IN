import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { MasterCourierService } from '../../../../lib/masterCourierService';
import { classifyDbError } from '../../../../lib/authUtils';

export async function POST(request: Request) {
  try {
    // A missing or malformed body must be a client error (400), not a server
    // error. `request.json()` rejects on an empty body, and that rejection used
    // to fall into the catch below and answer 500, so a malformed probe was
    // reported as a server fault. Real checkout callers always send JSON, but
    // the distinction is the correct one and keeps 5xx meaning "we broke".
    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: 'A valid JSON request body with cartItems and deliveryPincode is required.' },
        { status: 400 }
      );
    }

    const { cartItems, deliveryPincode, paymentMode = 'PREPAID' } = body || {};

    if (!cartItems || !Array.isArray(cartItems) || cartItems.length === 0) {
      return NextResponse.json({ error: 'Cart items are required.' }, { status: 400 });
    }

    if (!['PREPAID', 'COD'].includes(paymentMode) || !/^\d{6}$/.test(deliveryPincode || '')) {
      return NextResponse.json({ error: 'Choose a payment method and enter a valid delivery pincode.' }, { status: 400 });
    }

    let totalWeight = 0;
    let maxShippingCost = 0;
    let allWarehousesVerified = true;
    const courierOptionsMap: Record<string, { rate: number; days: number; name: string }> = {};

    for (const item of cartItems) {
      if (!Number.isSafeInteger(item?.quantity) || item.quantity < 1) {
        return NextResponse.json({error:'Invalid cart quantity.'},{status:400});
      }
      const dbProduct = await prisma.product.findUnique({
        where: { id: item.productId || item.product?.id },
        include: {
          seller: {
            include: {
              pickupAddress: true
            }
          }
        }
      });

      if (!dbProduct) {
        return NextResponse.json({ error: `Product not found: ${item.productId}` }, { status: 404 });
      }

      const pickupAddress = dbProduct.seller?.pickupAddress;
      const warehouseVerified = Boolean(pickupAddress && pickupAddress.verificationStatus === 'VERIFIED');
      if (!warehouseVerified) allWarehousesVerified = false;
      const originPincode = pickupAddress?.pincode || dbProduct.seller?.pincode || '395002';

      // Calculate weight for this item (default 0.5kg if not specified)
      const weight = dbProduct.weight ? dbProduct.weight * item.quantity : 0.5 * item.quantity;
      totalWeight += weight;

      // Query rates for this item segment
      const estimates = await MasterCourierService.calculateRates(
        originPincode,
        deliveryPincode,
        weight,
        paymentMode,
        dbProduct.price * item.quantity
      );

      const rates = paymentMode === 'COD' ? estimates.filter(rate => rate.isCodSupported) : estimates;
      if (!rates.length) return NextResponse.json({error:'Delivery unavailable for this payment method.'},{status:409});
      // Accumulate segment costs to get the total shipping charge
      if (rates && rates.length > 0) {
        // `calculateRates()` is ordered cheapest-tier first (SXP_ECONOMY), so
        // index 0 is the lowest platform estimate — not a specific courier.
        const cheapest = rates[0];
        maxShippingCost += cheapest.rate;

        // Group courier rates options to present to client
        for (const r of rates) {
          if (!courierOptionsMap[r.code]) {
            courierOptionsMap[r.code] = { rate: 0, days: r.expectedDays, name: r.name };
          }
          courierOptionsMap[r.code].rate += r.rate;
        }
      }
    }

    // Format list of couriers with accumulated rates
    const couriers = Object.entries(courierOptionsMap).map(([code, val]) => ({
      code,
      name: val.name,
      rate: val.rate,
      expectedDays: val.days
    }));

    return NextResponse.json({
      success: true,
      shippingCharge: maxShippingCost,
      totalWeight,
      couriers,
      warehouseVerified: allWarehousesVerified,
      // The carrier exposes no rate-quote API, so these are ShopTantra platform
      // estimates, not courier quotes. The client must label them as such.
      ratesAreEstimates: true,
    });

  } catch (error: any) {
    // Public checkout path: report a classified outage instead of echoing the
    // raw database error (which can contain credentials/connection details).
    console.error('[shipping/calculate] DB error:', error?.code || error?.message);
    const classified = classifyDbError(error);
    if (classified) {
      return NextResponse.json({ error: classified }, { status: 503 });
    }
    return NextResponse.json({ error: 'Failed to calculate shipping charges. Please try again.' }, { status: 500 });
  }
}
