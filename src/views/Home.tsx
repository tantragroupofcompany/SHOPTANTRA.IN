import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowRight, ArrowUpRight, Box, Heart, Pause, Play, ShoppingBag, Sparkles, Store } from 'lucide-react';
import { supabase } from '../lib/supabase';
import './home.css';

type HomeProduct = { id: string; title: string; price: number; image: string; category: string };

const collections = [
  { name: 'Fashion', caption: 'Find your kind of statement', image: '/images/home/fashion.jpg', number: '01' },
  { name: 'Home & Kitchen', caption: 'Make room for lovely things', image: '/images/home/living.jpg', number: '02' },
  { name: 'Electronics', caption: 'A little everyday brilliance', image: '/images/home/accessories.jpg', number: '03' },
  { name: 'Beauty', caption: 'Feel good, your way', image: '/images/home/beauty.jpg', number: '04' },
];

function productImage(images: unknown): string {
  try {
    const parsed = typeof images === 'string' ? JSON.parse(images) : images;
    if (Array.isArray(parsed) && parsed.length) {
      const first = parsed[0];
      return typeof first === 'string' ? first : first?.url || '';
    }
  } catch {
    // A product without a usable image still gets a neutral placeholder.
  }
  return '';
}

export default function Home() {
  const [products, setProducts] = useState<HomeProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [playing, setPlaying] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    let mounted = true;
    async function loadProducts() {
      try {
        // Only approved, active products belong on the public storefront.
        const { data, error } = await supabase.from('products').select('*').eq('status', 'ACTIVE');
        if (!error && data && mounted) {
          setProducts(data.filter((item) => item.title && !/FOREVER FACE WASH|SPREY DUBAI/i.test(item.title)).slice(0, 4).map((item) => ({
            id: item.id,
            title: item.title,
            price: Number(item.price),
            image: productImage(item.images),
            category: item.category || 'ShopTantra',
          })));
        }
      } catch (error) {
        console.error('Failed to fetch products on home:', error);
      } finally {
        if (mounted) setLoading(false);
      }
    }
    loadProducts();
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    video.play().catch(() => setPlaying(false));
  }, []);

  const toggleVideo = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) video.play().catch(() => setPlaying(false));
    else video.pause();
  };

  return (
    <div className="storefront">
      <section className="store-hero">
        <div className="hero-grid store-wrap">
          <div className="hero-copy">
            <div className="eyebrow"><span className="eyebrow-dot" /> THE JOY OF DISCOVERY</div>
            <h1>Find your<br /><em>everyday</em><br />wonder.</h1>
            <p>Good finds, great stories, and a whole marketplace of possibilities. Discover something you love on ShopTantra.</p>
            <div className="hero-actions">
              <Link to="/products" className="store-button primary">Explore the marketplace <ArrowRight size={18} /></Link>
              <Link to="/register/seller" className="text-link">Start selling <ArrowUpRight size={17} /></Link>
            </div>
            <div className="hero-bottom"><span>MADE FOR THE CURIOUS</span><span className="hero-bottom-line" /><a href="#collections">SCROLL TO EXPLORE <ArrowDown size={14} /></a></div>
          </div>
          <div className="hero-art" aria-label="A little inspiration for your next discovery">
            <div className="hero-orbit orbit-one" /><div className="hero-orbit orbit-two" />
            <div className="hero-photo"><img src="/images/home/shopping.jpg" alt="A shopper carrying shopping bags" /></div>
            <div className="float-card float-card-top"><span className="float-icon"><Sparkles size={19} /></span><span><strong>Good things</strong><small>are waiting for you</small></span></div>
            <div className="float-card float-card-bottom"><span className="float-bag"><ShoppingBag size={23} /></span><span><small>DISCOVER MORE</small><strong>Find your happy.</strong></span><ArrowUpRight size={17} /></div>
            <span className="art-star star-one">✳</span><span className="art-star star-two">✳</span>
            <span className="hero-side-label">A WORLD OF GOOD FINDS / SHOP TANTRA</span>
          </div>
        </div>
      </section>

      <div className="discovery-strip" aria-hidden="true"><span>GOOD FINDS</span><i>✳</i><span>HAPPY DAYS</span><i>✳</i><span>MADE FOR YOU</span><i>✳</i><span>SHOP SMALL, DREAM BIG</span><i>✳</i><span>GOOD FINDS</span><i>✳</i><span>HAPPY DAYS</span></div>

      <section id="collections" className="collections store-section store-wrap">
        <div className="section-heading"><div><span className="section-kicker">A LITTLE SOMETHING FOR EVERYONE</span><h2>Explore your <em>interests.</em></h2></div><Link className="round-link" to="/categories">All categories <ArrowUpRight size={18} /></Link></div>
        <div className="collection-grid">
          {collections.map((item) => <Link className="collection-card" key={item.name} to={`/products?category=${encodeURIComponent(item.name)}`}>
            <div className="collection-image"><img src={item.image} alt="" loading="lazy" /><span className="collection-number">{item.number} / 04</span><span className="collection-arrow"><ArrowUpRight size={20} /></span></div>
            <div className="collection-name"><div><h3>{item.name}</h3><p>{item.caption}</p></div><ArrowRight size={19} /></div>
          </Link>)}
        </div>
      </section>

      <section className="finds-section store-section">
        <div className="store-wrap">
          <div className="section-heading"><div><span className="section-kicker">FRESH FROM THE MARKETPLACE</span><h2>Meet your next <em>favourite.</em></h2><p>Discover products from sellers on ShopTantra.</p></div><Link className="round-link" to="/products">Shop all products <ArrowUpRight size={18} /></Link></div>
          {loading ? <p className="products-message">Finding something lovely for you...</p> : products.length ? <div className="product-grid">{products.map((product) => <Link to={`/product/${product.id}`} className="home-product" key={product.id}>
            <div className="product-image">{product.image ? <img src={product.image} alt="" loading="lazy" /> : <ShoppingBag size={48} strokeWidth={1} />}<span><ArrowUpRight size={18} /></span></div>
            <div className="product-info"><small>{product.category}</small><h3>{product.title}</h3><strong>₹{product.price.toLocaleString('en-IN')}</strong></div>
          </Link>)}</div> : <div className="empty-finds"><ShoppingBag size={30} strokeWidth={1.3} /><div><h3>There is more to discover.</h3><p>Explore the marketplace and find something for you.</p></div><Link to="/products" className="text-link">Explore products <ArrowRight size={17} /></Link></div>}
        </div>
      </section>

      <section className="story-section store-wrap store-section">
        <div className="story-media"><video ref={videoRef} src="/images/home/discover.mp4" poster="/images/home/shopping.jpg" muted loop playsInline preload="metadata" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} aria-label="Shopping inspiration video" /><button className="video-control" onClick={toggleVideo} aria-label={playing ? 'Pause video' : 'Play video'}>{playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}</button><span className="video-label">A LITTLE INSPIRATION / 00:10</span></div>
        <div className="story-copy"><span className="section-kicker">THE SHOP TANTRA WAY</span><h2>More than a<br /><em>marketplace.</em></h2><p>It's the thrill of finding just the right thing. The joy of supporting someone's dream. And a little inspiration for every day.</p><div className="story-points"><div><Heart size={20} /><span>Find things you'll love</span></div><div><Store size={20} /><span>Discover independent sellers</span></div><div><Box size={20} /><span>Explore all in one place</span></div></div><Link to="/about" className="round-link">Get to know us <ArrowUpRight size={18} /></Link></div>
      </section>

      <section className="seller-section"><div className="store-wrap seller-inner"><div className="seller-copy"><span className="section-kicker">FOR THE DREAMERS & DOERS</span><h2>Your next chapter<br /><em>starts here.</em></h2><p>Have something wonderful to share? Bring your products to ShopTantra and connect with customers looking for their next great find.</p><Link to="/register/seller" className="store-button light">Become a seller <ArrowRight size={18} /></Link></div><div className="seller-art" aria-hidden="true"><div className="seller-ring ring-1" /><div className="seller-ring ring-2" /><div className="seller-cube"><Store size={56} strokeWidth={1.2} /></div><div className="seller-badge">YOUR IDEAS<br /><strong>deserve to shine.</strong></div><span>✳</span></div></div></section>
      <div className="closing-line store-wrap"><span>GOOD FINDS. GOOD PEOPLE. GOOD DAYS.</span><span>✳</span><span>DISCOVER SOMETHING WONDERFUL</span></div>
    </div>
  );
}
