import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { hashPassword, verifyPassword, classifyDbError } from '../../../../lib/authUtils';

import { sendVerificationEmail } from '../../../../lib/email';
import { allocateSellerId } from '../../../../lib/sellerId';
import { processSellerRegistration } from '../../../../lib/sellerRegistrationService';
import crypto from 'crypto';

// ─── Helpers ─────────────────────────────────────────────────────────────

// Indian PAN format: 5 uppercase letters + 4 digits + 1 uppercase letter
const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_REGEX = /^\+?[0-9\s-]{10,15}$/;

// Simple HTML escaping function to prevent XSS
function sanitizeString(str: string): string {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;')
    .replace(/\//g, '&#x2F;');
}

export async function POST(request: Request) {
  try {
    // Ensure additive marketplace schema exists before creating Seller rows
    const { ensureSchema } = await import('../../../../lib/dbBootstrap');
    await ensureSchema();

    const body = await request.json();
    const { email, password, fullName, role, businessInfo } = body;

    // 1. Validation checks
    if (!email || typeof email !== 'string' || !email.trim() || !EMAIL_REGEX.test(email)) {
      return NextResponse.json({ error: 'Please enter a valid email address.' }, { status: 400 });
    }

    if (!password || typeof password !== 'string' || password.length < 6) {
      return NextResponse.json({ error: 'Password must be at least 6 characters long.' }, { status: 400 });
    }

    if (!fullName || typeof fullName !== 'string' || !fullName.trim()) {
      return NextResponse.json({ error: 'Full name is required.' }, { status: 400 });
    }

    const uppercaseRole = role ? role.toUpperCase() : 'BUYER';
    if (!['BUYER', 'SELLER', 'ADMIN'].includes(uppercaseRole)) {
      return NextResponse.json({ error: 'Invalid user role specified.' }, { status: 400 });
    }

    // If registering as admin, only allow if no other admin exists
    if (uppercaseRole === 'ADMIN') {
      const ownerEmail = process.env.ADMIN_ACCOUNT_EMAIL?.trim().toLowerCase();
      const ownerPassword = process.env.ADMIN_ACCOUNT_PASSWORD;
      if (!ownerEmail || !ownerPassword || email.trim().toLowerCase() !== ownerEmail ||
          !crypto.timingSafeEqual(crypto.createHash('sha256').update(password).digest(),
            crypto.createHash('sha256').update(ownerPassword).digest())) {
        return NextResponse.json({error:'Admin registration is restricted.'}, {status:403});
      }
      const adminCount = await prisma.user.count({ where: { role: 'ADMIN' } });
      if (adminCount > 0) {
        return NextResponse.json({ error: 'An administrator account already exists. New admin creation is restricted.' }, { status: 403 });
      }
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanFullName = sanitizeString(fullName.trim());
    const phone = businessInfo?.phone || null;

    if (phone && !PHONE_REGEX.test(phone.replace(/\s+/g, ''))) {
      return NextResponse.json({ error: 'Please enter a valid phone number (10-15 digits).' }, { status: 400 });
    }

    // Validate PAN format (5 letters + 4 digits + 1 letter, e.g. ABCDE1234F)
    if (uppercaseRole === 'SELLER' && businessInfo?.panCard) {
      const cleanPan = businessInfo.panCard.trim().toUpperCase().replace(/\s+/g, '');
      if (!PAN_REGEX.test(cleanPan)) {
        return NextResponse.json({ error: 'Please enter a valid PAN number (e.g. ABCDE1234F).' }, { status: 400 });
      }
    }

    // 2. Prevent Duplicate Email in database
    const emailExists = await prisma.user.findUnique({
      where: { email: cleanEmail }
    });

    let isUpgradingToSeller = false;

    if (emailExists) {
      if (uppercaseRole === 'SELLER') {
        const existingSellerProfile = await prisma.seller.findUnique({
          where: { userId: emailExists.id }
        });
        if (existingSellerProfile) {
          return NextResponse.json({ error: 'An account with this email address is already registered as a seller. Please log in.' }, { status: 400 });
        }

        // Verify password
        if (!verifyPassword(password, emailExists.password)) {
          return NextResponse.json({ error: 'An account with this email address already exists. Please enter your correct password to add the Seller role to your account.' }, { status: 400 });
        }

        if (!['BUYER', 'SELLER'].includes(emailExists.role.toUpperCase())) {
          return NextResponse.json({error:'Use a separate seller account.'}, {status:403});
        }
        isUpgradingToSeller = true;
      } else {
        return NextResponse.json({ error: 'An account with this email address already exists. You can log in directly and access both buyer and seller options.' }, { status: 400 });
      }
    }

    // 3. Prevent Duplicate Phone Number (if provided)
    if (phone) {
      const cleanPhone = phone.trim();
      const phoneExists = await prisma.user.findFirst({
        where: { phone: cleanPhone }
      });
      if (phoneExists && (!isUpgradingToSeller || phoneExists.id !== emailExists?.id)) {
        return NextResponse.json({ error: 'This phone number is already registered to another account.' }, { status: 400 });
      }
    }

    // 3b. Prevent duplicate seller profile
    if (uppercaseRole === 'SELLER') {
      const existingSeller = await prisma.seller.findFirst({
        where: { user: { email: cleanEmail } }
      });
      if (existingSeller) {
        return NextResponse.json({ error: 'A seller account with this email already exists. Please log in.' }, { status: 400 });
      }
    }

    const hashedPassword = hashPassword(password);
    
    // Generate 7-digit OTP if seller
    let unhashedOtp = '';
    let hashedOtp = null;
    let otpExpiresAt = null;
    
    if (uppercaseRole === 'SELLER') {
      unhashedOtp = crypto.randomInt(1000000, 10000000).toString(); // 7 digits
      hashedOtp = hashPassword(unhashedOtp);
      otpExpiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 mins
    }

    // 4. Perform database insertions in a transaction
    const {result, createdSeller} = await prisma.$transaction(async (tx) => {
      let createdSeller: {id:string} | null = null;
      let newUser;
      if (isUpgradingToSeller && emailExists) {
        newUser = await tx.user.update({
          where: { id: emailExists.id },
          data: {
            role: 'SELLER',
            fullName: cleanFullName,
            phone: phone ? phone.trim() : emailExists.phone,
          }
        });
      } else {
        newUser = await tx.user.create({
          data: {
            email: cleanEmail,
            password: hashedPassword,
            role: uppercaseRole,
            fullName: cleanFullName,
            phone: phone ? phone.trim() : null,
          }
        });
      }

      if (uppercaseRole === 'SELLER') {
        const storeName = businessInfo?.storeName || `${cleanFullName}'s Store`;
        // Atomically allocate the permanent, unique Seller ID inside this same
        // transaction so the counter and the seller row commit together.
        const { sellerId } = await allocateSellerId(tx);
        createdSeller = await tx.seller.create({
          data: {
            userId: newUser.id,
            storeName: sanitizeString(storeName.trim()),
            storeDescription: businessInfo?.storeDescription ? sanitizeString(businessInfo.storeDescription.trim()) : null,
            businessType: businessInfo?.businessType ? sanitizeString(businessInfo.businessType.trim()) : 'INDIVIDUAL',
            panNumber: businessInfo?.panCard ? sanitizeString(businessInfo.panCard.trim().toUpperCase()) : null,
            city: businessInfo?.city ? sanitizeString(businessInfo.city.trim()) : null,
            state: businessInfo?.state ? sanitizeString(businessInfo.state.trim()) : null,
            pincode: businessInfo?.pinCode ? sanitizeString(businessInfo.pinCode.trim()) : null,
            status: 'PENDING',
            verificationStatus: 'PENDING_VERIFICATION',
            otpCode: hashedOtp,
            otpExpiresAt: otpExpiresAt,
            lastOtpSentAt: new Date(),
            sellerId,
          }
        });
      }

      return {result:newUser, createdSeller};
    });

    if (uppercaseRole === 'SELLER') {
      // Dispatch verification OTP asynchronously
      sendVerificationEmail(cleanEmail, cleanFullName, unhashedOtp);
      // Fire-and-forget: generate + store the registration PDF and send the
      // confirmation email. Best-effort — never blocks or fails registration.
      if (createdSeller?.id) {
        processSellerRegistration(createdSeller.id);
      }
    }

    console.log(`[USER REGISTERED]: ID=${result.id}, Email=${result.email}, Role=${result.role}`);

    return NextResponse.json({
      success: true,
      message: 'Account created successfully.',
      user: {
        id: result.id,
        email: result.email,
        role: result.role.toLowerCase(),
        fullName: result.fullName,
      }
    });

  } catch (error: any) {
    // Log the full server-side error safely (no secrets printed)
    const safeMessage = typeof error?.message === 'string' ? error.message : String(error);
    const errorCode = error?.code;
    console.error('[register] Unhandled error:', errorCode, safeMessage);

    // Try to classify known DB / Prisma errors into safe customer messages
    const classified = classifyDbError(error);
    if (classified) {
      return NextResponse.json({ error: classified }, { status: 503 });
    }

    // Surface safe, actionable messages for known Prisma / DB constraint errors
    if (safeMessage.includes('Unique constraint') || safeMessage.includes('unique constraint')) {
      if (safeMessage.includes('email')) {
        return NextResponse.json({ error: 'An account with this email address already exists.' }, { status: 400 });
      }
      if (safeMessage.includes('phone')) {
        return NextResponse.json({ error: 'This phone number is already registered to another account.' }, { status: 400 });
      }
      if (safeMessage.includes('userId') || safeMessage.includes('Seller')) {
        return NextResponse.json({ error: 'A seller account for this user already exists. Please log in.' }, { status: 400 });
      }
      return NextResponse.json({ error: 'An account with one of the provided details already exists.' }, { status: 400 });
    }

    if (safeMessage.toLowerCase().includes('password') && safeMessage.toLowerCase().includes('missing')) {
      return NextResponse.json({ error: 'Password is required to create an account.' }, { status: 400 });
    }

    return NextResponse.json(
      { error: 'Registration could not be completed. Please check your details and try again.' },
      { status: 500 }
    );
  }
}
