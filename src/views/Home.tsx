import { ProductImage } from '../components/ProductImage';
import { productImages } from '../lib/productImages';
import { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Smartphone, Heart, ChevronDown, Mail, Phone, MapPin, ShieldCheck, Send, Check } from 'lucide-react';
import { ProductPeek } from '../components/ProductPeek';
import { MarketplaceCover } from '../components/MarketplaceCover';
import { mockProducts, CATEGORIES_LIST, Product } from '../data/products';
import { useApp } from '../context/AppContext';
import { supabase } from '../lib/supabase';

const edits = ['New arrivals', 'Trending', 'Best sellers', 'Featured', 'Special offers'];
export default function Home() {

  const { toggleWishlist, isInWishlist, addNotification } = useApp();

  const [ranks, setRanks] = useState<{trending: string[]; best: string[]} | null>(null);
  const [rankError, setRankError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/catalogue/rankings', {signal: controller.signal})
      .then(async res => { if (!res.ok) throw Error(); setRanks(await res.json()); })
      .catch(() => { if (!controller.signal.aborted) setRankError(true); });
    return () => controller.abort();
  }, []);
  const [edit, setEdit] = useState(edits[0]);
  const [catalogueError, setCatalogueError] = useState(false);
  const [featured, setFeatured] = useState<Set<string>>(new Set());
  const [dbProducts, setDbProducts] = useState<Product[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(true);

  useEffect(() => {
    const fetchDbProducts = async () => {
      try {
        // STOREFRONT VISIBILITY RULE.
        //
        // This query used to be `.select('*')` with no status filter, so the
        // homepage published EVERY product row - seller drafts, products still
        // awaiting review, and products an executive had explicitly rejected or
        // blocked. That is the "unapproved products leak onto the storefront"
        // defect, and it is also why a legitimately published product was
        // indistinguishable from the noise around it.
        //
        // The site's own rule (see /products and the vendor store page, which
        // both filter on status) is that only ACTIVE products are customer
        // visible. `mode: 'insensitive'` in the polyfill means a row stored as
        // 'ACTIVE' or 'active' is matched, so legacy casing cannot hide a
        // legitimately published product either.
        const { data, error } = await supabase
          .from('products')
          .select('*')
          .eq('status', 'ACTIVE').order('createdAt', { ascending: false });

        if (error) throw error;
        if (data) {
          const formatted: Product[] = [];
          for (const item of data) {
            const imagesArray = productImages(item.product_images ?? item.images);

            let variants = { colors: [], sizes: [] };
            if (item.variants) {
              try {
                variants = typeof item.variants === 'string' ? JSON.parse(item.variants) : item.variants;
              } catch (e) {
                console.warn('Failed to parse home product variants:', e);
              }
            }

            let specifications = {};
            if (item.specifications) {
              try {
                specifications = typeof item.specifications === 'string' ? JSON.parse(item.specifications) : item.specifications;
              } catch (e) {
                console.warn('Failed to parse home product specifications:', e);
              }
            }

            const sellerName = item.store_name || '';
            const price = Number(item.price);
            const comparePrice = Number(item.comparePrice || item.compare_price || price);
            const discount = comparePrice > price ? Math.round(((comparePrice - price) / comparePrice) * 100) : 0;

            if (item.title && (item.title.toUpperCase().includes('FOREVER FACE WASH') || item.title.toUpperCase().includes('SPREY DUBAI'))) {
              continue;
            }

            formatted.push({
              id: item.id,
              title: item.title,
              seller: sellerName,
              sellerId: item.sellerId || item.seller_id,
              price: price,
              originalPrice: comparePrice,
              discount: discount,
              rating: Number(item.rating || 0),
              reviewsCount: Number(item.reviewsCount || item.reviews_count || 0),
              category: item.category || 'General',
              images: imagesArray,
              description: item.description || '',
              stockStatus: item.stock > 5 ? 'In Stock' : item.stock > 0 ? 'Low Stock' : 'Out of Stock',
              stockCount: item.stock || 0,
              variants: variants || { colors: [], sizes: [] },
              specifications: specifications || {},
              reviews: []
            });
          }
          setFeatured(new Set(data.filter((row: {is_featured?: boolean}) => row.is_featured).map((row: {id: string}) => row.id)));
          setDbProducts(formatted);
        }
      } catch (err) {
        setCatalogueError(true);
        console.error('Failed to fetch products on home:', err);
      } finally {
        setLoadingProducts(false);
      }
    };
    fetchDbProducts();
  }, []);

  const allProducts = useMemo(() => {
    return [...mockProducts, ...dbProducts];
  }, [dbProducts]);

  const ranked = edit === 'Trending' || edit === 'Best sellers';
  const products = ranked ? (ranks?.[edit === 'Trending' ? 'trending' : 'best'] || []).flatMap(id => allProducts.find(p => p.id === id) || []) : allProducts.filter(p => edit === 'Special offers' ? p.discount > 0 : edit === 'Featured' ? featured.has(p.id) : true).slice(0, 8);
  // FAQ Accordion State
  const [faqActive, setFaqActive] = useState<number | null>(null);
  const toggleFaq = (index: number) => {
    setFaqActive(faqActive === index ? null : index);
  };

  // Contact Form State
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactMsg, setContactMsg] = useState('');
  const [contactSent, setContactSent] = useState(false);

  const [sending, setSending] = useState(false);
  const [contactError, setContactError] = useState(false);
  const handleContactSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (contactName && contactEmail && contactMsg) {
      if (sending) return;
      setSending(true);
      setContactError(false);
      setContactSent(false);
      try {
        const res = await fetch('/api/contact/submit', {method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({name:contactName,email:contactEmail,message:contactMsg})});
        if (!res.ok) throw Error();
      } catch { setContactError(true); return; } finally { setSending(false); }
      setContactSent(true);
      addNotification(
        'Message Submitted',
        `Thanks ${contactName}! Our team will email you at ${contactEmail} soon.`,
        'system'
      );
      setContactName('');
      setContactEmail('');
      setContactMsg('');
      setTimeout(() => setContactSent(false), 5000);
    }
  };

  // Categories icons list mapping
  const categoryIcons: Record<string, string> = {
    'Electronics': '📱',
    'Fashion': '👕',
    'Home & Kitchen': '🍳',
    'Beauty': '💄',
    'Grocery': '🌾',
    'Books': '📚',
    'Toys': '🧸',
    'Sports': '🏸',
    'Automotive': '🚗',
    'Mobile Accessories': '🔌',
    'Furniture': '🪑',
    'Health': '💊'
  };

  return (
    <div className="w-full bg-white dark:bg-brand-navy-dark overflow-hidden transition-colors duration-300">
      
      <MarketplaceCover />
      {/* 2. CATEGORIES SECTION */}
      <section className="py-12 bg-white dark:bg-brand-navy-dark">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center max-w-xl mx-auto mb-10">
            <h2 className="text-2xl sm:text-3xl font-extrabold text-brand-navy dark:text-white mb-2.5">
              Shop by Category
            </h2>
            <p className="text-gray-500 dark:text-gray-400 text-xs">Explore products across our 12 dedicated commerce categories</p>
          </div>
          
          <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-4">
            {CATEGORIES_LIST.map((cat) => (
              <Link
                key={cat}
                to={`/products?category=${encodeURIComponent(cat)}`}
                className="group bg-gray-50/70 dark:bg-brand-navy/40 border border-gray-100 dark:border-brand-navy-light/10 rounded-2xl p-4 text-center hover:bg-brand-orange/10 hover:border-brand-orange hover:scale-105 transition-all"
              >
                <span className="text-2xl block mb-2">{categoryIcons[cat] ?? '📦'}</span>
                <span className="text-[11px] font-bold text-gray-800 dark:text-gray-200 group-hover:text-brand-orange transition-colors truncate block">
                  {cat}
                </span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      <section className="max-w-7xl mx-auto px-4 sm:px-8 py-10 dark:text-white">
        <small className="text-xs font-bold uppercase tracking-widest text-orange-700 dark:text-orange-300">Catalogue / Discover</small>
        <h2 className="text-3xl font-bold my-3">The shopping edit</h2>
        <div className="flex flex-wrap gap-2 mb-5">{edits.map(label => <button key={label} aria-pressed={edit === label} onClick={() => setEdit(label)} className={`rounded-full border px-4 py-2 text-sm ${edit === label ? 'bg-brand-navy text-white' : 'bg-white text-brand-navy'}`}>{label}</button>)}</div>
        {loadingProducts || (ranked && !ranks && !rankError) ? <div role="status" className="rounded-xl bg-slate-100 p-8 animate-pulse text-slate-600">Loading the catalogue…</div> :
          products.length ? <div className="grid grid-cols-2 md:grid-cols-4 gap-4">{products.map(p => <article key={p.id} className="group border rounded-2xl overflow-hidden bg-white text-brand-navy hover:shadow-lg transition-shadow">
            <Link to={`/product/${p.id}`}><div className="aspect-square overflow-hidden"><ProductImage src={p.images[0]} alt={p.title} className="w-full h-full object-contain group-hover:scale-105 transition-transform" /></div><div className="px-4 pt-3"><small>{p.category}</small><h3 className="font-bold">{p.title}</h3></div></Link>
            <div className="flex items-center justify-between px-4 pb-3"><b>₹{p.price.toLocaleString('en-IN')}</b><button className="p-2" aria-label={`Wishlist: ${p.title}`} aria-pressed={isInWishlist(p.id)} onClick={() => toggleWishlist(p)}><Heart size={19} fill={isInWishlist(p.id) ? 'currentColor' : 'none'}/></button></div>
          <ProductPeek product={p}/></article>)}</div> : <p role="status" className="bg-slate-50 border rounded-xl p-6 text-slate-600">{catalogueError || (ranked && rankError) ? 'The catalogue could not be loaded.' : 'No listings available in this collection yet.'} <Link to="/products" className="underline">Browse all products</Link></p>}
      </section>
      {dbProducts.some(p => featured.has(p.id) && p.seller) && <section className="max-w-7xl mx-auto px-6 py-8 dark:text-white"><h2 className="font-bold text-2xl">Featured stores</h2><div className="flex flex-wrap gap-4 mt-4">{Array.from(new Map(dbProducts.filter(p => featured.has(p.id) && p.seller).map(p => [p.sellerId, p.seller]))).map(([id, name]) => <Link className="rounded-full border px-4 py-2" key={id} to={`/store/${id}`}>{name}</Link>)}</div></section>}
      <section className="bg-brand-navy text-white py-10 px-6 text-center"><ShieldCheck className="mx-auto mb-2"/><h2 className="text-2xl font-bold">Shop with confidence</h2><p className="my-3">Know how delivery, returns and order updates work before you buy.</p><div className="flex flex-wrap justify-center gap-5 underline"><Link to="/shipping-policy">Delivery information</Link><Link to="/refund-policy">Return policy</Link><Link to="/tracking">Track an order</Link></div></section>

      {/* 10. DOWNLOAD MOBILE APP SECTION */}
      <section className="py-14 bg-white dark:bg-brand-navy-dark">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="bg-gradient-to-r from-brand-navy to-brand-navy-light rounded-3xl text-white p-8 md:p-14 overflow-hidden relative shadow-xl">
            <div className="max-w-md space-y-5 z-10 relative">
              <span className="bg-brand-orange text-white text-[9px] font-black uppercase px-2.5 py-1 rounded-md">Unified App Ecosystem</span>
              <h3 className="text-2xl sm:text-4xl font-extrabold leading-tight">Take SHOPTANTRA with you everywhere</h3>
              <p className="text-xs sm:text-sm text-gray-300 leading-relaxed">
                Download the customer shopping app or log in to the seller dashboard to manage listings. Fully compatible with Android & iOS.
              </p>
              
              <div className="flex flex-wrap gap-3 pt-2">
                <Link
                  to="/mobile-preview"
                  className="bg-brand-orange hover:bg-brand-orange-hover text-white font-bold py-2.5 px-5 rounded-lg text-xs flex items-center gap-1.5 shadow"
                >
                  <Smartphone size={16} />
                  Launch Interactive Simulator
                </Link>
              </div>
            </div>

            {/* Visual design element representing mobile apps */}
            <div className="absolute right-0 bottom-0 top-0 w-1/2 hidden md:flex items-end justify-center pointer-events-none opacity-20 lg:opacity-100">
              <div className="w-52 h-64 bg-white/10 border-4 border-white/20 rounded-t-3xl p-2.5 transform translate-y-8 translate-x-4 rotate-12 flex flex-col justify-between">
                <div className="w-20 h-3 bg-white/25 rounded-full mx-auto" />
                <div className="flex-grow bg-brand-navy rounded-xl mt-3 flex items-center justify-center font-bold text-xs text-white">Customer App</div>
              </div>
              <div className="w-52 h-72 bg-white/15 border-4 border-white/30 rounded-t-3xl p-2.5 transform translate-y-12 -translate-x-4 -rotate-6 flex flex-col justify-between">
                <div className="w-20 h-3 bg-white/25 rounded-full mx-auto" />
                <div className="flex-grow bg-brand-navy rounded-xl mt-3 flex items-center justify-center font-bold text-xs text-white">Seller App</div>
              </div>
            </div>

          </div>
        </div>
      </section>

      {/* 11. NEWSLETTER SUBSCRIPTION (FOOTER INCLUDED, BUT ADD PROMO BLOCK HERE) */}
      <section className="py-12 bg-gray-50/50 dark:bg-brand-navy/10 border-t border-b border-gray-150/40 dark:border-brand-navy-light/10">
        <div className="max-w-4xl mx-auto px-4 text-center space-y-4">
          <span className="text-[10px] font-bold text-brand-orange uppercase tracking-wider block">Newsletter</span>
          <h3 className="text-xl sm:text-2xl font-black text-brand-navy dark:text-white">Join the SHOPTANTRA Circle</h3>
          <p className="text-xs text-gray-500 max-w-md mx-auto">
            Use the newsletter form below to sign up for marketplace updates.
          </p>
        </div>
      </section>

      {/* 12. BLOG SECTION */}
      <section className="py-14 bg-white dark:bg-brand-navy-dark">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center max-w-xl mx-auto mb-10">
            <h2 className="text-2xl sm:text-3xl font-extrabold text-brand-navy dark:text-white mb-2">
              From the Tantra Blog
            </h2>
            <p className="text-gray-500 dark:text-gray-400 text-xs">Tips, trends, and success stories from the Indian market</p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            {[
              { title: "Indian Marketplace Revolution: Why Local Sellers Win", desc: "How direct-to-consumer models are helping small scale artisans compete globally with minimum fees.", date: "June 14, 2026", author: "Devang Vyas" },
              { title: "Choosing Gir Ghee: Churned Vedic Methods", desc: "Understanding the science and digestive health benefits behind hand churned Bilona A2 Desi Cow ghee.", date: "June 10, 2026", author: "Swati Iyer" },
              { title: "GaN Charging: The Future of Mobile Power Packs", desc: "Why Gallium Nitride (GaN) is replacing silicon in premium 65W laptop adapters and chargers.", date: "May 28, 2026", author: "Kabir Lal" }
            ].map((post, idx) => (
              <article key={idx} className="group bg-white dark:bg-brand-navy rounded-2xl border border-gray-100 dark:border-brand-navy-light/10 overflow-hidden shadow-xs hover:shadow-md transition-all flex flex-col justify-between h-full">
                <div className="p-5 space-y-3">
                  <div className="flex justify-between items-center text-[10px] text-gray-450 font-bold">
                    <span>{post.date}</span>
                    <span>By {post.author}</span>
                  </div>
                  <h4 className="font-extrabold text-sm text-gray-800 dark:text-gray-100 group-hover:text-brand-orange transition-colors leading-snug">
                    {post.title}
                  </h4>
                  <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">{post.desc}</p>
                </div>
                <div className="px-5 pb-5 pt-2 border-t border-gray-50 dark:border-brand-navy-light/5 text-right">
                  <Link to="/blog" className="text-[10px] font-bold text-brand-orange flex items-center gap-1 justify-end group-hover:underline">
                    Visit blog
                    <ArrowRight size={10} />
                  </Link>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* 13. FAQ SECTION ACCORDION */}
      <section className="py-14 bg-gray-50/50 dark:bg-brand-navy/10">
        <div className="max-w-3xl mx-auto px-4">
          <div className="text-center mb-10">
            <h2 className="text-2xl sm:text-3xl font-extrabold text-brand-navy dark:text-white mb-2">
              Frequently Asked Questions
            </h2>
            <p className="text-gray-500 dark:text-gray-400 text-xs">Quick answers to common questions about buying and selling on our portal</p>
          </div>

          <div className="space-y-3">
            {[
              { q: "How are products verified on SHOPTANTRA?", a: "Every merchant/seller registers their business using government-verified details, including GSTIN and PAN cards. Our admin team conducts checks before store approvals to prevent fake listings." },
              { q: "What are the standard shipping carriers and charges?", a: "ShopTantra ships through Shipping Xpress, its single logistics partner. Shipping is flat ₹99 for orders under ₹999, and completely FREE for orders above ₹999." },
              { q: "Is cash on delivery (COD) supported?", a: "Yes. ShopTantra accepts Cash on Delivery and secure online payments through Razorpay (cards, UPI, net banking and wallets). Cashfree and PhonePe are no longer offered." },
              { q: "How can I register as a seller and what are the fees?", a: "Simply click the 'Become a Seller' button, complete the registration form with your GSTIN and bank details. We offer a transparent commission system starting at 5% dependent on categories." }
            ].map((faq, idx) => (
              <div key={idx} className="bg-white dark:bg-brand-navy rounded-xl border border-gray-100 dark:border-brand-navy-light/10 shadow-xs overflow-hidden">
                <button
                  type="button"
                  onClick={() => toggleFaq(idx)}
                  className="w-full text-left px-5 py-4 font-bold text-gray-800 dark:text-gray-200 text-xs sm:text-sm flex justify-between items-center transition-colors hover:bg-gray-50 dark:hover:bg-brand-navy-light/10"
                >
                  {faq.q}
                  <ChevronDown size={16} className={`transform transition-transform text-gray-400 ${faqActive === idx ? 'rotate-180 text-brand-orange' : ''}`} />
                </button>
                {faqActive === idx && (
                  <div className="px-5 pb-4 text-xs text-gray-500 dark:text-gray-400 leading-relaxed border-t border-gray-50 dark:border-brand-navy-light/5 pt-3.5">
                    {faq.a}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 14. CONTACT SECTION */}
      <section className="py-14 bg-white dark:bg-brand-navy-dark">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="bg-gray-55/40 dark:bg-brand-navy rounded-3xl border border-gray-100 dark:border-brand-navy-light/10 p-6 sm:p-10 shadow-sm">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-10">
              
              {/* Form Column */}
              <div className="space-y-6">
                <div>
                  <h3 className="text-xl sm:text-2xl font-extrabold text-brand-navy dark:text-white border-l-4 border-brand-orange pl-3">
                    Contact Our Support Team
                  </h3>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Have an issue with shipping or payment? Write to us.</p>
                </div>

                {contactError && <p role="alert">Your message could not be sent. Please try again.</p>}
                {contactSent && (
                  <div className="bg-green-50 dark:bg-green-950/20 text-green-600 dark:text-green-400 text-xs font-semibold p-4 rounded-xl flex items-center gap-2">
                    <Check size={18} />
                    Message submitted successfully! We will get back to you shortly.
                  </div>
                )}

                <form onSubmit={handleContactSubmit} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-bold text-gray-405 uppercase tracking-wide">Your Name</label>
                      <input
                        type="text"
                        required
                        value={contactName}
                        onChange={(e) => setContactName(e.target.value)}
                        placeholder="e.g. Nilesh Kumar"
                        className="w-full bg-gray-50 dark:bg-brand-navy-dark border border-gray-200 dark:border-brand-navy-light/20 text-gray-800 dark:text-gray-200 rounded-lg px-3.5 py-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-brand-orange"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-bold text-gray-405 uppercase tracking-wide">Email Address</label>
                      <input
                        type="email"
                        required
                        value={contactEmail}
                        onChange={(e) => setContactEmail(e.target.value)}
                        placeholder="e.g. buyer@example.com"
                        className="w-full bg-gray-50 dark:bg-brand-navy-dark border border-gray-200 dark:border-brand-navy-light/20 text-gray-800 dark:text-gray-200 rounded-lg px-3.5 py-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-brand-orange"
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold text-gray-405 uppercase tracking-wide">Your Message</label>
                    <textarea
                      rows={4}
                      required
                      value={contactMsg}
                      onChange={(e) => setContactMsg(e.target.value)}
                      placeholder="Write your support ticket descriptions here..."
                      className="w-full bg-gray-50 dark:bg-brand-navy-dark border border-gray-200 dark:border-brand-navy-light/20 text-gray-800 dark:text-gray-200 rounded-lg px-3.5 py-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-brand-orange"
                    />
                  </div>
                  <button
                    disabled={sending} type="submit"
                    className="bg-brand-navy hover:bg-brand-navy-light text-white font-bold py-3 px-6 rounded-xl text-xs flex items-center justify-center gap-2 shadow"
                  >
                    Send Message
                    <Send size={14} />
                  </button>
                </form>
              </div>

              {/* Map/Contact info Column */}
              <div className="space-y-6 flex flex-col justify-between">
                <div className="space-y-4 text-xs">
                  <h4 className="font-bold text-gray-800 dark:text-gray-200">SHOPTANTRA Head Office</h4>
                  <p className="text-gray-500 dark:text-gray-400 leading-relaxed">
                    Connecting premium Indian products, direct from small-scale industries and local manufacturers. Verified under Tantra Group of Companies.
                  </p>
                  <div className="space-y-3">
                    <div className="flex items-center gap-3">
                      <MapPin className="text-brand-orange" size={16} />
                      <span className="text-gray-700 dark:text-gray-300">147, NAVA PARA BAPASITARAM MADHULI NEAR, BODIYA -382245</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <Phone className="text-brand-orange" size={16} />
                      <span className="text-gray-700 dark:text-gray-300">+91 9099989426 (Mon-Sat, 9AM-6PM)</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <Mail className="text-brand-orange" size={16} />
                      <span className="text-gray-700 dark:text-gray-300">support@shoptantra.in</span>
                    </div>
                  </div>
                </div>

                {/* Simulated Google Map */}
                <div className="bg-gray-100 dark:bg-brand-navy-dark rounded-2xl h-44 border border-gray-150 dark:border-brand-navy-light/10 relative overflow-hidden flex items-center justify-center text-center">
                  <div className="space-y-1 z-10 p-4">
                    <span className="bg-brand-navy text-white text-[8px] font-bold px-2 py-0.5 rounded uppercase">Live Location</span>
                    <h5 className="font-bold text-gray-800 dark:text-gray-200 text-xs">Bodiya, India</h5>
                    <span className="text-[9px] text-gray-400 block mt-0.5">Vedic tech campus and cargo dispatch center</span>
                  </div>
                  {/* Subtle map lines */}
                  <div className="absolute inset-0 opacity-15" style={{
                    backgroundImage: 'radial-gradient(#f76b00 1px, transparent 1px), linear-gradient(to right, #ccc 1px, transparent 1px), linear-gradient(to bottom, #ccc 1px, transparent 1px)',
                    backgroundSize: '20px 20px'
                  }} />
                </div>
              </div>

            </div>
          </div>
        </div>
      </section>

    </div>
  );
}
