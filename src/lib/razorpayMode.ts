/** Live keys require Vercel Production or an explicit self-hosted production deployment. */
export function razorpayEnvironmentMatches(keyId: string): boolean {
  const target = process.env.VERCEL_ENV;
  if (process.env.VERCEL === '1' && !target) return false;
  const selfHostedLive = !target && !process.env.VERCEL && process.env.NODE_ENV === 'production' && process.env.RAZORPAY_MODE === 'live';
  const mode = target === 'production' || selfHostedLive ? 'live' : 'test';
  const configured = process.env.RAZORPAY_MODE?.trim();
  return (!configured || configured === mode) && keyId.startsWith(`rzp_${mode}_`) &&
    (mode !== 'live' || Boolean(process.env.RAZORPAY_WEBHOOK_SECRET?.trim()));
}
