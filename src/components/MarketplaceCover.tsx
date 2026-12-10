import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, ArrowUpRight, Briefcase, ShoppingBag, Store } from 'lucide-react';

const stories = [
  ['The marketplace edit', 'Local finds.', 'Limitless choice.', 'Discover everyday essentials and distinctive finds from independent sellers across India.', 'Explore products', '/products'],
  ['The pantry edit', 'Fresh picks.', 'Daily essentials.', 'Explore the grocery collection and find something for your next meal.', 'Browse grocery', '/products?category=Grocery'],
  ['The merchant edit', 'Your craft.', 'A bigger market.', 'Bring your store to ShopTantra and connect with buyers across India.', 'Become a seller', '/register/seller'],
];
const entries = [
  { icon: ShoppingBag, title: 'For shoppers', copy: 'Discover the catalogue', to: '/products' },
  { icon: Store, title: 'For sellers', copy: 'Start your own store', to: '/register/seller' },
  { icon: Briefcase, title: 'For business', copy: 'Corporate client access', to: '/corporate-access' },
];

export function MarketplaceCover() {
  const [index, setIndex] = useState(0);
  const [tag, first, second, description, cta, to] = stories[index];
  return <div className="market-cover">
    <section className="market-hero" aria-label="Marketplace highlights">
      <div className="market-copy" key={index} aria-live="polite">
        <small><i /> SHOP TANTRA &nbsp; / &nbsp; {tag}</small>
        <h1>{first}<br/><em>{second}</em></h1>
        <p>{description}</p>
        <Link to={to}>{cta} <ArrowUpRight size={17}/></Link>
      </div>
      <img className="market-art" src="/images/marketplace-edition.svg" width="500" height="340" alt="" />
      <div className="market-controls"><span>0{index + 1} &nbsp; / &nbsp; 03</span>
        <button aria-label="Previous highlight" onClick={() => setIndex((index + 2) % 3)}><ArrowLeft size={15}/></button>
        <button aria-label="Next highlight" onClick={() => setIndex((index + 1) % 3)}><ArrowRight size={15}/></button>
      </div>
    </section>
    <nav aria-label="Marketplace entrances" className="market-entries">{entries.map(({ icon: Icon, title, copy, to }) =>
      <Link key={to} to={to}><i><Icon size={22}/></i><span><strong>{title}</strong><small>{copy}</small></span><ArrowUpRight size={16}/></Link>)}</nav>
  </div>;
}
