// Accept modern seller uploads and legacy catalogues containing a plain URL.
export function productImageEntries(input: unknown): {url: string; is_primary: boolean}[] {
  let value = input;
  if (typeof input === 'string') {
    try { value = JSON.parse(input); } catch { value = input; }
  }
  return (Array.isArray(value) ? value : [value]).flatMap(entry => {
    const url = typeof entry === 'string' ? entry : entry?.url;
    return typeof url === 'string' && /^(https?:\/\/|\/(?!\/)|data:image\/)/i.test(url.trim())
      ? [{url: url.trim(), is_primary: Boolean(entry?.isPrimary || entry?.is_primary)}] : [];
  });
}

export function productImages(input: unknown) {
  return productImageEntries(input).sort((a,b) => Number(b.is_primary) - Number(a.is_primary)).map(entry => entry.url);
}
