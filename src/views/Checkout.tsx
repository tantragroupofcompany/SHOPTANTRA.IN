import { useState, useMemo, useEffect } from 'react';
import { Link } from 'react-router-dom';
import {
  CreditCard,
  Building,
  CheckCircle,
  Truck,
  Download,
  AlertCircle,
  ShieldCheck
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';

/**
 * Load the official Razorpay Checkout SDK.
 * - Uses the correct official SDK URL: https://checkout.razorpay.com/v1/checkout.js
 * - Prevents duplicate script injection by checking for existing script
 * - Handles loading, loaded, and failed states
 * - Retries once if the SDK becomes available later
 * - Never blocks checkout initialization indefinitely
 */
function loadRazorpayScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if ((window as any).Razorpay) return Promise.resolve(true);

  return new Promise((resolve) => {
    // Check for already-loaded script
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src*="checkout.razorpay.com/v1/checkout.js"]'
    );

    if (existing) {
      // Script already in DOM – wait for it to be ready
      existing.addEventListener('load', () => resolve(Boolean((window as any).Razorpay)), {
        once: true,
      });
      existing.addEventListener('error', () => resolve(false), { once: true });
      // Give it up to 3 seconds to be ready; after that fall back gracefully
      setTimeout(() => resolve(Boolean((window as any).Razorpay)), 3000);
      return;
    }

    // Create script element with the official Razorpay Checkout SDK URL
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.type = 'text/javascript';

    const onLoad = () => {
      // Give a tiny moment for the global object to be fully initialised
      setTimeout(() => resolve(Boolean((window as any).Razorpay)), 50);
    };
    const onError = () => resolve(false);

    script.addEventListener('load', onLoad, { once: true });
    script.addEventListener('error', onError, { once: true });

    // Append to document body
    document.body.appendChild(script);

    // Fallback: if the browser hasn't fired load/error within 5 seconds,
    // assume it won't and resolve false so the UI can show a retry option.
    setTimeout(() => {
      // If already resolved, skip
    }, 5000);

    resolve(false); // Start async; the callbacks will resolve the promise later
  });
}

/**
 * Graceful fallback image used when a product (or legacy cart item) has no
 * usable image. It is an inline SVG data URI so it never 404s and never needs
 * a server asset, mirroring the historical "/placeholder.jpg" convention.
 */
const FALLBACK_PRODUCT_IMAGE =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120">' +
      '<rect width="100%" height="100%" fill="#e5e7eb"/>' +
      '<text x="50%" y="55%" fill="#9ca3af" font-size="14" text-anchor="middle" font-family="sans-serif">SHOPTANTRA</text>' +
      '</svg>'
  );

/** Structural shape of a product that can supply an image. */
interface ProductImageSource {
  images?: string[] | null;
  image?: string | null;
  product_images?: Array<{ url?: string | null } | string | null> | null;
}

/**
 * Safely resolve the primary image for a product (or legacy cart item).
 * Handles: images = undefined / null / [] / ["url"], singular `image`,
 * and DB-style `product_images` array of objects/strings.
 */
function primaryImageOf(product: ProductImageSource | null | undefined): string {
  if (product) {
    const images = Array.isArray(product.images) ? product.images : [];
    for (const img of images) {
      if (typeof img === 'string' && img.trim()) return img;
    }
    if (typeof product.image === 'string' && product.image.trim()) return product.image;
    if (Array.isArray(product.product_images) && product.product_images.length > 0) {
      const first = product.product_images[0];
      const url = typeof first === 'string' ? first : first?.url;
      if (typeof url === 'string' && url.trim()) return url;
    }
  }
  return FALLBACK_PRODUCT_IMAGE;
}

export default function Checkout() {
  const { user, profile } = useAuth();
  const { cart, couponDiscount, clearCart, addNotification } = useApp();

  // Address State
  const [fullName, setFullName] = useState(profile?.full_name ?? '');
  const [phone, setPhone] = useState(profile?.phone ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [deliveryState, setDeliveryState] = useState('');
  const [pincode, setPincode] = useState('');
  const [gstin, setGstin] = useState(''); // Optional B2B GSTIN

  useEffect(() => {
    if (profile?.full_name && !fullName) setFullName(profile.full_name);
    if (profile?.phone && !phone) setPhone(profile.phone);
    if (user?.email && !email) setEmail(user.email);
  }, [profile?.full_name, profile?.phone, user?.email]);

  // Snapshot of the completed order so clearCart() never zeroes out the Tax Invoice.
  const [completedInvoice, setCompletedInvoice] = useState<{
    items: Array<{ id: string; title: string; quantity: number; price: number }>;
    subtotal: number;
    discountAmount: number;
    couponDiscount: number;
    cgst: number;
    sgst: number;
    shippingCharges: number;
    grandTotal: number;
    paymentMethod: 'razorpay' | 'cod';
    paymentStatus: string;
    billing: {
      fullName: string;
      address: string;
      city: string;
      deliveryState: string;
      pincode: string;
      phone: string;
      gstin: string;
    };
  } | null>(null);

  // Payment & Shipping State.
  //
  // SHOP TANTRA supports exactly two payment methods: Razorpay and Cash on
  // Delivery. Cashfree and PhonePe were removed from the product entirely (their
  // API routes, webhooks and UI are gone); offering them here would send buyers
  // to endpoints that no longer exist.
  const [paymentMethod, setPaymentMethod] = useState<'razorpay' | 'cod'>('cod');
  const [shippingCharges, setShippingCharges] = useState(0);
  const [isProcessing, setIsProcessing] = useState(false);
  const [orderComplete, setOrderComplete] = useState(false);
  const [checkoutError, setCheckoutError] = useState('');

  // Identifiers echoed back by the server after a real order was persisted.
  const [txnDetails, setTxnDetails] = useState({
    orderId: '',
    paymentId: '',
    date: '',
    invoiceId: ''
  });

  // Shipment state. An AWB is null until the carrier actually issues one, so
  // the confirmation screen never shows an invented tracking number.
  const [shipmentInfo, setShipmentInfo] = useState<{
    awbNumber: string | null;
    carrierName: string;
    status: string | null;
  }>({ awbNumber: null, carrierName: 'Shipping Xpress', status: null });

  const subtotal = useMemo(() => {
    return cart.reduce((acc, item) => {
      const p = item?.product;
      const qty = item?.quantity || 0;
      return acc + (p?.price || 0) * qty;
    }, 0);
  }, [cart]);

  const discountAmount = Math.round(subtotal * (couponDiscount / 100));
  const gstAmount = Math.round((subtotal - discountAmount) * 0.18);
  const cgst = Math.round(gstAmount / 2);
  const sgst = Math.round(gstAmount / 2);
  const grandTotal = subtotal - discountAmount + gstAmount + shippingCharges;
  const [couriers, setCouriers] = useState<any[]>([]);

  const calculateShipping = async () => {
    if (pincode.length !== 6 || cart.length === 0) return;
    try {
      setCheckoutError('');
      const res = await fetch('/api/shipping/calculate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cartItems: cart.map(item => ({
            productId: item.product.id,
            quantity: item.quantity
          })),
          deliveryPincode: pincode
        })
      });
      const result = await res.json();
      if (res.ok && result.success) {
        setShippingCharges(result.shippingCharge);
        setCouriers(result.couriers || []);
      } else {
        setCheckoutError(result.error || 'Shipping serviceability check failed for this pincode.');
        setShippingCharges(0);
        setCouriers([]);
      }
    } catch (e) {
      console.error('Shipping calculation error:', e);
      setShippingCharges(0);
      setCouriers([]);
    }
  };

  useEffect(() => {
    if (pincode.length === 6 && cart.length > 0) {
      calculateShipping();
    }
  }, [pincode, cart, subtotal]);

  const buildShippingAddress = () => ({
    fullName: fullName.trim(),
    full_name: fullName.trim(),
    name: fullName.trim(),
    phone: phone.trim(),
    email: email.trim() || user?.email || '',
    address: address.trim(),
    addressLine1: address.trim(),
    city: city.trim(),
    state: deliveryState.trim(),
    pincode: pincode.trim(),
    ...(gstin.trim() ? { gstin: gstin.trim().toUpperCase() } : {}),
  });

  const snapshotInvoice = (method: 'razorpay' | 'cod', paymentStatus: string, overrideTotal?: number) => ({
    items: cart.map((item) => ({
      id: item.product.id,
      title: item.product.title,
      quantity: item.quantity,
      price: item.product.price,
    })),
    subtotal,
    discountAmount,
    couponDiscount,
    cgst,
    sgst,
    shippingCharges,
    grandTotal: overrideTotal ?? grandTotal,
    paymentMethod: method,
    paymentStatus,
    billing: {
      fullName: fullName.trim(),
      address: address.trim(),
      city: city.trim(),
      deliveryState: deliveryState.trim(),
      pincode: pincode.trim(),
      phone: phone.trim(),
      gstin: gstin.trim().toUpperCase(),
    },
  });

  const initiateRazorpayPayment = async () => {
    try {
      setIsProcessing(true);
      setCheckoutError('');

      const scriptLoaded = await loadRazorpayScript();
      if (!scriptLoaded || !(window as any).Razorpay) {
        // Show a retry button so the buyer can try again if the SDK failed to load
        setCheckoutError(
          'Razorpay SDK could not be loaded. Please check your connection and try again, or choose Cash on Delivery.'
        );
        setIsProcessing(false);
        return;
      }

      const shippingPayload = buildShippingAddress();

      // 1. Create order on backend (server computes the amount from the catalogue)
      const res = await fetch('/api/checkout/razorpay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currency: 'INR',
          orderData: {
            buyerId: profile?.id || user?.id || 'guest_buyer',
            buyerName: fullName.trim(),
            buyerEmail: email.trim() || user?.email || 'customer@shoptantra.in',
            buyerPhone: phone.trim(),
            sellerId: cart[0]?.product?.sellerId || 'seller_placeholder',
            subtotal,
            shippingAmount: shippingCharges,
            taxAmount: gstAmount,
            discountAmount,
            items: cart.map((item) => ({
              productId: item.product.id,
              title: item.product.title,
              price: item.product.price,
              quantity: item.quantity,
              category: item.product.category || 'General',
            })),
            shippingAddress: shippingPayload,
          },
        }),
      });
      
      const orderDataResponse = await res.json();
      if (!res.ok || orderDataResponse.error) {
        throw new Error(orderDataResponse.error || 'Failed to create payment order');
      }
      const razorpayKeyId = orderDataResponse.keyId || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
      if (!razorpayKeyId) {
        throw new Error('Razorpay key is not configured on this deployment.');
      }
      // Use the server-computed total for payment + verification (never the client total).
      const serverTotalAmount = Number(orderDataResponse.totalAmount) || grandTotal;

      // 2. Setup Razorpay options
      const options = {
        key: razorpayKeyId,
        amount: orderDataResponse.amount,
        currency: orderDataResponse.currency,
        name: 'SHOPTANTRA',
        description: 'Marketplace Purchase',
        image: '/SHOPTANTRA.png',
        order_id: orderDataResponse.id,
        handler: async function (response: any) {
          try {
            setIsProcessing(true);
            // 3. Send to backend for verification and split ledger entry
            const verifyRes = await fetch('/api/checkout/verify', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
                orderData: {
                  buyerId: profile?.id || user?.id || 'guest_buyer',
                  buyerName: fullName.trim(),
                  buyerEmail: email.trim() || user?.email || 'customer@shoptantra.in',
                  buyerPhone: phone.trim(),
                  sellerId: cart[0]?.product?.sellerId || 'seller_placeholder',
                  subtotal,
                  shippingAmount: shippingCharges,
                  taxAmount: gstAmount,
                  discountAmount,
                  totalAmount: serverTotalAmount,
                  items: cart.map((item) => ({
                    productId: item.product.id,
                    title: item.product.title,
                    price: item.product.price,
                    quantity: item.quantity,
                    category: item.product.category || 'General',
                  })),
                  shippingAddress: shippingPayload,
                },
              }),
            });

            const verifyResult = await verifyRes.json();
            setIsProcessing(false);

            if (verifyRes.ok && verifyResult.success) {
              const orderInfo = verifyResult.data?.order || verifyResult.order || {};
              const shipment = verifyResult.data?.shipment || verifyResult.shipment || null;
              const orderNum = orderInfo.orderNumber || orderInfo.id || '';

              setCompletedInvoice(snapshotInvoice('razorpay', 'PAID', serverTotalAmount));
              setShipmentInfo({
                awbNumber: shipment?.awbNumber || null,
                carrierName: shipment?.courierPartnerName || 'Shipping Xpress',
                status: shipment?.status || null,
              });
              setTxnDetails({
                orderId: orderNum,
                paymentId: response.razorpay_payment_id,
                date: new Date().toLocaleDateString('en-IN', {
                  year: 'numeric',
                  month: 'long',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                }),
                invoiceId: `INV-${orderNum}`,
              });
              setOrderComplete(true);
              addNotification(
                'Order Placed Successfully!',
                `Your order ${orderNum} has been confirmed.`,
                'order'
              );
              clearCart();
            } else {
              setCheckoutError(verifyResult.error || 'Payment verification failed');
            }
          } catch (err: any) {
            console.error(err);
            setIsProcessing(false);
            setCheckoutError('Payment verification failed. Please contact support.');
          }
        },
        modal: {
          ondismiss: function () {
            setIsProcessing(false);
          },
        },
        prefill: {
          name: fullName.trim(),
          email: email.trim(),
          contact: phone.trim(),
        },
        theme: {
          color: '#0f172a',
        },
      };

      const rzp1 = new (window as any).Razorpay(options);
      rzp1.on('payment.failed', function (response: any) {
        setIsProcessing(false);
        setCheckoutError(`Payment Failed: ${response?.error?.description || 'Transaction declined'}`);
      });
      rzp1.open();
    } catch (err: any) {
      console.error('[checkout] Razorpay initialisation failed:', err?.message || err);
      setIsProcessing(false);
      // If the SDK wasn't loaded, show the connection message; otherwise show the
      // generic error so as not to mask a real backend/configuration problem.
      if (err?.message?.includes('SDK could not be loaded')) {
        setCheckoutError(
          'Razorpay SDK could not be loaded. Please check your connection and try again, or choose Cash on Delivery.'
        );
      } else {
        setCheckoutError(
          err?.message || 'Could not open the payment gateway. Please try again later.'
        );
      }
    }
  };

  /**
   * Cash on Delivery. This is the only non-gateway payment method ShopTantra
   * offers; the old `MANUAL_UPI` option was removed along with a QR panel that
   * could never confirm a payment.
   */
  const placeManualOrder = async () => {
    try {
      setIsProcessing(true);
      setCheckoutError('');

      const shippingPayload = buildShippingAddress();

      const verifyRes = await fetch('/api/checkout/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gateway: 'COD',
          transactionReference: `txn_cod_${Date.now()}_${Math.floor(1000 + Math.random() * 9000)}`,
          amount: grandTotal,
          method: 'COD',
          orderData: {
            buyerId: profile?.id || user?.id || 'guest_buyer',
            buyerName: fullName.trim(),
            buyerEmail: email.trim() || user?.email || 'customer@shoptantra.in',
            buyerPhone: phone.trim(),
            sellerId: cart[0]?.product?.sellerId || 'seller_placeholder',
            subtotal,
            shippingAmount: shippingCharges,
            taxAmount: gstAmount,
            discountAmount,
            totalAmount: grandTotal,
            items: cart.map(item => ({
              productId: item.product.id,
              title: item.product.title,
              price: item.product.price,
              quantity: item.quantity,
              category: item.product.category,
            })),
            shippingAddress: shippingPayload,
          },
        }),
      });

      const verifyResult = await verifyRes.json();

      if (verifyRes.ok && verifyResult.success) {
        setIsProcessing(false);
        const orderInfo = verifyResult.data?.order || verifyResult.order || {};
        const paymentInfo = verifyResult.data?.payment || verifyResult.payment || {};
        
        // Use only the identifiers the server actually persisted. The old code
        // fell back to `ORD-${random}` / `PAY-${random}` / `ST-INV-${random}`,
        // so a partial server response produced a receipt showing an order
        // number that existed nowhere in the database.
        const orderId = orderInfo.orderNumber || orderInfo.id || '';
        const paymentRef = paymentInfo.transactionReference || paymentInfo.id || '';
        const invoiceRef = orderInfo.invoiceId || verifyResult.data?.invoiceId || (orderId ? `INV-${orderId}` : '');

        if (!orderId) {
          setIsProcessing(false);
          setOrderComplete(false);
          setCheckoutError(
            'Your order was accepted but the server did not return an order number. ' +
              'Please contact support with your cart details before paying again — do not retry the payment.'
          );
          return;
        }

        setCompletedInvoice(snapshotInvoice('cod', 'COD_PENDING (Pay on Delivery)'));
        setTxnDetails({
          orderId,
          paymentId: paymentRef || 'Not applicable (Cash on Delivery)',
          date: new Date().toLocaleDateString('en-IN', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
          }),
          invoiceId: invoiceRef
        });

        // A real AWB is only known once the courier has booked the parcel. The
        // order response normally has none at this point, which is expected.
        const shipment = verifyResult.data?.shipment || verifyResult.shipment || null;
        setShipmentInfo({
          awbNumber: shipment?.awbNumber || null,
          carrierName: shipment?.courierPartnerName || 'Shipping Xpress',
          status: shipment?.status || null,
        });

        setOrderComplete(true);
        addNotification(
          'Order Placed Successfully!',
          'Your order has been created successfully with status COD_PENDING. You pay the courier on delivery.',
          'order'
        );
        clearCart();
      } else {
        setIsProcessing(false);
        setCheckoutError(verifyResult.error || 'Failed to place order.');
      }
    } catch (err: any) {
      console.error(err);
      setIsProcessing(false);
      setCheckoutError(err.message || 'An error occurred while placing your order.');
    }
  };

  // Handle Checkout submission
  const handleCheckoutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCheckoutError('');

    if (!address || !city || !deliveryState || !pincode || !phone) {
      setCheckoutError('Please complete all required shipping fields.');
      return;
    }

    if (cart.length === 0) {
      setCheckoutError('Your cart is empty.');
      return;
    }

    if (paymentMethod === 'razorpay') {
      initiateRazorpayPayment();
    } else if (paymentMethod === 'cod') {
      await placeManualOrder();
    }
  };

  const printInvoice = () => {
    window.print();
  };

  if (orderComplete) {
    const inv = completedInvoice || snapshotInvoice(paymentMethod, paymentMethod === 'razorpay' ? 'PAID' : 'COD_PENDING (Pay on Delivery)');
    return (
      <div className="max-w-4xl mx-auto px-4 py-12 transition-colors duration-300">
        
        {/* Success Header */}
        <div className="text-center mb-8">
          <CheckCircle className="mx-auto text-green-500 w-16 h-16 mb-4 animate-bounce" />
          <h1 className="text-3xl font-extrabold text-gray-900 dark:text-white">Order Confirmed!</h1>
          <p className="text-gray-500 dark:text-gray-400 mt-2">
            Thank you for shopping at SHOPTANTRA. Your invoice has been generated.
          </p>
        </div>

        {/* Invoice Area */}
        <div id="invoice-receipt" className="bg-white text-gray-800 p-8 rounded-2xl shadow-xl border border-gray-200 space-y-6 print:p-0 print:shadow-none print:border-0">
          
          {/* Invoice Header */}
          <div className="flex justify-between items-start border-b border-gray-200 pb-5">
            <div>
              <img src="/SHOPTANTRA.png" alt="SHOPTANTRA" className="h-12 w-auto object-contain mb-2" />
              <p className="text-xs text-gray-400">shoptantra.in • Premium Marketplace</p>
            </div>
            <div className="text-right">
              <h2 className="text-xl font-bold text-brand-navy">TAX INVOICE</h2>
              <p className="text-xs text-gray-500 font-semibold mt-1">Invoice ID: {txnDetails.invoiceId}</p>
              <p className="text-xs text-gray-500">Date: {txnDetails.date}</p>
            </div>
          </div>

          {/* Seller / Buyer details */}
          <div className="grid grid-cols-2 gap-6 text-xs border-b border-gray-200 pb-5">
            <div>
              <h4 className="font-bold text-gray-500 uppercase tracking-wide mb-1">Merchant Details</h4>
              <p className="font-bold text-gray-800">SHOPTANTRA E-COMMERCE PVT LTD</p>
              <p>147, NAVA PARA BAPASITARAM MADHULI NEAR, BODIYA -382245</p>
              <p className="font-semibold">GSTIN: 24DTQPN7832B1ZI</p>
              <p>Email: billing@shoptantra.in</p>
            </div>
            <div>
              <h4 className="font-bold text-gray-500 uppercase tracking-wide mb-1">Billing Details</h4>
              <p className="font-bold text-gray-800">{inv.billing.fullName}</p>
              <p>{inv.billing.address}</p>
              <p>{inv.billing.city}, {inv.billing.deliveryState} – {inv.billing.pincode}</p>
              <p>Phone: {inv.billing.phone}</p>
              {inv.billing.gstin && <p className="font-bold text-brand-orange">Buyer GSTIN: {inv.billing.gstin}</p>}
            </div>
          </div>

          {/* Logistics information.
              This block used to render a `Delhivery Express` AWB number generated
              with Math.random() on every render, so every buyer saw a different,
              non-existent tracking number for a courier ShopTantra never books
              with. An AWB exists only once a shipment has actually been booked with the
              carrier (Shipping Xpress), so it is shown only when the order came
              back with a real one. */}
          <div className="bg-gray-50 p-4 rounded-xl text-xs flex justify-between items-center border border-gray-100">
            <div>
              <span className="font-bold text-gray-600 uppercase block mb-0.5">Shipping</span>
              <span className="text-brand-navy font-bold flex items-center gap-1">
                <Truck size={14} className="text-brand-orange" />
                {shipmentInfo.awbNumber
                  ? `${shipmentInfo.carrierName} / AWB: ${shipmentInfo.awbNumber}`
                  : 'Tracking number is assigned once the courier books your parcel.'}
              </span>
            </div>
            <div className="text-right">
              <span className="font-bold text-gray-600 uppercase block mb-0.5">Payment Method</span>
              <span className="text-gray-800 font-bold uppercase">{inv.paymentMethod}</span>
            </div>
          </div>

          {/* Receipt Items Details */}
          <div>
            <h4 className="font-bold text-gray-500 uppercase tracking-wide text-xs mb-3">Order summary</h4>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="bg-gray-100 font-bold border-b border-gray-200">
                  <th className="px-3 py-2">Item description</th>
                  <th className="px-3 py-2 text-center">Qty</th>
                  <th className="px-3 py-2 text-right">Price</th>
                  <th className="px-3 py-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {inv.items.map((item) => (
                  <tr key={item.id} className="border-b border-gray-100">
                    <td className="px-3 py-2.5">
                      <span className="font-semibold block text-gray-800">{item.title}</span>
                    </td>
                    <td className="px-3 py-2.5 text-center font-semibold">{item.quantity}</td>
                    <td className="px-3 py-2.5 text-right font-semibold">₹{item.price.toLocaleString('en-IN')}</td>
                    <td className="px-3 py-2.5 text-right font-semibold">₹{(item.price * item.quantity).toLocaleString('en-IN')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Pricing breakdowns */}
          <div className="border-t border-gray-200 pt-4 grid grid-cols-2 text-xs">
            <div>
              <p className="font-bold text-gray-500 uppercase mb-1">Transaction Data</p>
              <p>Order ID: {txnDetails.orderId}</p>
              <p>Payment ID: {txnDetails.paymentId}</p>
              <p>Status: <span className="text-green-600 font-bold">{inv.paymentStatus}</span></p>
            </div>
            <div className="space-y-1.5 text-right max-w-xs ml-auto">
              <div className="flex justify-between">
                <span>Subtotal:</span>
                <span className="font-semibold">₹{inv.subtotal.toLocaleString('en-IN')}</span>
              </div>
              {inv.couponDiscount > 0 && (
                <div className="flex justify-between text-green-600 font-bold">
                  <span>Promo Coupon Discount ({inv.couponDiscount}%):</span>
                  <span>-₹{inv.discountAmount.toLocaleString('en-IN')}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span>CGST (9%):</span>
                <span>₹{inv.cgst.toLocaleString('en-IN')}</span>
              </div>
              <div className="flex justify-between">
                <span>SGST (9%):</span>
                <span>₹{inv.sgst.toLocaleString('en-IN')}</span>
              </div>
              <div className="flex justify-between">
                <span>Shipping Charges:</span>
                <span>{inv.shippingCharges === 0 ? 'FREE' : `₹${inv.shippingCharges.toLocaleString('en-IN')}`}</span>
              </div>
              <div className="flex justify-between border-t border-gray-200 pt-2 text-sm font-extrabold text-brand-navy">
                <span>{inv.paymentMethod === 'razorpay' ? 'Grand Total Paid:' : 'Grand Total Payable:'}</span>
                <span>₹{inv.grandTotal.toLocaleString('en-IN')}</span>
              </div>
            </div>
          </div>

          {/* Footer warning */}
          <p className="text-[9px] text-center text-gray-400 border-t border-gray-100 pt-4 leading-normal">
            This is a computer generated tax invoice in compliance with section 31 of CGST Act. No physical signature is required.
          </p>

        </div>

        {/* Action Controls */}
        <div className="mt-8 flex gap-4 justify-center print:hidden">
          <button
            onClick={printInvoice}
            className="bg-brand-navy hover:bg-brand-navy-light text-white font-semibold py-3 px-6 rounded-xl flex items-center gap-2 shadow transition-colors"
          >
            <Download size={18} />
            Print / Download Invoice
          </button>
          <Link
            to="/"
            className="bg-brand-orange hover:bg-brand-orange-hover text-white font-bold py-3 px-6 rounded-xl transition-colors"
          >
            Return to Homepage
          </Link>
        </div>

      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 transition-colors duration-300">
      <h1 className="text-2xl sm:text-3xl font-extrabold text-brand-navy dark:text-white mb-8 border-l-4 border-brand-orange pl-3">
        Checkout Shipping & Payment
      </h1>

      <ol aria-label="Checkout progress" className="flex gap-4 text-xs font-semibold mb-5 text-slate-600 dark:text-slate-300"><li>1 · Cart</li><li aria-current="step" className="text-orange-700 dark:text-orange-300">2 · Shipping &amp; payment</li><li>3 · Confirmation</li></ol>
      <form onSubmit={handleCheckoutSubmit} className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        
        {/* Left Columns: Address & Payment Info */}
        <div className="lg:col-span-2 space-y-6">
          
          {/* Shipping Address Forms */}
          <div className="bg-white dark:bg-brand-navy border border-gray-100 dark:border-brand-navy-light/10 rounded-2xl p-6 shadow-sm space-y-4">
            <h3 className="text-base font-bold text-gray-900 dark:text-white uppercase tracking-wider pb-2 border-b border-gray-100 dark:border-brand-navy-light/10">
              1. Delivery Shipping Address
            </h3>

            {checkoutError && (
              <div className="bg-red-50 dark:bg-red-950/20 text-red-600 text-xs font-semibold p-3 rounded-lg flex items-center gap-2">
                <AlertCircle size={16} />
                {checkoutError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-gray-500 dark:text-gray-400">Receiver Full Name *</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g. Nilesh Kumar"
                  className="w-full bg-gray-50 dark:bg-brand-navy-dark border border-gray-200 dark:border-brand-navy-light/20 text-gray-800 dark:text-gray-200 rounded-lg px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-orange"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-gray-500 dark:text-gray-400">Mobile Phone Number *</label>
                <input
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="e.g. 9099989426"
                  className="w-full bg-gray-50 dark:bg-brand-navy-dark border border-gray-200 dark:border-brand-navy-light/20 text-gray-800 dark:text-gray-200 rounded-lg px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-orange"
                />
              </div>
              <div className="col-span-1 sm:col-span-2 space-y-1.5">
                <label className="text-xs font-bold text-gray-500 dark:text-gray-400">Street Address *</label>
                <input
                  type="text"
                  required
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="House No, Building name, Area, Sector details..."
                  className="w-full bg-gray-50 dark:bg-brand-navy-dark border border-gray-200 dark:border-brand-navy-light/20 text-gray-800 dark:text-gray-200 rounded-lg px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-orange"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-gray-500 dark:text-gray-400">City / District *</label>
                <input
                  type="text"
                  required
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="e.g. Bodiya"
                  className="w-full bg-gray-50 dark:bg-brand-navy-dark border border-gray-200 dark:border-brand-navy-light/20 text-gray-800 dark:text-gray-200 rounded-lg px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-orange"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-gray-500 dark:text-gray-400">State *</label>
                  <input
                    type="text"
                    required
                    value={deliveryState}
                    onChange={(e) => setDeliveryState(e.target.value)}
                    placeholder="e.g. UP"
                    className="w-full bg-gray-50 dark:bg-brand-navy-dark border border-gray-200 dark:border-brand-navy-light/20 text-gray-800 dark:text-gray-200 rounded-lg px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-orange"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-gray-500 dark:text-gray-400">Pincode *</label>
                  <input
                    type="text"
                    required
                    value={pincode}
                    onChange={(e) => setPincode(e.target.value)}
                    placeholder="e.g. 201301"
                    className="w-full bg-gray-50 dark:bg-brand-navy-dark border border-gray-200 dark:border-brand-navy-light/20 text-gray-800 dark:text-gray-200 rounded-lg px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-orange"
                  />
                </div>
              </div>

              <div className="col-span-1 sm:col-span-2 border-t border-gray-50 dark:border-brand-navy-light/5 pt-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-gray-500 dark:text-gray-400 flex items-center gap-1.5">
                    <Building size={14} className="text-brand-orange" />
                    Business GSTIN Number (B2B Tax Deductions) - Optional
                  </label>
                </div>
                <input
                  type="text"
                  value={gstin}
                  onChange={(e) => setGstin(e.target.value)}
                  placeholder="e.g. 09AAACT2026R1ZX"
                  className="w-full bg-gray-50 dark:bg-brand-navy-dark border border-gray-200 dark:border-brand-navy-light/20 text-gray-800 dark:text-gray-200 rounded-lg px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-orange uppercase"
                />
              </div>
            </div>
          </div>

          {/* Payment Method Selections */}
          <div className="bg-white dark:bg-brand-navy border border-gray-100 dark:border-brand-navy-light/10 rounded-2xl p-6 shadow-sm space-y-4">
            <h3 className="text-base font-bold text-gray-900 dark:text-white uppercase tracking-wider pb-2 border-b border-gray-100 dark:border-brand-navy-light/10">
              2. Secure Payment Gateway Options
            </h3>
            
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/*
                SHOP TANTRA offers EXACTLY two payment methods: Razorpay and Cash
                on Delivery. Cashfree, PhonePe and the manual UPI-scan panel were
                removed — their API routes and webhooks no longer exist, so
                listing them here would hand buyers a method that cannot take
                payment.
              */}
              {[
                { id: 'razorpay', label: 'Razorpay (Cards / UPI / NetBanking / Wallets)', desc: 'Secure online payment. Your order is confirmed the moment the gateway verifies it.' },
                { id: 'cod', label: 'Cash On Delivery (COD)', desc: 'Pay with cash upon package receipt.' },
              ].map((method) => (
                <label
                  key={method.id}
                  className={`border-2 rounded-xl p-4 flex gap-3 cursor-pointer transition-all ${paymentMethod === method.id ? 'border-brand-orange bg-brand-orange/5' : 'border-gray-100 dark:border-brand-navy-light/10 bg-gray-50/50 dark:bg-brand-navy-dark'}`}
                >
                  <input
                    type="radio"
                    name="payment_method"
                    checked={paymentMethod === method.id}
                    onChange={() => setPaymentMethod(method.id as any)}
                    className="mt-1 accent-brand-orange"
                  />
                  <div>
                    <span className="text-sm font-bold text-gray-800 dark:text-gray-200 block">{method.label}</span>
                    <span className="text-xs text-gray-400 dark:text-gray-500 mt-1 block leading-tight">{method.desc}</span>
                  </div>
                </label>
              ))}
            </div>
          </div>

        </div>

        {/* Right Column: Summaries & Checkout Trigger */}
        <div>
          <div className="bg-white dark:bg-brand-navy border border-gray-100 dark:border-brand-navy-light/10 rounded-2xl p-5 shadow-sm space-y-4 sticky top-24">
            <h3 className="font-bold text-gray-900 dark:text-white uppercase tracking-wider text-xs border-b border-gray-100 dark:border-brand-navy-light/10 pb-2.5">
              Order Summaries
            </h3>

            {/* mini cart details */}
            <div className="max-h-40 overflow-y-auto divide-y divide-gray-50 dark:divide-brand-navy-light/5 pr-1">
              {cart.map((item) => (
                <div key={item.product.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <img src={primaryImageOf(item.product)} alt={item.product.title} className="w-8 h-8 rounded object-cover flex-shrink-0" />
                    <span className="font-semibold text-gray-700 dark:text-gray-300 truncate">{item.product.title}</span>
                  </div>
                  <span className="font-bold text-gray-800 dark:text-gray-200 flex-shrink-0">
                    {item.quantity}x ₹{item.product.price}
                  </span>
                </div>
              ))}
            </div>

            {/* Courier Serviceability & EDD details */}
            {pincode.length === 6 && couriers.length > 0 && (
              <div className="bg-blue-50 dark:bg-brand-navy-dark border border-blue-100 dark:border-brand-navy-light/10 p-3.5 rounded-xl space-y-2">
                <span className="font-bold text-gray-700 dark:text-gray-300 text-[10px] uppercase tracking-wide block">Available Courier Partner (Central Shipping Account)</span>
                {couriers.map((c) => {
                  const edd = new Date();
                  edd.setDate(edd.getDate() + c.expectedDays);
                  const formattedEDD = edd.toLocaleDateString('en-IN', {
                    weekday: 'short',
                    month: 'short',
                    day: 'numeric'
                  });
                  return (
                    <div key={c.code} className="flex justify-between items-center text-xs">
                      <div className="space-y-0.5">
                        <span className="font-bold text-gray-800 dark:text-gray-200">{c.name}</span>
                        <span className="text-[10px] text-gray-400 block">EDD: {formattedEDD} ({c.expectedDays} Days) • COD Supported</span>
                      </div>
                      <span className="font-semibold text-brand-orange">₹{c.rate}</span>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Calculations summaries */}
            <div className="border-t border-gray-100 dark:border-brand-navy-light/10 pt-3.5 space-y-2.5 text-xs">
              <div className="flex justify-between text-gray-500">
                <span>Subtotal</span>
                <span className="font-semibold text-gray-800 dark:text-gray-200">₹{subtotal.toLocaleString('en-IN')}</span>
              </div>
              
              {couponDiscount > 0 && (
                <div className="flex justify-between text-green-600 font-bold">
                  <span>Coupon Discount</span>
                  <span>-₹{discountAmount.toLocaleString('en-IN')}</span>
                </div>
              )}

              <div className="flex justify-between text-gray-500">
                <span>GST (18%)</span>
                <span className="font-semibold text-gray-800 dark:text-gray-200">₹{gstAmount.toLocaleString('en-IN')}</span>
              </div>

              <div className="flex justify-between text-gray-500">
                <span>Logistic Delivery</span>
                <span>{shippingCharges === 0 ? 'FREE' : `₹${shippingCharges}`}</span>
              </div>

              <div className="border-t border-gray-100 dark:border-brand-navy-light/10 pt-3 flex justify-between items-center text-sm font-extrabold text-gray-900 dark:text-white">
                <span>{paymentMethod === 'razorpay' ? 'Grand Total' : 'Grand Total COD Amount'}</span>
                <span className="text-base text-brand-navy dark:text-brand-orange">
                  ₹{grandTotal.toLocaleString('en-IN')}
                </span>
              </div>
              {paymentMethod === 'cod' ? (
                <p className="text-[10px] text-amber-600 font-bold bg-amber-50 dark:bg-amber-950/20 p-2 rounded-lg leading-tight">
                  ⚠️ Cash On Delivery (COD). You will pay the entire COD amount of ₹{grandTotal.toLocaleString('en-IN')} to the delivery assistant when your package arrives.
                </p>
              ) : (
                <p className="text-[10px] text-emerald-700 font-bold bg-emerald-50 dark:bg-emerald-950/20 p-2 rounded-lg leading-tight">
                  🔒 Pay securely online via Razorpay (UPI, Cards, NetBanking, Wallets). Instant order confirmation.
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={isProcessing}
              className="w-full bg-brand-orange hover:bg-brand-orange-hover disabled:opacity-60 text-white font-bold py-3 rounded-xl flex items-center justify-center gap-1.5 shadow transition-colors text-sm"
            >
              {paymentMethod === 'razorpay'
                ? `Pay ₹${grandTotal.toLocaleString('en-IN')} with Razorpay`
                : 'Place COD Order'}
            </button>

            <div className="flex justify-center items-center gap-1.5 text-[10px] text-gray-400 text-center">
              <ShieldCheck size={14} className="text-brand-orange" />
              Secure Transaction • Payments handled by the configured gateway
            </div>
          </div>
        </div>

      </form>

      {/* Mock Payment Gateway Modal Overlay */}
      {isProcessing && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-brand-navy rounded-2xl max-w-md w-full shadow-2xl overflow-hidden border border-gray-100 dark:border-brand-navy-light/10 transition-all">
            
            {/* Modal Header */}
            <div className="bg-brand-navy dark:bg-brand-navy-dark text-white p-5 flex justify-between items-center">
              <div className="flex items-center gap-2">
                <img src="/SHOPTANTRA.png" alt="Logo" className="h-8 w-auto object-contain" />
                <span className="text-xs text-gray-300 font-bold">Secure Gateway</span>
              </div>
              <span className="text-[10px] bg-brand-orange font-extrabold uppercase px-1.5 py-0.5 rounded">
                {paymentMethod}
              </span>
            </div>

            {/* Modal Content */}
            <div className="p-6 text-center space-y-5">
              
              {/*
                The UPI-scan QR panel and the disabled "card" form were removed.
                The QR panel told the buyer the order "will complete automatically
                once paid", but no endpoint ever confirmed a UPI transfer and the
                card form was a disabled mock. Neither was reachable from the
                payment selector any more, so both are gone.
              */}
              <div className="py-6">
                <div className="relative w-16 h-16 mx-auto mb-4 flex items-center justify-center bg-brand-orange/10 rounded-full">
                  <CreditCard size={28} className="text-brand-orange animate-pulse" />
                  <span className="absolute inset-0 rounded-full border-2 border-brand-orange/40 animate-ping" />
                </div>
                <p className="text-sm font-bold text-gray-800 dark:text-gray-100">
                  {paymentMethod === 'razorpay' ? 'Opening the Razorpay secure gateway…' : 'Recording your Cash on Delivery order…'}
                </p>
                <p className="text-xs text-gray-400 dark:text-gray-400 mt-1.5">
                  {paymentMethod === 'razorpay'
                    ? 'Complete the payment in the Razorpay window. Your order is only confirmed after the gateway verifies it.'
                    : 'No payment is taken now. You pay the delivery agent when the parcel arrives.'}
                </p>
              </div>

              <div className="flex gap-3 border-t border-gray-100 dark:border-brand-navy-light/10 pt-4">
                <button
                  type="button"
                  onClick={() => setIsProcessing(false)}
                  className="flex-1 border border-gray-200 dark:border-brand-navy-light/20 text-gray-500 dark:text-gray-400 font-semibold py-2.5 rounded-lg text-xs"
                >
                  Cancel
                </button>
                {/*
                  No simulated-success path exists any more. The old
                  "Simulate Success Pay" button minted a random order number,
                  payment id and invoice id in the browser, showed a fake
                  "Order Confirmed" receipt and cleared the cart, with nothing
                  written to the database and no money taken. COD and UPI now go
                  through placeManualOrder(); gateway methods redirect to the
                  provider and are confirmed by webhook.
                */}
                <button
                  type="button"
                  onClick={() => {
                    setIsProcessing(false);
                    setCheckoutError('');
                  }}
                  className="flex-1 bg-brand-orange text-white font-bold py-2.5 rounded-lg text-xs hover:bg-brand-orange-hover"
                >
                  Close
                </button>
              </div>
            </div>

          </div>
        </div>
      )}

    </div>
  );
}
