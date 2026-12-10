import type { ImgHTMLAttributes } from 'react';

const unavailable = '/product-unavailable.svg';

export function ProductPhoto({ src, alt, ...rest }: ImgHTMLAttributes<HTMLImageElement>) {
  return <img {...rest} src={src || unavailable} alt={alt || ''} onError={({currentTarget}) => {
    if (currentTarget.getAttribute('src') !== unavailable) currentTarget.src = unavailable;
  }} />;
}
