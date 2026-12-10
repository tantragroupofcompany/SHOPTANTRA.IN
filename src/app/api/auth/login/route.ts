import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { verifyPassword, classifyDbError } from '../../../../lib/authUtils';
import { ensureSchema } from '../../../../lib/dbBootstrap';

import jwt from 'jsonwebtoken';
import crypto from 'crypto';

// Secret key for secure JWT token signing
const JWT_SECRET = process.env.JWT_SECRET;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Auth error categories for structured logging and safe user-facing messages
type AuthErrorCategory =
  | 'INVALID_CREDENTIALS'
  | 'PENDING_APPROVAL'
  | 'EMAIL_NOT_VERIFIED'
  | 'ACCOUNT_SUSPENDED'
  | 'ACCOUNT_BLOCKED'
  | 'ACCOUNT_REJECTED'
  | 'MISSING_SELLER_RECORD'
  | 'INVALID_USER_SELLER_MAPPING'
  | 'MISSING_AUTH_SESSION'
  | 'INVALID_JWT'
  | 'EXPIRED_SESSION'
  | 'UNAUTHORIZED_DASHBOARD_ACCESS'
  | 'AUTHENTICATION_SERVER_ERROR';

const AUTH_ERROR_MESSAGES: Record<AuthErrorCategory, string> = {
  INVALID_CREDENTIALS: 'Invalid email or password.',
  PENDING_APPROVAL: 'Your seller account is awaiting corporate approval.',
  EMAIL_NOT_VERIFIED: 'Please verify your email before logging in.',
  ACCOUNT_SUSPENDED: 'Your seller account has been suspended.',
  ACCOUNT_BLOCKED: 'Your seller account has been blocked.',
  ACCOUNT_REJECTED: 'Your seller account was rejected. Contact support for assistance.',
  MISSING_SELLER_RECORD: 'No seller account is linked to this email address.',
  INVALID_USER_SELLER_MAPPING: 'Your account mapping is invalid. Contact support.',
  MISSING_AUTH_SESSION: 'Authentication session is missing. Please log in again.',
  INVALID_JWT: 'Invalid authentication token. Please log in again.',
  EXPIRED_SESSION: 'Your session has expired. Please log in again.',
  UNAUTHORIZED_DASHBOARD_ACCESS: 'You do not have permission to access this dashboard.',
  AUTHENTICATION_SERVER_ERROR: 'Unable to sign in right now. Please try again later.',
};

// Sensitive fields that must never be logged
const SENSITIVE_FIELDS = new Set([
  'password', 'otpCode', 'otp', 'token', 'secret', 'jwt', 'session', 'cookie',
]);

function sanitizeForLog(obj: any): any {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') return obj;
  if (Array.isArray(obj)) return obj.map(sanitizeForLog);
  if (typeof obj === 'object') {
    const result: any = {};
    for (const [k, v] of Object.entries(obj)) {
      const key = k.toLowerCase();
      if (SENSITIVE_FIELDS.has(key) || key.includes('password') || key.includes('token') || key.includes('secret') || key.includes('otp')) {
        result[k] = '[REDACTED]';
      } else {
        result[k] = sanitizeForLog(v);
      }
    }
    return result;
  }
  return obj;
}

function logAuthError(category: AuthErrorCategory, request: Request, error?: any, extra?: Record<string, any>) {
  const requestId = (request.headers.get('x-request-id') || crypto.randomUUID());
  const logEntry = {
    requestId,
    endpoint: request.url,
    category,
    timestamp: new Date().toISOString(),
    error: error ? sanitizeForLog(error?.message || String(error)) : undefined,
    ...extra,
  };
  console.error('[AUTH_ERROR]', JSON.stringify(logEntry));
}

export async function POST(request: Request) {
  const requestId = (request.headers.get('x-request-id') || crypto.randomUUID());

  try {
    // Make sure additive marketplace schema exists before querying Seller relations.
    // Wrap in try/catch so a schema/bootstrap failure does not block a valid login.
    try {
      await ensureSchema();
    } catch (schemaErr: any) {
      // Schema bootstrap failure must NEVER block login — only warn and continue.
      // The user's credentials and seller status check can still proceed with existing tables.
      logAuthError('AUTHENTICATION_SERVER_ERROR', request, schemaErr, { stage: 'schema_bootstrap', requestId, note: 'non-fatal, login continues' });
      console.warn('[login] Schema bootstrap warning (non-fatal):', schemaErr?.message || schemaErr);
    }

    if (!JWT_SECRET) {
      logAuthError('AUTHENTICATION_SERVER_ERROR', request, new Error('JWT_SECRET not configured'), { stage: 'config', requestId });
      return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
    }

    const body = await request.json();
    const { email, password, username, accountType } = body;

    // Support username as an alternative login identifier (email OR username)
    const loginIdentifier = (username || email || '').toString().trim();
    const isEmail = EMAIL_REGEX.test(loginIdentifier);
    const cleanIdentifier = isEmail ? loginIdentifier.toLowerCase() : loginIdentifier;

    // 1. Validation
    if (!loginIdentifier) {
      return NextResponse.json({ error: 'Email address is required.' }, { status: 400 });
    }
    if (!password || typeof password !== 'string' || !password.trim()) {
      return NextResponse.json({ error: 'Password is required.' }, { status: 400 });
    }

    // 2. Query Database for user (by email or username)
    let dbUser = await prisma.user.findFirst({
      where: isEmail ? { email: cleanIdentifier } : { username: cleanIdentifier },
      include: { sellerProfile: true },
    });

    if (!dbUser) {
      logAuthError('INVALID_CREDENTIALS', request, undefined, { stage: 'user_lookup', reason: 'user_not_found', identifier: cleanIdentifier, requestId });
      return NextResponse.json({ error: 'No account found matching this email address.' }, { status: 404 });
    }

    // 3. Check password using the actual stored hash (bcrypt OR pbkdf2 formats)
    let passwordValid = false;
    try {
      passwordValid = verifyPassword(password, dbUser.password);
    } catch (verifyErr: any) {
      logAuthError('INVALID_CREDENTIALS', request, verifyErr, { stage: 'password_verify', requestId });
      passwordValid = false;
    }

    if (!passwordValid) {
      logAuthError('INVALID_CREDENTIALS', request, undefined, { stage: 'password_verify', reason: 'wrong_password', requestId });
      return NextResponse.json({ error: 'Incorrect password. Please try again.' }, { status: 401 });
    }

    // Check User.isActive flag (account enable/disable)
    if (dbUser.isActive === false) {
      logAuthError('ACCOUNT_BLOCKED', request, undefined, { stage: 'status_check', reason: 'user_deactivated', requestId });
      return NextResponse.json({
        error: 'This account has been deactivated. Contact support for assistance.',
      }, { status: 403 });
    }

    // 3b. When accountType is requested, verify the requested account exists for this identity
    if (accountType) {
      const wanted = String(accountType).toUpperCase();
      if (!buildRoles(dbUser).includes(wanted.toLowerCase()) && wanted !== dbUser.role) {
        return NextResponse.json({error:'This account type is not available for this login.'}, {status:403});
      }
      if (wanted === 'SELLER' && !dbUser.sellerProfile) {
        return NextResponse.json({ error: 'No seller account is linked to this email address.' }, { status: 403 });
      }
      if (wanted === 'ADMIN' && dbUser.role !== 'ADMIN') {
        return NextResponse.json({ error: 'No administrator account is linked to this email address.' }, { status: 403 });
      }
    }

    // 4. Check status if this identity owns a seller profile.
    //    APPROVED + ACTIVE + VERIFIED = LOGIN ALLOWED
    //    PENDING / REJECTED / SUSPENDED / BLOCKED = LOGIN BLOCKED WITH CLEAR MESSAGE
    let effectiveRole: string = 'BUYER';
    if (dbUser.sellerProfile) {
      const sellerStatus = String(dbUser.sellerProfile.status || '').toUpperCase();
      const verificationStatus = String(dbUser.sellerProfile.verificationStatus || '').toUpperCase();

      // PENDING_VERIFICATION on a non-approved/non-active seller means email not yet verified.
      // Corporate approval (status ACTIVE or APPROVED) is the authoritative login condition —
      // email verification is NOT mandatory after an executive approves the seller.
      if (verificationStatus === 'PENDING_VERIFICATION' && sellerStatus !== 'ACTIVE' && sellerStatus !== 'APPROVED') {
        logAuthError('EMAIL_NOT_VERIFIED', request, undefined, {
          stage: 'status_check',
          sellerStatus,
          verificationStatus,
          requestId,
        });
        return NextResponse.json({
          error: 'Please verify your email before accessing your seller account.',
        }, { status: 403 });
      }

      // Block all ineligible seller statuses with clear, distinct messages
      if (sellerStatus === 'PENDING') {
        logAuthError('PENDING_APPROVAL', request, undefined, {
          stage: 'status_check',
          sellerStatus,
          requestId,
        });
        return NextResponse.json({
          error: 'Your seller account is pending corporate approval. Please wait for approval before logging in.',
        }, { status: 403 });
      }
      if (sellerStatus === 'REJECTED') {
        logAuthError('ACCOUNT_REJECTED', request, undefined, {
          stage: 'status_check',
          sellerStatus,
          requestId,
        });
        return NextResponse.json({
          error: 'Your seller account was rejected. Contact support for assistance.',
        }, { status: 403 });
      }
      if (sellerStatus === 'SUSPENDED') {
        logAuthError('ACCOUNT_SUSPENDED', request, undefined, {
          stage: 'status_check',
          sellerStatus,
          requestId,
        });
        return NextResponse.json({
          error: 'This seller account is suspended. Contact support for assistance.',
        }, { status: 403 });
      }
      if (sellerStatus === 'BLOCKED') {
        logAuthError('ACCOUNT_BLOCKED', request, undefined, {
          stage: 'status_check',
          sellerStatus,
          requestId,
        });
        return NextResponse.json({
          error: 'This seller account is blocked. Contact support for assistance.',
        }, { status: 403 });
      }

      // Only ACTIVE or APPROVED sellers may log in
      if (sellerStatus === 'ACTIVE' || sellerStatus === 'APPROVED') {
        effectiveRole = 'SELLER';
        if (dbUser.role === 'BUYER') {
          try {
            await prisma.user.update({
              where: { id: dbUser.id },
              data: { role: 'SELLER' },
            });
            dbUser.role = 'SELLER';
          } catch (healError: any) {
            // Best-effort heal: login must not fail if the backfill write does
            // not land — the JWT below already carries the correct role.
            console.warn('[login] Failed to backfill User.role=SELLER:', healError?.code || healError?.message);
          }
        }
      } else {
        // Unknown/inconsistent status — fail closed
        logAuthError('AUTHENTICATION_SERVER_ERROR', request, undefined, {
          stage: 'status_check',
          reason: 'unknown_status',
          sellerStatus,
          requestId,
        });
        return NextResponse.json({
          error: 'Your seller account status is not valid for login. Contact support.',
        }, { status: 403 });
      }
    } else {
      // No seller profile — if accountType=SELLER was requested, already blocked above.
      // Otherwise BUYER-only login proceeds.
      effectiveRole = accountType ? String(accountType).toUpperCase() : (dbUser.role || 'BUYER');
    }

    const sellerProfileId = dbUser.sellerProfile?.id || null;
    const payload = {
      id: dbUser.id,
      userId: dbUser.id,
      email: dbUser.email,
      role: effectiveRole,
      accountType: effectiveRole,
      sellerId: sellerProfileId,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600, // 1 hour expiry
    };

    const token = jwt.sign(payload, JWT_SECRET, { algorithm: 'HS256' });
    const isProduction = process.env.NODE_ENV === 'production';

    // 6. Build response and set the shared HttpOnly auth cookie so the
    //    middleware RBAC/CSRF-protected APIs (/api/seller, /api/buyer, /api/corporate)
    //    recognise the session. This is the fix for seller/buyer login: previously the
    //    token was only returned in JSON and never stored in a cookie, so every
    //    protected dashboard API returned 401.
    const response = NextResponse.json({
      success: true,
      roles: buildRoles(dbUser),
      accountSelectionRequired: buildRoles(dbUser).length > 1 && !accountType,
      hasBuyer: true,
      hasSeller: !!dbUser.sellerProfile,
      user: {
        id: dbUser.id,
        email: dbUser.email,
        role: effectiveRole.toLowerCase(),
        fullName: dbUser.fullName,
        phone: dbUser.phone,
      },
      session: {
        access_token: token,
        token_type: 'bearer',
        expires_in: 3600,
        refresh_token: `refresh_${Math.random().toString(36).substring(2, 10)}`,
        user: {
          id: dbUser.id,
          email: dbUser.email,
        },
      },
      profile: {
        id: dbUser.id,
        user_id: dbUser.id,
        role: effectiveRole.toLowerCase(),
        full_name: dbUser.fullName,
        phone: dbUser.phone,
        has_seller_profile: !!dbUser.sellerProfile,
        is_active: true,
        created_at: dbUser.createdAt,
        updated_at: dbUser.updatedAt,
        seller_id: dbUser.sellerProfile?.id || null,
      },
    });

    response.cookies.set({
      name: 'auth_token',
      value: token,
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      path: '/',
      maxAge: 3600,
    });

    // A non-HttpOnly flag cookie so the SPA can detect the active account type.
    response.cookies.set({
      name: 'auth_role',
      value: effectiveRole.toLowerCase(),
      httpOnly: false,
      secure: isProduction,
      sameSite: 'lax',
      path: '/',
      maxAge: 3600,
    });

    return response;
    } catch (error: any) {
    // Classify known DB / Prisma errors into safe customer-facing messages
    const classified = classifyDbError(error);
    if (classified) {
      logAuthError('AUTHENTICATION_SERVER_ERROR', request, error, { stage: 'unhandled', classified, requestId });
      console.error('[login] DB error:', error?.code || error?.message);
      return NextResponse.json({ error: classified }, { status: 503 });
    }

    logAuthError('AUTHENTICATION_SERVER_ERROR', request, error, { stage: 'unhandled', requestId });
    console.error('Error during database authentication login:', error?.code || error?.message);
    return NextResponse.json(
      { error: AUTH_ERROR_MESSAGES.AUTHENTICATION_SERVER_ERROR },
      { status: 500 }
    );
  }
}

function buildRoles(dbUser: any): string[] {
  const roles: string[] = [];
  if (dbUser.email) {
    // Every identity row can act as a BUYER (buyer orders rely on the User record).
    roles.push('buyer');
  }
  if (dbUser.sellerProfile) {
    roles.push('seller');
  }
  if (dbUser.role === 'ADMIN') {
    roles.push('admin');
  }
  return roles;
}
