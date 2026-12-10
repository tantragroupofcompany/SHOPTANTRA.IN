import { getImageProps } from 'next/image';
import type { ImgHTMLAttributes } from 'react';
export const unavailableImage = '/images/product-unavailable.svg';

// Optimize the storage hosts allowed by next.config.mjs. Other seller URLs
// remain untouched, including signed URLs that must be requested directly.
export function ProductImage({src, alt = '', sizes = '(max-width: 640px) 50vw, 33vw', ...props}: ImgHTMLAttributes<HTMLImageElement>) {
  const retailImage = src?.startsWith('https://m.media-amazon.com/images/I/');
  const optimize = src && (retailImage || /^https:\/\/(?:[\w-]+\.supabase\.(?:co|in)|images\.(?:unsplash|pexels)\.com|shoptantra\.in)\//i.test(src)) && !src.includes('?') && !/\.svg$/i.test(src);
  const source = optimize ? getImageProps({src, alt, width: 700, height: 700, sizes}).props : {src: src || unavailableImage};
  return <img loading="lazy" decoding="async" {...source} {...props} alt={alt}
    onError={({currentTarget}) => {
      if (currentTarget.hasAttribute('srcset') && src) {
        currentTarget.removeAttribute('srcset');
        currentTarget.src = src;
      } else if (currentTarget.getAttribute('src') !== unavailableImage) currentTarget.src = unavailableImage;
    }} />;
}
