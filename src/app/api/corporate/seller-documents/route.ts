import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { requireRole } from '../../../../middleware/index';
import { classifyDbError } from '../../../../lib/authUtils';
import { ensureSchema } from '../../../../lib/dbBootstrap';
import { createClient } from '@supabase/supabase-js';

const CORPORATE_APPROVERS = ['FOUNDER', 'CEO_MD', 'CHAIRMAN'];
const PDF_BUCKET = 'seller-documents';
const SIGNED_URL_EXPIRY = 3600; // 1 hour

function getSupabaseAdmin() {
  let url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!url || !key || !/^https?:\/\/.+/.test(url)) return null;
  url = url.replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
  return createClient(url, key);
}

// GET /api/corporate/seller-documents?sellerId=xxx
// Returns all seller documents with signed download URLs
export async function GET(request: Request) {
  const guard = await requireRole(request, CORPORATE_APPROVERS);
  if (guard instanceof NextResponse) return guard;

  try {
    try {
      await ensureSchema();
    } catch (schemaErr: any) {
      console.warn('[corporate/seller-documents] Schema bootstrap warning:', schemaErr?.message || schemaErr);
    }

    const { searchParams } = new URL(request.url);
    const sellerId = searchParams.get('sellerId');

    // Build query — either all docs or docs for a specific seller
    const where: Record<string, any> = {};
    if (sellerId) {
      where.sellerProfileId = sellerId;
    }

    const documents = await prisma.sellerDocument.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        seller: {
          select: {
            id: true,
            storeName: true,
            sellerId: true,
            status: true,
            verificationStatus: true,
            city: true,
            state: true,
            createdAt: true,
            user: {
              select: { fullName: true, email: true, phone: true },
            },
          },
        },
      },
    });

    // Generate signed URLs for documents that have a storageKey
    const admin = getSupabaseAdmin();
    const enriched = await Promise.all(
      documents.map(async (doc) => {
        let downloadUrl: string | null = null;
        if (doc.storageKey && admin) {
          try {
            const { data } = await admin.storage
              .from(PDF_BUCKET)
              .createSignedUrl(doc.storageKey, SIGNED_URL_EXPIRY);
            downloadUrl = data?.signedUrl || null;
          } catch (urlErr: any) {
            console.warn('[seller-documents] Signed URL generation failed:', urlErr?.message || urlErr);
          }
        }
        return {
          id: doc.id,
          sellerProfileId: doc.sellerProfileId,
          sellerBusinessId: doc.sellerBusinessId,
          documentType: doc.documentType,
          generationStatus: doc.generationStatus,
          lastDeliveryStatus: doc.lastDeliveryStatus,
          generatedAt: doc.generatedAt,
          createdAt: doc.createdAt,
          storageKey: doc.storageKey,
          downloadUrl,
          seller: doc.seller
            ? {
                id: doc.seller.id,
                storeName: doc.seller.storeName,
                sellerId: doc.seller.sellerId,
                status: doc.seller.status,
                verificationStatus: doc.seller.verificationStatus,
                city: doc.seller.city,
                state: doc.seller.state,
                registeredAt: doc.seller.createdAt,
                owner: doc.seller.user,
              }
            : null,
        };
      })
    );

    return NextResponse.json({
      success: true,
      data: {
        documents: enriched,
        total: enriched.length,
      },
    });
  } catch (error: any) {
    console.error('[corporate/seller-documents] Error:', error);
    const classified = classifyDbError(error);
    if (classified) {
      return NextResponse.json(
        { success: false, error: 'Unable to fetch seller documents right now. Please try again.' },
        { status: 503 }
      );
    }
    return NextResponse.json({ success: false, error: 'Failed to fetch seller documents' }, { status: 500 });
  }
}

// POST /api/corporate/seller-documents/regenerate
// Trigger PDF regeneration for a specific seller
export async function POST(request: Request) {
  const guard = await requireRole(request, CORPORATE_APPROVERS);
  if (guard instanceof NextResponse) return guard;

  try {
    const body = await request.json();
    const { sellerId } = body || {};

    if (!sellerId) {
      return NextResponse.json({ success: false, error: 'sellerId is required' }, { status: 400 });
    }

    // Fire-and-forget PDF regeneration
    const { processSellerRegistration } = await import('../../../../lib/sellerRegistrationService');
    // Delete existing FAILED docs to allow regeneration
    await prisma.sellerDocument.deleteMany({
      where: { sellerProfileId: sellerId, generationStatus: { in: ['FAILED', 'PENDING'] } },
    });
    // Trigger regeneration asynchronously
    processSellerRegistration(sellerId).catch((e: any) => {
      console.error('[seller-documents] Regeneration trigger error:', e?.message || e);
    });

    return NextResponse.json({
      success: true,
      message: 'PDF regeneration triggered. Check back in a few seconds.',
    });
  } catch (error: any) {
    console.error('[corporate/seller-documents] Regenerate error:', error);
    return NextResponse.json({ success: false, error: 'Failed to trigger regeneration' }, { status: 500 });
  }
}
