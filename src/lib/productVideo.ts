// Product demos must be public objects under the authenticated seller's folder.
export function sellerVideoUrl(value: unknown, sellerId: string, storageOrigin: string): string | null {
  if (typeof value !== 'string' || !sellerId || !storageOrigin || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.origin !== new URL(storageOrigin).origin ||
        url.username || url.password || url.search || url.hash) return null;
    const prefix = '/storage/v1/object/public/product-videos/' + encodeURIComponent(sellerId) + '/';
    if (!url.pathname.startsWith(prefix)) return null;
    const key = url.pathname.slice(prefix.length);
    return /^(?:[a-z0-9_-]+\/)*[a-z0-9_-][a-z0-9._-]*\.(mp4|m3u8)$/i.test(key) ? url.href : null;
  } catch { return null; }
}
