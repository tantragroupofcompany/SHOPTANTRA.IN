import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { requireRole } from './middleware/index';

// In-memory rate limiting map (IP -> timestamps)
const rateLimitMap = new Map<string, number[]>();
const LIMIT = 100; // max requests
const WINDOW = 60 * 1000; // 1 minute window in ms

export async function proxy(request: NextRequest) {
  const ip = request.headers.get('x-forwarded-for') || '127.0.0.1';
  const path = request.nextUrl.pathname;
  const response = NextResponse.next();

  // 1. SECURITY HEADERS
  // img-src/connect-src include the configured Supabase project host so seller
  // logos and product photos actually render. The previous static allow-list
  // (self + pexels + unsplash) silently blocked every Supabase-hosted image at
  // the browser level, which is why uploads "succeeded" but photos never
  // appeared. The host is derived from NEXT_PUBLIC_SUPABASE_URL so no secret
  // is ever embedded; unknown hosts fall back to the static list.
  const supabaseHost = (() => {
    try {
      const raw = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '';
      const host = raw ? new URL(raw).host : '';
      return host && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ? host : '';
    } catch {
      return '';
    }
  })();
  const imgSrc = `img-src 'self' blob: data: https://images.pexels.com https://images.unsplash.com https://m.media-amazon.com/images/ https://*.supabase.co https://*.supabase.in${supabaseHost ? ` https://${supabaseHost}` : ''}`;
  const connectSrc = `connect-src 'self' https://checkout.razorpay.com https://api.razorpay.com${supabaseHost ? ` https://${supabaseHost}` : ' https://*.supabase.co https://*.supabase.in'}`;
  const cspHeader = `
    default-src 'self';
    script-src 'self' 'unsafe-inline' 'unsafe-eval' https://checkout.razorpay.com;
    style-src 'self' 'unsafe-inline' https://fonts.googleapis.com;
    ${imgSrc};
    media-src 'self' blob:${supabaseHost ? ` https://${supabaseHost}` : ' https://*.supabase.co https://*.supabase.in'};
    font-src 'self' https://fonts.gstatic.com;
    ${connectSrc};
    frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com;
  `.replace(/\s{2,}/g, ' ').trim();

  response.headers.set('Content-Security-Policy', cspHeader);
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  response.headers.set('X-XSS-Protection', '1; mode=block');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  // 2. RATE LIMITING FOR API PATHS
  if (path.startsWith('/api')) {
    const now = Date.now();
    let timestamps = rateLimitMap.get(ip) || [];
    
    timestamps = timestamps.filter(t => now - t < WINDOW);
    
    if (timestamps.length >= LIMIT) {
      return new NextResponse(
        JSON.stringify({ error: 'Too many requests. Please try again later.' }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      );
    }
    
    timestamps.push(now);
    rateLimitMap.set(ip, timestamps);

    // 3. CSRF PROTECTION ON API POST/PUT/DELETE
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(request.method)) {
      const origin = request.headers.get('origin');
      const host = request.headers.get('host');
      
      if (origin && host) {
        try {
          const originUrl = new URL(origin);
          if (originUrl.host !== host) {
            return new NextResponse(
              JSON.stringify({ error: 'CSRF validation failed. Invalid Origin.' }),
              { status: 403, headers: { 'Content-Type': 'application/json' } }
            );
          }
        } catch (e) {
          // Invalid origin URL, skip check
        }
      }
    }
  }

  // 4. EXEMPT PUBLIC ROUTES FROM RBAC
  const publicApiPaths = [
    '/api/auth/login',
    '/api/auth/register',
    '/api/auth/forgot-password',
    '/api/auth/reset-password',
    '/api/auth/verify-otp',
    '/api/auth/resend-otp',
    '/api/auth/admin/request-otp',
    '/api/auth/admin/verify-otp',
    '/api/corporate/login',
    '/api/corporate/verify',  // Must be public to verify JWT cookie
    '/api/contact/submit',
    '/api/newsletter/subscribe',
    '/api/checkout/verify',
    '/api/supabase-polyfill',
  ];

  // Skip RBAC for public API paths
  const isPublicApi = publicApiPaths.some(p => path.startsWith(p));
  if (isPublicApi) {
    return response;
  }

  // 5. ROLE-BASED ACCESS CONTROL (RBAC) FOR PROTECTED APIS
  if (
    path.startsWith('/api/founder') ||
    path.startsWith('/api/admin') ||
    path.startsWith('/api/management') ||
    path.startsWith('/api/corporate') ||
    path.startsWith('/api/seller') ||
    path.startsWith('/api/shipment') ||
    path.startsWith('/api/buyer') ||
    path === '/api/analytics' ||
    path.startsWith('/api/analytics/')
  ) {
    // Sign-out must stay reachable even when the session has already expired,
    // otherwise a stale executive cookie could never be cleared. The route
    // itself only expires cookies and returns no data.
    const isCorporateLogout =
      path === '/api/corporate/logout' || path.startsWith('/api/corporate/logout/');
    if (path.startsWith('/api/founder')) {
      const guard = await requireRole(request, ['FOUNDER']);
      if (guard instanceof NextResponse) return guard;
    } else if (path.startsWith('/api/admin') || path.startsWith('/api/management')) {
      const guard = await requireRole(request, ['FOUNDER', 'CEO_MD', 'CHAIRMAN', 'ADMIN']);
      if (guard instanceof NextResponse) return guard;
    } else if (path.startsWith('/api/corporate') && !isCorporateLogout) {
      const guard = await requireRole(request, ['FOUNDER', 'CEO_MD', 'CHAIRMAN']);
      if (guard instanceof NextResponse) return guard;
    } else if (path === '/api/seller/profile' || path.startsWith('/api/seller/profile?') || path === '/api/seller/approval-status' || path.startsWith('/api/seller/approval-status?')) {
      // User profile and seller approval status can be reached by any authenticated session (including buyer and executives)
      const guard = await requireRole(request, ['BUYER', 'SELLER', 'ADMIN', 'FOUNDER', 'CEO_MD', 'CHAIRMAN']);
      if (guard instanceof NextResponse) return guard;
    } else if (path.startsWith('/api/seller')) {
      const guard = await requireRole(request, ['SELLER', 'ADMIN', 'FOUNDER', 'CEO_MD', 'CHAIRMAN']);
      if (guard instanceof NextResponse) return guard;
    } else if (path.startsWith('/api/shipment')) {
      // Shipment booking/labeling was previously NOT matched by any prefix
      // above, so /api/shipment/* was reachable with no session at all: an
      // anonymous request reached the handlers and answered 400 instead of
      // 401. That exposed shipment creation, label PDFs (customer name, phone
      // and full delivery address) and shipment cancellation to anyone. The
      // only callers are the authenticated seller and admin dashboards, so the
      // same roles that may read or mutate seller data gate these routes.
      const guard = await requireRole(request, ['SELLER', 'ADMIN', 'FOUNDER', 'CEO_MD', 'CHAIRMAN']);
      if (guard instanceof NextResponse) return guard;
    } else if (path.startsWith('/api/buyer')) {
      const guard = await requireRole(request, ['BUYER', 'SELLER', 'ADMIN', 'FOUNDER', 'CEO_MD', 'CHAIRMAN']);
      if (guard instanceof NextResponse) return guard;
    } else if (path.startsWith('/api/analytics')) {
      // This endpoint matched NONE of the guarded prefixes above, so it fell
      // through completely unauthenticated: anyone could read company-wide
      // revenue, customer/seller/product totals, top products and the payout
      // ledger - and could pass ?sellerId=<any id> to read one seller's private
      // figures. It is consumed only by the admin dashboard, the admin revenue
      // page and the seller dashboard/analytics, which authenticate as ADMIN,
      // FOUNDER, CEO_MD or SELLER.
      //
      // Requiring a session here closes the leak without weakening anything:
      // SELLER keeps access because sellers legitimately read their own
      // analytics, and the role check is repeated inside the route (see the
      // sellerId scoping below) so one seller cannot read another's numbers.
      const guard = await requireRole(request, ['SELLER', 'ADMIN', 'FOUNDER', 'CEO_MD', 'CHAIRMAN']);
      if (guard instanceof NextResponse) return guard;
    }
  }

  return response;
}
export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.png$).*)'],
};