import { ProductVideo } from '../components/ProductVideo';
import { ProductPhoto } from '../components/ProductPhoto';
import { cataloguePhotos } from '../lib/productImages';
import { useState, useEffect } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { Heart, Star, ShoppingCart, Share2, Shield, Truck, RotateCcw, AlertTriangle, Check, ArrowRight } from 'lucide-react';
import { Product } from '../data/products';
import { useApp } from '../context/AppContext';
import { supabase } from '../lib/supabase';

const ratingStars = (rating: number) => (
  <div className="flex items-center gap-0.5 text-brand-gold">
    {[...Array(5)].map((_, i) => (
      <Star
        key={i}
        size={14}
        className={i < Math.floor(rating) ? 'fill-brand-gold text-brand-gold' : 'text-gray-300 dark:text-gray-600'}
      />
    ))}
  </div>
);

export default function ProductDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { addToCart, toggleWishlist, isInWishlist, addNotification } = useApp();

  const [product, setProduct] = useState<Product | null>(null);
  const [loadingProduct, setLoadingProduct] = useState(true);
  const [sellerLogo, setSellerLogo] = useState<string | null>(null);
  const [reviews, setReviews] = useState<Array<{id: string; userName: string; rating: number; comment: string; date: string; status: string}>>([]);
  const [reviewsLoading, setReviewsLoading] = useState(false);
  const [showReviewForm, setShowReviewForm] = useState(false);
  const [reviewRating, setReviewRating] = useState(0);
  const [reviewComment, setReviewComment] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewSuccess, setReviewSuccess] = useState<string | null>(null);

  const [activeImage, setActiveImage] = useState('');
  const [selectedColor, setSelectedColor] = useState('');
  const [selectedSize, setSelectedSize] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [copied, setCopied] = useState(false);
  const [zoomStyle, setZoomStyle] = useState<React.CSSProperties>({ display: 'none' });

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const { left, top, width, height } = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - left) / width) * 100;
    const y = ((e.clientY - top) / height) * 100;
    setZoomStyle({
      display: 'block',
      backgroundImage: `url(${activeImage})`,
      backgroundPosition: `${x}% ${y}%`,
      backgroundSize: '200%'
    });
  };

  const handleMouseLeave = () => {
    setZoomStyle({ display: 'none' });
  };

  const handleAddToCart = () => {
    if (!product) return;
    if (product.stockCount <= 0) {
      addNotification('Out of Stock', 'This product is currently out of stock.', 'system');
      return;
    }
    addToCart(product, quantity, selectedColor, selectedSize);
    addNotification('Added to Cart', `${product.title} has been added to your cart.`, 'system');
  };

  const handleBuyNow = () => {
    if (!product) return;
    if (product.stockCount <= 0) {
      addNotification('Out of Stock', 'This product is currently out of stock.', 'system');
      return;
    }
    addToCart(product, quantity, selectedColor, selectedSize);
    navigate('/cart');
  };

  const handleShare = () => {
    navigator.clipboard.writeText(window.location.href);
    setCopied(true);
    addNotification('Link Copied', 'Product link copied to clipboard.', 'system');
    setTimeout(() => setCopied(false), 2000);
  };

  useEffect(() => {
    let current = true;
    const getProduct = async () => {
      setLoadingProduct(true);
      // Try database query
      try {
        // Enforce the storefront visibility rule on the direct product page.
        //
        // This lookup used to fetch by id alone, so `/product/<id>` served a
        // seller DRAFT, a PENDING product, and anything an executive had
        // REJECTED or BLOCKED - the listing pages hid those rows but the detail
        // page happily rendered them. The filter below matches the listing
        // pages exactly: only ACTIVE is customer visible.
        const { data, error } = await supabase
          .from('products')
          .select('*')
          .eq('id', id)
          .eq('status', 'ACTIVE')
          .single();

        if (data && !error) {
          // Parse images
          const imagesArray = cataloguePhotos(data);
          if (!imagesArray.length) imagesArray.push('/product-unavailable.svg');

          // Parse variants
          let variants = { colors: [], sizes: [] };
          if (data.variants) {
            try {
              variants = typeof data.variants === 'string' ? JSON.parse(data.variants) : data.variants;
            } catch (e) {
              console.warn('Failed to parse product variants:', e);
            }
          }

          // Parse specifications
          let specifications = {};
          if (data.specifications) {
            try {
              specifications = typeof data.specifications === 'string' ? JSON.parse(data.specifications) : data.specifications;
            } catch (e) {
              console.warn('Failed to parse product specs:', e);
            }
          }

          // Fetch seller store name and logo
          let sellerName = 'Tantra Store';
          let logoUrl = null;
          try {
            const { data: sellerData } = await supabase
              .from('sellers')
              .select('store_name, store_logo_url')
              .eq('id', data.sellerId || data.seller_id)
              .single();
            if (sellerData?.store_name) {
              sellerName = sellerData.store_name;
            }
            if (sellerData?.store_logo_url) {
              logoUrl = sellerData.store_logo_url;
            }
          } catch (e) {
            console.warn('Failed to fetch seller store name/logo:', e);
          }
          if (!current) return;
          setSellerLogo(logoUrl);

          const price = Number(data.price);
          const comparePrice = Number(data.comparePrice || data.compare_price || price);
          const discount = comparePrice > price ? Math.round(((comparePrice - price) / comparePrice) * 100) : 0;

          const dbProduct: Product = {
            id: data.id,
            title: data.title,
            seller: sellerName,
            sellerId: data.sellerId || data.seller_id,
            price: price,
            originalPrice: comparePrice,
            discount: discount,
            rating: Number(data.rating || 0),
            reviewsCount: Number(data.reviewsCount || data.reviews_count || 0),
            category: data.category || 'General',
            images: imagesArray,
            videoUrl: data.video_url || undefined,
            description: data.description || '',
            stockStatus: data.stock > 5 ? 'In Stock' : data.stock > 0 ? 'Low Stock' : 'Out of Stock',
            stockCount: data.stock || 0,
            variants: variants || { colors: [], sizes: [] },
            specifications: specifications || {},
            reviews: []
          };
          setQuantity(1);
          setActiveImage(imagesArray[0]);
          setProduct(dbProduct);
          await fetchReviews(dbProduct.id);
        } else {
          if (current) setProduct(null);
        }
      } catch (err) {
        console.error('Error fetching product from DB:', err);
        if (current) setProduct(null);
      } finally {
        if (current) setLoadingProduct(false);
      }
    };

    if (id) {
      getProduct();
    } else {
      setProduct(null);
      setLoadingProduct(false);
    }
    return () => { current = false; };
  }, [id]);

  const fetchReviews = async (productId?: string) => {
    const targetId = productId || product?.id;
    if (!targetId) return;
    setReviewsLoading(true);
    try {
      const { data, error } = await supabase
        .from('reviews')
        .select('*')
        .eq('product_id', targetId)
        .eq('status', 'approved')
        .order('created_at', { ascending: false });

      if (!error && Array.isArray(data)) {
        setReviews(
          data.map((r: any) => ({
            id: r.id,
            userName:
              [r.users?.first_name, r.users?.last_name].filter(Boolean).join(' ').trim() ||
              'Customer',
            rating: Number(r.rating),
            comment: r.comment || '',
            date: r.created_at ? new Date(r.created_at).toLocaleDateString('en-IN') : '',
            status: r.status || 'approved',
          }))
        );
      }
    } catch (err) {
      console.error('Error fetching reviews:', err);
    } finally {
      setReviewsLoading(false);
    }
  };

  useEffect(() => {
    if (product) {
      setSelectedColor(product.variants?.colors?.[0] ?? '');
      setSelectedSize(product.variants?.sizes?.[0] ?? '');
    }
  }, [product]);

  type Related = Pick<Product, 'id' | 'title' | 'price' | 'originalPrice' | 'discount' | 'images'>;
  const [related, setRelated] = useState<{forId: string; rows: Related[]} | null>(null);
  useEffect(() => {
    if (!product || product.id !== id) return;
    let current = true;
    void supabase.from('products').select('*').eq('status', 'ACTIVE')
      .eq('category', product.category).neq('id', product.id).limit(4)
      .then(({data}) => {
        if (!current || !Array.isArray(data)) return;
        setRelated({forId: product.id, rows: data.map(row => {
          const price = Number(row.price);
          const originalPrice = Number(row.compare_price) || price;
          return {id: row.id, title: row.title, price, originalPrice, images: cataloguePhotos(row),
            discount: originalPrice > price ? Math.round(100 * (1 - price / originalPrice)) : 0};
        })});
      });
    return () => { current = false; };
  }, [id, product]);
  const relatedProducts = related && related.forId === id ? related.rows : [];

  if (loadingProduct || (product && product.id !== id)) {
    return (
      <div className="max-w-7xl mx-auto px-4 py-32 text-center flex flex-col items-center justify-center space-y-4">
        <div className="w-12 h-12 border-4 border-brand-orange border-t-transparent rounded-full animate-spin" />
        <p className="text-gray-500 font-semibold animate-pulse">Loading product details...</p>
      </div>
    );
  }

  if (!product) {
    return (
      <div className="max-w-7xl mx-auto px-4 py-16 text-center">
        <AlertTriangle className="mx-auto text-brand-orange w-16 h-16 mb-4" />
        <h2 className="text-2xl font-bold text-gray-800 dark:text-gray-200">Product Not Found</h2>
        <p className="text-gray-500 dark:text-gray-400 mt-2">The product you are looking for does not exist or has been removed.</p>
        <Link to="/products" className="mt-6 inline-flex items-center gap-2 bg-brand-navy text-white px-6 py-2.5 rounded-lg hover:bg-brand-navy-light transition-colors">
          Browse Products
          <ArrowRight size={16} />
        </Link>
      </div>
    );
  }

  const handleSelectRating = (rating: number) => {
    setReviewRating(rating);
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewRating || reviewRating < 1 || reviewRating > 5) {
      setReviewError('Please select a rating between 1 and 5.');
      return;
    }
    if (!reviewComment.trim()) {
      setReviewError('Please write a review comment.');
      return;
    }
    setSubmittingReview(true);
    setReviewError(null);
    setReviewSuccess(null);
    try {
      const res = await fetch('/api/buyer/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: product!.id,
          rating: reviewRating,
          comment: reviewComment.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setReviewError(data.error || 'Failed to submit review.');
        return;
      }
      setReviewSuccess('Thank you! Your review is pending moderation.');
      setReviewRating(0);
      setReviewComment('');
      setShowReviewForm(false);
      await fetchReviews();
    } catch (err: any) {
      setReviewError(err.message || 'Failed to submit review. Please try again.');
    } finally {
      setSubmittingReview(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 transition-colors duration-300">
      
      {/* Breadcrumbs */}
      <nav className="text-xs text-gray-500 dark:text-gray-400 mb-6 flex items-center gap-1.5">
        <Link to="/" className="hover:text-brand-orange">Home</Link>
        <span>/</span>
        <Link to="/products" className="hover:text-brand-orange">Products</Link>
        <span>/</span>
        <Link to={`/products?category=${product.category}`} className="hover:text-brand-orange">{product.category}</Link>
        <span>/</span>
        <span className="text-gray-800 dark:text-gray-300 truncate max-w-[200px]">{product.title}</span>
      </nav>

      {/* Main product block */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-10 bg-white dark:bg-brand-navy rounded-2xl p-6 shadow-sm border border-gray-100 dark:border-brand-navy-light/10">
        
        {/* Left Column: Image Gallery + Zoom */}
        <div className="space-y-4">
          <div
            className="relative border border-gray-100 dark:border-brand-navy-light/10 rounded-2xl overflow-hidden aspect-square bg-gray-50 dark:bg-brand-navy-dark cursor-zoom-in"
            onMouseMove={handleMouseMove}
            onMouseLeave={handleMouseLeave}
          >
            <ProductPhoto
              src={activeImage}
              alt={product.title}
              className="w-full h-full object-contain"
            />
            {/* Zoom panel overlay */}
            <div
              className="absolute inset-0 pointer-events-none border-2 border-brand-orange/20"
              style={{
                ...zoomStyle,
                backgroundRepeat: 'no-repeat',
                zIndex: 10
              }}
            />
          </div>

          {product.videoUrl && <ProductVideo key={product.videoUrl} src={product.videoUrl} poster={product.images[0]} title={product.title} />}
          {/* Thumbnails row */}
          {product.images.length > 1 && (
            <div className="flex gap-3 overflow-x-auto pb-2">
              {product.images.map((img, idx) => (
                <button
                  key={idx}
                  onClick={() => setActiveImage(img)}
                  className={`w-20 h-20 rounded-xl overflow-hidden border-2 bg-gray-50 dark:bg-brand-navy-dark ${activeImage === img ? 'border-brand-orange' : 'border-gray-100 dark:border-brand-navy-light/10'}`}
                >
                  <ProductPhoto src={img} alt={product.title} className="w-full h-full object-cover" />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right Column: Details */}
        <div className="space-y-6">
          <div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-gray-900 dark:text-white leading-tight">
              {product.title}
            </h1>
            <div className="flex items-center gap-3 mt-3">
              <span className="text-xs font-semibold bg-brand-orange/10 text-brand-orange px-2.5 py-1 rounded flex items-center gap-1.5 shadow-sm">
                {sellerLogo ? (
                  <img
                    src={sellerLogo}
                    alt="Seller Logo"
                    loading="lazy"
                    className="w-4.5 h-4.5 rounded-full object-cover border border-brand-orange/20"
                  />
                ) : (
                  <span className="w-4.5 h-4.5 rounded-full bg-brand-orange/20 flex items-center justify-center text-[9px] font-bold text-brand-orange">
                    🏪
                  </span>
                )}
                Seller: <Link to={`/store/${product.sellerId}`} className="underline font-extrabold">{product.seller}</Link>
              </span>
              <div className="flex items-center gap-1.5 border-l border-gray-200 dark:border-brand-navy-light/20 pl-3">
                {ratingStars(product.rating)}
                <span className="text-sm font-semibold text-gray-600 dark:text-gray-400">
                  {product.rating} ({product.reviewsCount} reviews)
                </span>
              </div>
            </div>
          </div>

          {/* Pricing */}
          <div className="bg-gray-50 dark:bg-brand-navy-dark/40 rounded-xl p-4 flex items-center justify-between border border-gray-100 dark:border-brand-navy-light/5">
            <div>
              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-extrabold text-brand-navy dark:text-brand-orange">
                  ₹{product.price.toLocaleString('en-IN')}
                </span>
                {product.discount > 0 && (
                  <span className="text-sm text-gray-400 line-through">
                    ₹{product.originalPrice.toLocaleString('en-IN')}
                  </span>
                )}
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">GST and shipping are calculated at checkout.</p>
            </div>
            {product.discount > 0 && (
              <span className="bg-green-100 text-green-700 text-sm font-extrabold px-3 py-1.5 rounded-lg">
                Save {product.discount}%
              </span>
            )}
          </div>

          <p className="text-gray-600 dark:text-gray-300 text-sm leading-relaxed">
            {product.description}
          </p>

          {/* Variants selectors */}
          <div className="space-y-4 pt-2">
            {product.variants?.colors && (
              <div>
                <span className="text-sm font-bold text-gray-800 dark:text-gray-200">Select Color:</span>
                <div className="flex gap-2.5 mt-2">
                  {product.variants.colors.map((color) => (
                    <button
                      key={color}
                      onClick={() => setSelectedColor(color)}
                      className={`text-xs font-semibold px-3.5 py-1.5 rounded-lg border-2 transition-all ${selectedColor === color ? 'border-brand-orange bg-brand-orange/5 text-brand-orange' : 'border-gray-200 dark:border-brand-navy-light/20 text-gray-700 dark:text-gray-300 bg-white dark:bg-brand-navy'}`}
                    >
                      {color}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {product.variants?.sizes && (
              <div>
                <span className="text-sm font-bold text-gray-800 dark:text-gray-200">Select Size:</span>
                <div className="flex gap-2.5 mt-2">
                  {product.variants.sizes.map((size) => (
                    <button
                      key={size}
                      onClick={() => setSelectedSize(size)}
                      className={`w-11 h-11 flex items-center justify-center rounded-lg border-2 text-sm font-extrabold transition-all ${selectedSize === size ? 'border-brand-orange bg-brand-orange/5 text-brand-orange' : 'border-gray-200 dark:border-brand-navy-light/20 text-gray-700 dark:text-gray-300 bg-white dark:bg-brand-navy'}`}
                    >
                      {size}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Stock and Quantity */}
          <div className="flex items-center gap-6 pt-2">
            <div>
              <span className="text-sm font-bold text-gray-800 dark:text-gray-200 block mb-2">Quantity:</span>
              <div className="flex items-center border border-gray-200 dark:border-brand-navy-light/20 rounded-lg overflow-hidden w-28 bg-white dark:bg-brand-navy">
                <button
                  onClick={() => setQuantity(Math.max(1, quantity - 1))}
                  className="w-9 h-9 font-bold text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-brand-navy-light flex items-center justify-center"
                >
                  -
                </button>
                <span className="flex-grow text-center font-bold text-sm text-gray-800 dark:text-gray-100">{quantity}</span>
                <button
                  onClick={() => setQuantity(Math.min(product.stockCount, quantity + 1))}
                  className="w-9 h-9 font-bold text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-brand-navy-light flex items-center justify-center"
                >
                  +
                </button>
              </div>
            </div>
            
            <div>
              <span className="text-xs text-gray-400 dark:text-gray-500 block mb-1">Availability Status</span>
              <span className={`inline-flex items-center gap-1 text-sm font-bold ${product.stockStatus === 'In Stock' ? 'text-green-600' : 'text-amber-600'}`}>
                <Check size={16} />
                {product.stockStatus} ({product.stockCount} left)
              </span>
            </div>
          </div>

          {/* Action buttons */}
          <div className="flex flex-col sm:flex-row gap-3.5 pt-4">
            <button
              onClick={handleAddToCart}
              className="flex-1 bg-brand-navy text-white hover:bg-brand-navy-light font-bold py-3 px-6 rounded-xl flex items-center justify-center gap-2.5 shadow-md transition-colors"
            >
              <ShoppingCart size={18} />
              Add to Cart
            </button>
            <button
              onClick={handleBuyNow}
              className="flex-1 bg-brand-orange text-white hover:bg-brand-orange-hover font-bold py-3 px-6 rounded-xl flex items-center justify-center gap-2 shadow-md transition-colors"
            >
              Buy Now
            </button>
            <button
              onClick={() => toggleWishlist(product)}
              className={`p-3 rounded-xl border-2 flex items-center justify-center transition-all ${isInWishlist(product.id) ? 'border-brand-orange bg-brand-orange/5 text-brand-orange' : 'border-gray-200 dark:border-brand-navy-light/20 text-gray-400 hover:bg-gray-50 dark:hover:bg-brand-navy-light/30'}`}
              title="Add to Wishlist"
            >
              <Heart size={20} className={isInWishlist(product.id) ? 'fill-brand-orange' : ''} />
            </button>
            <button
              onClick={handleShare}
              className="p-3 rounded-xl border-2 border-gray-200 dark:border-brand-navy-light/20 text-gray-400 hover:bg-gray-50 dark:hover:bg-brand-navy-light/30 flex items-center justify-center transition-all"
              title="Copy Link"
            >
              <Share2 size={20} />
            </button>
          </div>

          {/* Value Highlights */}
          <div className="grid grid-cols-3 gap-2 text-center text-xs text-gray-500 dark:text-gray-400 pt-4 border-t border-gray-100 dark:border-brand-navy-light/10">
            <div className="flex flex-col items-center gap-1">
              <Shield size={18} className="text-brand-orange" />
              <span className="font-semibold text-gray-800 dark:text-gray-300">100% Genuine</span>
            </div>
            <div className="flex flex-col items-center gap-1">
              <Truck size={18} className="text-brand-orange" />
              <span className="font-semibold text-gray-800 dark:text-gray-300">Tracked Shipping</span>
            </div>
            <div className="flex flex-col items-center gap-1">
              <RotateCcw size={18} className="text-brand-orange" />
              <span className="font-semibold text-gray-800 dark:text-gray-300">7 Days Returns</span>
            </div>
          </div>

        </div>
      </div>

      {/* Specifications & Reviews */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 mt-8">
        
        {/* Specs Table */}
        <div className="lg:col-span-2 bg-white dark:bg-brand-navy rounded-2xl p-6 border border-gray-100 dark:border-brand-navy-light/10 shadow-sm space-y-4">
          <h3 className="text-lg font-bold text-gray-900 dark:text-white border-b border-gray-100 dark:border-brand-navy-light/10 pb-2.5">
            Technical Specifications
          </h3>
          <div className="overflow-hidden border border-gray-100 dark:border-brand-navy-light/10 rounded-xl">
            <table className="w-full text-left text-sm">
              <tbody>
                {Object.entries(product.specifications).map(([key, val], idx) => (
                  <tr
                    key={idx}
                    className={`border-b border-gray-50 dark:border-brand-navy-light/5 ${idx % 2 === 0 ? 'bg-gray-50/50 dark:bg-brand-navy-dark/30' : 'bg-white dark:bg-brand-navy'}`}
                  >
                    <td className="px-4 py-3 font-bold text-gray-600 dark:text-gray-400 w-2/5">{key}</td>
                    <td className="px-4 py-3 text-gray-800 dark:text-gray-200">{val}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* User Reviews */}
        <div className="bg-white dark:bg-brand-navy rounded-2xl p-6 border border-gray-100 dark:border-brand-navy-light/10 shadow-sm space-y-4">
          <h3 className="text-lg font-bold text-gray-900 dark:text-white border-b border-gray-100 dark:border-brand-navy-light/10 pb-2.5">
            Customer Reviews
          </h3>
          <div className="space-y-4">
            {reviewsLoading ? (
              <p className="text-gray-400 text-center py-8 text-sm">Loading reviews...</p>
            ) : reviews.length === 0 ? (
              <p className="text-gray-500 text-center py-8">
                No reviews yet. Be the first to review this product!
              </p>
            ) : (
              reviews.map((rev) => (
                <div key={rev.id} className="border-b border-gray-50 dark:border-brand-navy-light/5 pb-3.5 last:border-0 last:pb-0">
                  <div className="flex justify-between items-center text-xs">
                    <span className="font-bold text-gray-800 dark:text-gray-200">{rev.userName}</span>
                    <span className="text-gray-400">{rev.date}</span>
                  </div>
                  <div className="mt-1">{ratingStars(rev.rating)}</div>
                  <p className="text-xs text-gray-600 dark:text-gray-400 mt-2 leading-relaxed italic">
                    "{rev.comment}"
                  </p>
                </div>
              ))
            )}
            {showReviewForm ? (
              <div className="border-t border-gray-100 pt-4">
                <h4 className="text-sm font-bold text-gray-900 mb-3">Write a Review</h4>
                {reviewError && (
                  <div className="p-3 bg-red-50 border border-red-200 rounded-lg mb-3">
                    <p className="text-sm text-red-700">{reviewError}</p>
                  </div>
                )}
                {reviewSuccess && (
                  <div className="p-3 bg-green-50 border border-green-200 rounded-lg mb-3">
                    <p className="text-sm text-green-700">{reviewSuccess}</p>
                  </div>
                )}
                <form onSubmit={handleSubmitReview} className="space-y-3">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Your Rating</label>
                    <div className="flex flex-row-reverse items-center">
                      {[5, 4, 3, 2, 1].map((star) => (
                        <button
                          key={star}
                          type="button"
                          onClick={() => handleSelectRating(star)}
                          className={`text-brand-gold cursor-pointer text-2xl ${reviewRating >= star ? 'fill-current' : 'text-gray-300 hover:text-brand-gold'}`}
                          aria-label={`Rate ${star} stars`}
                        >
                          ★
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Your Review</label>
                    <textarea
                      value={reviewComment}
                      onChange={(e) => setReviewComment(e.target.value)}
                      rows={3}
                      className="w-full rounded border border-gray-300 px-3 py-2 text-gray-900 focus:ring-2 focus:ring-brand-orange outline-none placeholder-gray-400"
                      placeholder="Share your experience with this product..."
                    />
                  </div>
                  <div className="flex gap-2 justify-end">
                    <button
                      type="button"
                      onClick={() => setShowReviewForm(false)}
                      className="px-4 py-2 text-sm font-medium text-gray-600 bg-gray-100 rounded hover:bg-gray-200"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={submittingReview}
                      className="px-4 py-2 text-sm font-medium text-white bg-brand-orange rounded hover:bg-brand-orange-dark disabled:opacity-50"
                    >
                      {submittingReview ? 'Submitting...' : 'Submit Review'}
                    </button>
                  </div>
                </form>
              </div>
            ) : null}
            {!showReviewForm && (
              <button
                onClick={() => setShowReviewForm(true)}
                className="text-xs text-brand-orange hover:underline"
              >
                Write a review
              </button>
            )}
          </div>
        </div>

      </div>

      {/* Related Products Grid */}
      {relatedProducts.length > 0 && (
        <div className="mt-12 space-y-6">
          <h3 className="text-xl font-extrabold text-brand-navy dark:text-white border-l-4 border-brand-orange pl-3">
            Related Products you may like
          </h3>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
            {relatedProducts.map((p) => (
              <Link
                key={p.id}
                to={`/product/${p.id}`}
                className="group bg-white dark:bg-brand-navy rounded-xl border border-gray-100 dark:border-brand-navy-light/10 overflow-hidden shadow-sm hover:shadow-md transition-all flex flex-col h-full"
              >
                <div className="aspect-square bg-gray-50 dark:bg-brand-navy-dark overflow-hidden relative">
                  <ProductPhoto src={p.images[0]} alt={p.title} className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                  {p.discount > 0 && <div className="absolute top-2 right-2 text-xs font-extrabold bg-brand-orange text-white px-2 py-0.5 rounded">
                    -{p.discount}%
                  </div>}
                </div>
                <div className="p-3.5 flex-grow flex flex-col justify-between">
                  <div>
                    <h4 className="text-sm font-semibold text-gray-800 dark:text-gray-200 line-clamp-2 leading-tight group-hover:text-brand-orange transition-colors">
                      {p.title}
                    </h4>

                  </div>
                  <div className="mt-3 flex items-baseline justify-between">
                    <span className="text-sm font-extrabold text-brand-navy dark:text-brand-orange">
                      ₹{p.price.toLocaleString('en-IN')}
                    </span>
                    <span className="text-[10px] text-gray-400 line-through">₹{p.originalPrice.toLocaleString('en-IN')}</span>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}

    </div>
  );
}
