import { useRef } from 'react';
import { Link } from 'react-router-dom';
import { Product } from '../data/products';
import { ProductImage } from './ProductImage';
export function ProductPeek({product}: {product: Product}) {
  const ref = useRef<HTMLDialogElement>(null);
  return <><button onClick={() => ref.current?.showModal()} className="m-3 mt-0 underline text-sm">Quick view</button>
    <dialog ref={ref} aria-label={product.title} className="market-dialog rounded-2xl p-5 max-w-sm w-[94%]">
      <form method="dialog" className="text-right"><button className="p-2">Close</button></form>
      <ProductImage src={product.images[0]} alt={product.title} className="w-full h-44 object-contain"/>
      <h2 className="font-bold text-xl mt-4">{product.title}</h2><p>{product.stockStatus} · ₹{product.price.toLocaleString('en-IN')}</p>
      <Link className="inline-block mt-4 underline" to={`/product/${product.id}`}>View details and options</Link>
    </dialog></>;
}
