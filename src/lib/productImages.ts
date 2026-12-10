export function productImages(raw: unknown): {url: string; is_primary: boolean}[] {
  if (typeof raw === 'string' && /^[\s]*[[{"]/.test(raw)) {
    try { raw = JSON.parse(raw); } catch { return []; }
  }
  const images = new Map<string, boolean>();
  for (const entry of Array.isArray(raw) ? raw : [raw]) {
    const value = typeof entry === 'string' ? entry : entry?.url ?? entry?.image ?? entry?.image_url;
    if (typeof value !== 'string') continue;
    const url = value.trim();
    if (!/^(https?:\/\/|\/(?!\/))/i.test(url) || url === '/placeholder.jpg') continue;
    images.set(url, Boolean(images.get(url) || entry?.isPrimary === true || entry?.is_primary === true));
  }
  const sorted = [...images].sort((a,b) => Number(b[1]) - Number(a[1]));
  return sorted.map(([url], i) => ({url, is_primary: i === 0}));
}
