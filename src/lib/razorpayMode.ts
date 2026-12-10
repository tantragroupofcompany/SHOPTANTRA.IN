/** Only Vercel Production may use a live key; every other environment is test-only. */
export function razorpayEnvironmentMatches(keyId: string): boolean {
  const target = process.env.VERCEL_ENV;
  if (process.env.VERCEL === '1' && !target) return false;
  const mode = target === 'production' ? 'live' : 'test';
  const configured = process.env.RAZORPAY_MODE?.trim();
  return (!configured || configured === mode) && keyId.startsWith(`rzp_${mode}_`) &&
    (mode !== 'live' || Boolean(process.env.RAZORPAY_WEBHOOK_SECRET?.trim()));
}
