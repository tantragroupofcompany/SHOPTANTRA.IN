const sdkUrl = 'https://checkout.razorpay.com/v1/checkout.js';
let pending: Promise<boolean> | undefined;

export function loadRazorpayScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  const ready = () => typeof (window as Window & { Razorpay?: unknown }).Razorpay === 'function';
  if (ready()) return Promise.resolve(true);
  if (pending) return pending;
  pending = new Promise<boolean>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${sdkUrl}"]`);
    const script = existing ?? document.createElement('script');
    const finish = () => {
      clearTimeout(timeout);
      script.removeEventListener('load', finish);
      script.removeEventListener('error', finish);
      if (!ready()) script.remove();
      resolve(ready());
    };
    const timeout = setTimeout(finish, 15000);
    script.addEventListener('load', finish);
    script.addEventListener('error', finish);
    if (!existing) {
      script.src = sdkUrl;
      script.async = true;
      document.head.appendChild(script);
    }
  }).finally(() => { pending = undefined; });
  return pending;
}
