/** Support both generations of the public catalogue response during a rollout. */
export function cataloguePhotos(row: {product_images?: unknown; images?: unknown; image_url?: unknown; image?: unknown}): string[] {
  for (const field of [row.product_images, row.images, row.image_url, row.image]) {
    const photos = productImages(field);
    if (photos.length) return photos.map(photo => photo.url);
  }
  return [];
}

export function productImages(raw: unknown): {url: string; is_primary: boolean}[] {
  if (typeof raw === 'string' && /^[\s]*[[{"]/.test(raw)) {
    try { raw = JSON.parse(raw); } catch { return []; }
  }
  const images = new Map<string, boolean>();
  for (const entry of Array.isArray(raw) ? raw : [raw]) {
    const value = typeof entry === 'string' ? entry : entry?.url ?? entry?.image ?? entry?.image_url;
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    const url = /^\/\/[a-z0-9]/i.test(trimmed) ? 'https:' + trimmed : trimmed;
    if (!/^(https?:\/\/|\/(?!\/))/i.test(url) || url === '/placeholder.jpg') continue;
    images.set(url, Boolean(images.get(url) || entry?.isPrimary === true || entry?.is_primary === true));
  }
  const sorted = [...images].sort((a,b) => Number(b[1]) - Number(a[1]));
  return sorted.map(([url], i) => ({url, is_primary: i === 0}));
}
