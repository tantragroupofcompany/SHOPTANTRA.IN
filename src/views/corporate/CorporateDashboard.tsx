import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  LayoutDashboard, DollarSign, ShoppingCart, Package, Users, Truck, Ticket,
  TrendingUp, BarChart3, Settings, LogOut, Bell, XCircle, RefreshCw, Menu,
  IndianRupee, Shield, Activity, UserCheck, PackageCheck, ClipboardList,
  CreditCard, PieChart, Lock, FileText, Globe, Building2, UserCog,
  Megaphone, Tag, KeyRound, Sparkles, Monitor, Download, AlertCircle, CheckCircle2
} from 'lucide-react';

interface DashboardData {
  today: { revenue: number; orders: number; payments: number; newUsers: number; newSellers: number; newBuyers: number };
  company: { totalRevenue: number; monthlyRevenue: number; yearlyRevenue: number; totalOrders: number; completedOrders: number; pendingOrders: number; cancelledOrders: number; refundOrders: number };
  marketplace: { totalProducts: number; approvedProducts: number; pendingProducts: number; blockedProducts: number; rejectedProducts: number; outOfStockProducts: number; draftProducts: number; totalCategories: number; lowStockProducts: number; totalInventory: number };
  sellers: { total: number; approved: number; pending: number; rejected: number; suspended: number; blocked: number; newToday: number; newThisWeek: number; newThisMonth: number; pendingApprovalSellers: any[]; topSellers: any[] };
  buyers: { total: number; newToday: number; active: number; inactive: number; topBuyers: any[] };
  payments: { totalCollected: number; pendingSettlement: number; failedPayments: number; refunds: number; razorpay: number; cod: number; other: number; commissionCollected: number; totalPayments: number };
  shipping: { ready: number; packed: number; shipped: number; inTransit: number; delivered: number; returned: number; cancelled: number };
  support: { open: number; resolved: number; pending: number };
  analytics: { topProducts: any[]; topCategories: any[]; revenueByMonth: any[]; ordersByMonth: any[] };
  visitors: { today: number; weekly: number; monthly: number };
  business: { totalBranches: number; totalEmployees: number; totalAdvertisements: number; totalCoupons: number; totalReviews: number };
  security: { failedLogins: number; blockedAccounts: number; corporateSessions: number; recentLogins: number; jwtStatus: string };
  recentOrders: any[];
  recentSellers: any[];
  recentProducts: any[];
  pendingApprovals: { sellers: number; products: number; total: number };
  customers: { total: number; newToday: number; active: number; inactive: number };
}

const navItems = [
  { label: 'Dashboard', icon: LayoutDashboard, id: 'dashboard' },
  { label: 'Seller Approval', icon: UserCheck, id: 'sellers' },
  { label: 'Product Approval', icon: PackageCheck, id: 'products' },
  { label: 'Seller Documents', icon: FileText, id: 'documents' },
  { label: 'Finance', icon: CreditCard, id: 'finance' },
  { label: 'Shipping', icon: Truck, id: 'shipping' },
  { label: 'Analytics', icon: PieChart, id: 'analytics' },
  { label: 'Support', icon: Ticket, id: 'support' },
  { label: 'Security', icon: Lock, id: 'security' },
  { label: 'Business', icon: Building2, id: 'business' },
  { label: 'Settings', icon: Settings, id: 'settings' },
];

function formatCurrency(value: number): string {
  const num = Number(value || 0);
  if (num >= 10000000) return `₹${(num / 10000000).toFixed(2)} Cr`;
  if (num >= 100000) return `₹${(num / 100000).toFixed(2)} L`;
  return `₹${num.toLocaleString('en-IN')}`;
}

export default function CorporateDashboard() {
  const navigate = useNavigate();
  const [corpUser, setCorpUser] = useState<any>(null);
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [refreshing, setRefreshing] = useState(false);
  // Seller Documents tab state
  const [docs, setDocs] = useState<any[]>([]);
  const [docsLoading, setDocsLoading] = useState(false);
  const [docsFilter, setDocsFilter] = useState('');
  const [regenLoading, setRegenLoading] = useState<string | null>(null);

  useEffect(() => {
    verifyAndLoad();
    const interval = setInterval(loadDashboard, 30000);
    return () => clearInterval(interval);
  }, []);

  async function verifyAndLoad() {
    try {
      const verifyRes = await fetch('/api/corporate/verify', { credentials: 'include' });
      if (!verifyRes.ok) { navigate('/corporate-access', { replace: true }); return; }
      const verifyData = await verifyRes.json();
      if (verifyData.authenticated) { setCorpUser(verifyData.user); } else { navigate('/corporate-access', { replace: true }); return; }
      await loadDashboard();
    } catch (e) {
      navigate('/corporate-access', { replace: true });
    } finally { setLoading(false); }
  }

  async function loadDashboard() {
    try {
      setRefreshing(true);
      const res = await fetch('/api/corporate/dashboard', { credentials: 'include' });
      const json = await res.json();
      if (json.success && json.data) { setData(json.data); }
      else if (json.data) { setData(json.data); }
      else { setData(null); }
    } catch (e) { console.error('Dashboard load error:', e); setData(null); }
    finally { setRefreshing(false); }
  }

  async function loadDocs(sellerId?: string) {
    setDocsLoading(true);
    try {
      const url = sellerId
        ? `/api/corporate/seller-documents?sellerId=${encodeURIComponent(sellerId)}`
        : '/api/corporate/seller-documents';
      const res = await fetch(url, { credentials: 'include' });
      const json = await res.json();
      if (json.success && json.data) {
        setDocs(json.data.documents || []);
      } else {
        setDocs([]);
      }
    } catch (e) {
      console.error('Docs load error:', e);
      setDocs([]);
    } finally {
      setDocsLoading(false);
    }
  }

  async function handleRegenerate(sellerId: string) {
    setRegenLoading(sellerId);
    try {
      const res = await fetch('/api/corporate/seller-documents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ sellerId }),
      });
      const json = await res.json();
      if (json.success) {
        setTimeout(() => loadDocs(), 3000); // reload after 3s
      } else {
        alert(json.error || 'Regeneration failed');
      }
    } catch (e) {
      alert('Failed to trigger regeneration');
    } finally {
      setRegenLoading(null);
    }
  }

  const handleLogout = async () => {
    // The corporate cookies are HTTP-only, so `document.cookie` cannot clear
    // them — the old inline expiry silently did nothing and the executive
    // session survived "Sign Out" for its full 8 hour lifetime. Ask the server
    // to expire them, then also clear any non-HTTP-only leftovers (e.g. a
    // locally stored session) and return to the sign-in screen.
    try {
      await fetch('/api/corporate/logout', { method: 'POST', credentials: 'include' });
    } catch {
      // Network failure: still clear what we can and leave the page.
    }
    try {
      document.cookie = 'auth_token=; path=/; max-age=0';
      document.cookie = 'corporate_auth_token=; path=/; max-age=0';
      localStorage.removeItem('st_local_session');
      localStorage.removeItem('st_local_profile');
      localStorage.removeItem('st_local_user');
    } catch {
      // Storage may be unavailable (private mode); the server call is what matters.
    }
    setCorpUser(null);
    setData(null);
    navigate('/corporate-access', { replace: true });
  };

  const handleSellerAction = async (sellerId: string, action: string) => {
    try {
      const res = await fetch('/api/corporate/seller-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ sellerId, action }) });
      const json = await res.json();
      if (json.success) await loadDashboard(); else alert(json.error || 'Action failed');
    } catch (e) { alert('Failed'); }
  };

  const handleProductAction = async (productId: string, action: string) => {
    try {
      const res = await fetch('/api/corporate/product-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ productId, action }) });
      const json = await res.json();
      if (json.success) await loadDashboard(); else alert(json.error || 'Action failed');
    } catch (e) { alert('Failed'); }
  };

  const roleLabel = corpUser?.role === 'FOUNDER' ? 'Founder' : corpUser?.role === 'CEO_MD' ? 'CEO & MD' : 'Chairman';
  const isEmpty = !data || Object.keys(data).length === 0;

  if (loading) return <div className="min-h-screen bg-gray-50 flex items-center justify-center"><RefreshCw className="w-8 h-8 animate-spin text-orange-500" /></div>;

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-brand-navy-dark flex">
      {sidebarOpen && <div className="fixed inset-0 bg-black/50 z-30 lg:hidden" onClick={() => setSidebarOpen(false)} />}
      <aside className={`fixed top-0 left-0 h-full w-64 bg-[#1B3A6B] z-40 text-white transform transition-transform lg:translate-x-0 ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'} flex flex-col`}>
        <div className="p-5 border-b border-gray-100 dark:border-brand-navy-light/10">
          <div className="flex items-center gap-3">
            <img src="/SHOPTANTRA.png" alt="ShopTantra" className="h-10 w-auto object-contain" />
            <span className="font-bold text-sm">Corporate ERP</span>
          </div>
          <div className="mt-3 flex items-center gap-2 text-xs text-gray-400">
            <span className="px-2 py-0.5 bg-orange-500/20 text-orange-400 rounded font-bold">{roleLabel}</span>
            {corpUser?.email && <span className="truncate">{corpUser.email}</span>}
          </div>
        </div>
        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => (
            <button
              key={item.id}
              onClick={() => {
                if (item.id === 'sellers') { navigate('/corporate/sellers'); return; }
                if (item.id === 'products') { navigate('/corporate/products'); return; }
                if (item.id === 'documents') { setActiveTab('documents'); loadDocs(); setSidebarOpen(false); return; }
                setActiveTab(item.id);
                setSidebarOpen(false);
              }}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm transition cursor-pointer ${activeTab === item.id ? 'bg-orange-500 text-white' : 'text-gray-300 hover:bg-white/10'}`}>
              <item.icon size={18} /> {item.label}
              {item.id === 'sellers' && data?.sellers.pending ? <span className="ml-auto bg-red-500 text-white text-[10px] w-5 h-5 rounded-full flex items-center justify-center font-bold">{data.sellers.pending}</span> : null}
              {item.id === 'products' && data?.marketplace.pendingProducts ? <span className="ml-auto bg-yellow-500 text-white text-[10px] w-5 h-5 rounded-full flex items-center justify-center font-bold">{data.marketplace.pendingProducts}</span> : null}
            </button>
          ))}
        </nav>
        <div className="p-3 border-t border-gray-100 dark:border-brand-navy-light/10">
          <button onClick={handleLogout} className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm text-gray-300 hover:bg-white/10 transition"><LogOut size={18} /> Sign Out</button>
        </div>
      </aside>

      <div className="flex-1 lg:ml-64">
        <header className="sticky top-0 z-20 bg-white dark:bg-brand-navy backdrop-blur border-b border-gray-100 dark:border-brand-navy-light/10 px-4 lg:px-6 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button onClick={() => setSidebarOpen(true)} className="lg:hidden text-gray-500 dark:text-gray-400"><Menu size={20} /></button>
            <h1 className="font-bold text-lg">Corporate Control Center</h1>
          </div>
          <div className="flex items-center gap-3">
            {refreshing && <RefreshCw className="w-4 h-4 animate-spin text-gray-400" />}
            <button onClick={loadDashboard} className="p-1.5 rounded-lg bg-white dark:bg-brand-navy text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-brand-navy-light/30"><RefreshCw size={16} /></button>
            <div className="relative"><Bell size={18} className="text-gray-400" />{data?.support.open ? <span className="absolute -top-1 -right-1 w-4 h-4 bg-red-500 rounded-full text-[9px] flex items-center justify-center font-bold">{data.support.open}</span> : null}</div>
          </div>
        </header>

        <main className="p-4 lg:p-6 space-y-6">
          {isEmpty && !loading && (
            <div className="p-8 bg-white dark:bg-brand-navy rounded-xl border border-gray-100 dark:border-brand-navy-light/10 shadow-sm text-center">
              <Activity className="w-12 h-12 text-gray-500 mx-auto mb-3" />
              <p className="text-gray-400 font-bold">No business data available yet.</p>
              <p className="text-xs text-gray-500 mt-1">Metrics will appear here once orders, sellers, and products are added.</p>
            </div>
          )}

          {data && activeTab === 'dashboard' && (
            <>
              {/* KPI Cards */}
              <div className="market-sequence grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
                {[
                  { label: 'Revenue', value: formatCurrency(data.company.totalRevenue), icon: IndianRupee, color: 'text-green-400 bg-green-500/10', to: '/corporate/orders' },
                  { label: 'Orders', value: data.company.totalOrders, icon: ShoppingCart, color: 'text-blue-400 bg-blue-500/10', to: '/corporate/orders' },
                  { label: 'Products', value: data.marketplace.totalProducts, icon: Package, color: 'text-cyan-400 bg-cyan-500/10', to: '/corporate/products' },
                  { label: 'Sellers', value: data.sellers.total, icon: Users, color: 'text-orange-400 bg-orange-500/10', to: '/corporate/sellers' },
                  { label: 'Customers', value: data.customers?.total ?? data.buyers.total, icon: UserCog, color: 'text-purple-400 bg-purple-500/10', to: '/corporate/customers' },
                  { label: 'Pending Approvals', value: data.sellers.pending + data.marketplace.pendingProducts, icon: UserCheck, color: 'text-yellow-400 bg-yellow-500/10', to: '/corporate/products?status=pending' },
                ].map((card, i) => (
                  <button
                    key={i}
                    onClick={() => navigate(card.to)}
                    className="group bg-white dark:bg-brand-navy rounded-xl shadow-sm p-3 border border-gray-100 dark:border-brand-navy-light/10 hover:border-orange-500/70 hover:bg-gray-50 dark:hover:bg-brand-navy-light/20 hover:shadow-lg hover:shadow-orange-500/10 transition-all cursor-pointer text-left relative"
                    title={`View ${card.label}`}
                  >
                    <span className="absolute top-2 right-2 text-gray-600 group-hover:text-orange-400 transition">›</span>
                    <div className={`inline-flex p-1.5 rounded-lg ${card.color} mb-1.5`}><card.icon size={14} /></div>
                    <p className="text-lg font-extrabold">{card.value}</p>
                    <p className="text-[10px] text-gray-400 mt-0.5 group-hover:text-orange-400 transition">{card.label}</p>
                  </button>
                ))}
              </div>

              {/* Revenue + Orders */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10 lg:col-span-2">
                  <h2 className="font-bold text-sm mb-3 flex items-center gap-2"><TrendingUp size={16} className="text-orange-500" /> Revenue</h2>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    {[
                      { label: 'Total', value: formatCurrency(data.company.totalRevenue) },
                      { label: 'Monthly', value: formatCurrency(data.company.monthlyRevenue) },
                      { label: 'Yearly', value: formatCurrency(data.company.yearlyRevenue) },
                      { label: 'Today', value: formatCurrency(data.today.revenue) },
                    ].map((s, i) => (
                      <div key={i} className="p-2.5 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded-lg">
                        <p className="text-base font-extrabold">{s.value}</p>
                        <p className="text-[10px] text-gray-400">{s.label}</p>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
                  <h2 className="font-bold text-sm mb-3 flex items-center gap-2"><ShoppingCart size={16} className="text-orange-500" /> Orders</h2>
                  <div className="space-y-2 text-xs">
                    {[
                      { label: 'Completed', value: data.company.completedOrders, to: '/corporate/orders?status=completed' },
                      { label: 'Pending', value: data.company.pendingOrders, to: '/corporate/orders?status=pending' },
                      { label: 'Cancelled', value: data.company.cancelledOrders, to: '/corporate/orders?status=cancelled' },
                      { label: 'Refunded', value: data.company.refundOrders, to: '/corporate/orders?status=refunded' },
                    ].map((o, i) => (
                      <button
                        key={i}
                        onClick={() => navigate(o.to)}
                        className="flex justify-between items-center group w-full text-left hover:bg-gray-100 dark:hover:bg-brand-navy-light/30 rounded px-2 py-1 transition cursor-pointer"
                        title="View orders"
                      >
                        <span className="text-gray-500 dark:text-gray-400 group-hover:text-gray-800 dark:group-hover:text-gray-200">{o.label}</span>
                        <span className="font-bold flex items-center gap-1.5"><span className="bg-gray-200 dark:bg-brand-navy-light/30 text-orange-600 dark:text-orange-400 text-[9px] px-1.5 py-0.5 rounded-full font-bold">{o.value}</span><span className="text-gray-600 group-hover:text-orange-400">›</span></span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Marketplace + Sellers + Buyers */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
                  <h2 className="font-bold text-xs mb-3 uppercase tracking-wider text-gray-400"><Package size={14} className="inline mr-1 text-orange-500" /> Products</h2>
                  <div className="space-y-2 text-xs">
                    {[
                      { label: 'Total', value: data.marketplace.totalProducts, to: '/corporate/products' },
                      { label: 'Approved', value: data.marketplace.approvedProducts, to: '/corporate/products?status=approved' },
                      { label: 'Pending', value: data.marketplace.pendingProducts, to: '/corporate/products?status=pending' },
                      { label: 'Rejected', value: data.marketplace.rejectedProducts, to: '/corporate/products?status=rejected' },
                      { label: 'Draft', value: data.marketplace.draftProducts, to: '/corporate/products?status=draft' },
                      { label: 'Out of Stock', value: data.marketplace.outOfStockProducts, to: '/corporate/products?status=outofstock' },
                    ].map((p, i) => (
                      <button
                        key={i}
                        onClick={() => navigate(p.to)}
                        className="flex justify-between items-center group w-full text-left hover:bg-gray-100 dark:hover:bg-brand-navy-light/30 rounded px-2 py-1 transition cursor-pointer"
                        title="View products"
                      >
                        <span className="text-gray-400 group-hover:text-gray-800 dark:group-hover:text-gray-200">{p.label}</span>
                        <span className="font-bold flex items-center gap-1.5"><span className="bg-gray-200 dark:bg-brand-navy-light/30 text-orange-600 dark:text-orange-400 text-[9px] px-1.5 py-0.5 rounded-full font-bold">{p.value}</span><span className="text-gray-600 group-hover:text-orange-400">›</span></span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
                  <h2 className="font-bold text-xs mb-3 uppercase tracking-wider text-gray-400"><Users size={14} className="inline mr-1 text-orange-500" /> Sellers</h2>
                  <div className="space-y-2 text-xs">
                    {[
                      { label: 'Total', value: data.sellers.total, to: '/corporate/sellers' },
                      { label: 'Approved', value: data.sellers.approved, to: '/corporate/sellers?status=approved' },
                      { label: 'Pending', value: data.sellers.pending, to: '/corporate/sellers?status=pending' },
                      { label: 'Rejected', value: data.sellers.rejected, to: '/corporate/sellers?status=rejected' },
                      { label: 'Suspended', value: data.sellers.suspended, to: '/corporate/sellers?status=suspended' },
                      { label: 'Blocked', value: data.sellers.blocked, to: '/corporate/sellers?status=blocked' },
                    ].map((s, i) => (
                      <button
                        key={i}
                        onClick={() => navigate(s.to)}
                        className="flex justify-between items-center group w-full text-left hover:bg-gray-100 dark:hover:bg-brand-navy-light/30 rounded px-2 py-1 transition cursor-pointer"
                        title="View sellers"
                      >
                        <span className="text-gray-400 group-hover:text-gray-800 dark:group-hover:text-gray-200">{s.label}</span>
                        <span className="font-bold flex items-center gap-1.5"><span className="bg-gray-200 dark:bg-brand-navy-light/30 text-orange-600 dark:text-orange-400 text-[9px] px-1.5 py-0.5 rounded-full font-bold">{s.value}</span><span className="text-gray-600 group-hover:text-orange-400">›</span></span>
                      </button>
                    ))}
                    {data.sellers.newToday > 0 && <div className="mt-2 pt-2 border-t border-gray-100 dark:border-brand-navy-light/10 text-green-400">+{data.sellers.newToday} today, +{data.sellers.newThisWeek} this week</div>}
                  </div>
                </div>

                <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
                  <h2 className="font-bold text-xs mb-3 uppercase tracking-wider text-gray-400"><UserCog size={14} className="inline mr-1 text-orange-500" /> Customers</h2>
                  <div className="space-y-2 text-xs">
                    {[
                      { label: 'Total', value: data.buyers.total, to: '/corporate/customers' },
                      { label: 'New Today', value: data.buyers.newToday, to: '/corporate/customers' },
                      { label: 'Active', value: data.buyers.active, to: '/corporate/customers?status=active' },
                      { label: 'Inactive', value: data.buyers.inactive, to: '/corporate/customers?status=inactive' },
                    ].map((b, i) => (
                      <button
                        key={i}
                        onClick={() => navigate(b.to)}
                        className="flex justify-between items-center group w-full text-left hover:bg-gray-100 dark:hover:bg-brand-navy-light/30 rounded px-2 py-1 transition cursor-pointer"
                        title="View customers"
                      >
                        <span className="text-gray-400 group-hover:text-gray-800 dark:group-hover:text-gray-200">{b.label}</span>
                        <span className="font-bold flex items-center gap-1.5"><span className="bg-gray-200 dark:bg-brand-navy-light/30 text-orange-600 dark:text-orange-400 text-[9px] px-1.5 py-0.5 rounded-full font-bold">{b.value}</span><span className="text-gray-600 group-hover:text-orange-400">›</span></span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Shipping + Payments */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
                  <h2 className="font-bold text-xs mb-3 uppercase tracking-wider text-gray-400"><Truck size={14} className="inline mr-1 text-orange-500" /> Shipping</h2>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    {[
                      { label: 'Ready', value: data.shipping.ready },
                      { label: 'Packed', value: data.shipping.packed },
                      { label: 'Shipped', value: data.shipping.shipped },
                      { label: 'In Transit', value: data.shipping.inTransit },
                      { label: 'Delivered', value: data.shipping.delivered },
                      { label: 'Returned', value: data.shipping.returned },
                    ].map((sh, i) => (
                      <div key={i} className="p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded-lg text-center">
                        <p className="font-bold text-sm">{sh.value}</p><p className="text-[10px] text-gray-400">{sh.label}</p>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
                  <h2 className="font-bold text-xs mb-3 uppercase tracking-wider text-gray-400"><CreditCard size={14} className="inline mr-1 text-orange-500" /> Payments</h2>
                  <div className="space-y-2 text-xs">
                    <div className="flex justify-between"><span className="text-gray-400">Total Collected</span><span className="font-bold">{formatCurrency(data.payments.totalCollected)}</span></div>
                    <div className="flex justify-between"><span className="text-gray-400">Commission</span><span className="font-bold">{formatCurrency(data.payments.commissionCollected)}</span></div>
                    <div className="mt-2 pt-2 border-t border-gray-100 dark:border-brand-navy-light/10 grid grid-cols-2 gap-2">
                      <div><span className="text-gray-400">Razorpay</span><p className="font-bold">{formatCurrency(data.payments.razorpay)}</p></div>
                      <div><span className="text-gray-400">COD</span><p className="font-bold">{formatCurrency(data.payments.cod)}</p></div>
                      {data.payments.other > 0 && (
                        <div><span className="text-gray-400">Legacy (retired methods)</span><p className="font-bold">{formatCurrency(data.payments.other)}</p></div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Support + Visitors */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
                  <h2 className="font-bold text-xs mb-3 uppercase tracking-wider text-gray-400"><Ticket size={14} className="inline mr-1 text-orange-500" /> Support</h2>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div className="p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded-lg text-center"><p className="font-bold text-red-400">{data.support.open}</p><p className="text-gray-400">Open</p></div>
                    <div className="p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded-lg text-center"><p className="font-bold text-green-400">{data.support.resolved}</p><p className="text-gray-400">Resolved</p></div>
                    <div className="p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded-lg text-center"><p className="font-bold text-yellow-400">{data.support.pending}</p><p className="text-gray-400">Pending</p></div>
                  </div>
                </div>

                <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
                  <h2 className="font-bold text-xs mb-3 uppercase tracking-wider text-gray-400"><Activity size={14} className="inline mr-1 text-orange-500" /> Visitors</h2>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div className="p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded-lg text-center"><p className="font-bold">{data.visitors.today}</p><p className="text-gray-400">Today</p></div>
                    <div className="p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded-lg text-center"><p className="font-bold">{data.visitors.weekly}</p><p className="text-gray-400">Weekly</p></div>
                    <div className="p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded-lg text-center"><p className="font-bold">{data.visitors.monthly}</p><p className="text-gray-400">Monthly</p></div>
                  </div>
                </div>
              </div>

              {/* Recent Activity */}
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {/* Recent Orders */}
                <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
                  <h2 className="font-bold text-xs mb-3 uppercase tracking-wider text-gray-400"><ShoppingCart size={14} className="inline mr-1 text-orange-500" /> Recent Orders</h2>
                  <div className="space-y-2">
                    {data.recentOrders && data.recentOrders.length > 0 ? data.recentOrders.slice(0, 5).map((o: any) => (
                      <div key={o.id} className="bg-gray-100/70 dark:bg-brand-navy-light/20 rounded-lg p-2.5">
                        <div className="flex justify-between items-center gap-2">
                          <span className="font-bold text-xs truncate">{o.orderNumber}</span>
                          <span className="font-bold text-xs text-green-400 whitespace-nowrap">{formatCurrency(o.totalAmount)}</span>
                        </div>
                        <div className="flex justify-between items-center gap-2 mt-1">
                          <span className="text-[10px] text-gray-400 truncate">{o.buyer?.fullName || o.buyer?.email || 'Customer'}{o.seller?.storeName ? ` · ${o.seller.storeName}` : ''}</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 dark:bg-brand-navy-light/30 text-gray-600 dark:text-gray-300 whitespace-nowrap">{o.status}</span>
                        </div>
                      </div>
                    )) : <p className="text-xs text-gray-500">No orders yet.</p>}
                  </div>
                </div>

                {/* Recent Sellers */}
                <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
                  <h2 className="font-bold text-xs mb-3 uppercase tracking-wider text-gray-400"><Building2 size={14} className="inline mr-1 text-orange-500" /> Recent Sellers</h2>
                  <div className="space-y-2">
                    {data.recentSellers && data.recentSellers.length > 0 ? data.recentSellers.slice(0, 5).map((s: any) => (
                      <div key={s.id} className="bg-gray-100/70 dark:bg-brand-navy-light/20 rounded-lg p-2.5">
                        <div className="flex justify-between items-center gap-2">
                          <span className="font-bold text-xs truncate">{s.storeName}</span>
                          <span className={`text-[10px] px-1.5 py-0.5 rounded whitespace-nowrap ${s.status === 'ACTIVE' || s.status === 'APPROVED' ? 'bg-green-100 text-green-700 dark:bg-green-500/20 dark:text-green-400' : s.status === 'PENDING' ? 'bg-yellow-100 text-yellow-700 dark:bg-yellow-500/20 dark:text-yellow-400' : 'bg-gray-100 dark:bg-brand-navy-light/30 text-gray-600 dark:text-gray-300'}`}>{s.status}</span>
                        </div>
                        <div className="text-[10px] text-gray-400 mt-1 truncate">{s.user?.fullName || s.user?.email || '—'}{s.city ? ` · ${s.city}` : ''} · {s.createdAt ? new Date(s.createdAt).toLocaleDateString('en-IN') : '—'}</div>
                      </div>
                    )) : <p className="text-xs text-gray-500">No sellers yet.</p>}
                  </div>
                </div>

                {/* Recent Products */}
                <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10 md:col-span-2 xl:col-span-1">
                  <h2 className="font-bold text-xs mb-3 uppercase tracking-wider text-gray-400"><Package size={14} className="inline mr-1 text-orange-500" /> Recent Products</h2>
                  <div className="space-y-2">
                    {data.recentProducts && data.recentProducts.length > 0 ? data.recentProducts.slice(0, 5).map((p: any) => (
                      <div key={p.id} className="bg-gray-100/70 dark:bg-brand-navy-light/20 rounded-lg p-2.5">
                        <div className="flex justify-between items-center gap-2">
                          <span className="font-bold text-xs truncate">{p.title}</span>
                          <span className="font-bold text-xs text-cyan-400 whitespace-nowrap">{formatCurrency(p.price)}</span>
                        </div>
                        <div className="flex justify-between items-center gap-2 mt-1">
                          <span className="text-[10px] text-gray-400 truncate">{p.category || 'General'}{p.seller?.storeName ? ` · ${p.seller.storeName}` : ''}</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 dark:bg-brand-navy-light/30 text-gray-600 dark:text-gray-300 whitespace-nowrap">{p.status} · {p.stock} left</span>
                        </div>
                      </div>
                    )) : <p className="text-xs text-gray-500">No products yet.</p>}
                  </div>
                </div>
              </div>
            </>
          )}

          {/* Seller Approval Center */}
          {data && activeTab === 'sellers' && (
            <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
              <h2 className="font-bold text-base mb-4 flex items-center gap-2"><UserCheck size={18} className="text-orange-500" /> Seller Approval Center</h2>
              {data.sellers.pendingApprovalSellers && data.sellers.pendingApprovalSellers.length > 0 ? (
                <div className="space-y-3">
                  {data.sellers.pendingApprovalSellers.map((seller: any) => (
                    <div key={seller.id} className="bg-gray-100/70 dark:bg-brand-navy-light/20 rounded-lg p-4 border border-gray-100 dark:border-brand-navy-light/10">
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                        <div><span className="text-gray-400 block">Business</span><span className="font-bold">{seller.storeName}</span></div>
                        <div><span className="text-gray-400 block">Owner</span><span className="font-bold">{seller.user?.fullName || '—'}</span></div>
                        <div><span className="text-gray-400 block">Email</span><span>{seller.user?.email || '—'}</span></div>
                        <div><span className="text-gray-400 block">Mobile</span><span>{seller.user?.phone || '—'}</span></div>
                        <div><span className="text-gray-400 block">Registered</span><span>{seller.createdAt ? new Date(seller.createdAt).toLocaleDateString('en-IN') : '—'}</span></div>
                        <div><span className="text-gray-400 block">Status</span><span className="text-yellow-400 font-bold">{seller.status}</span></div>
                      </div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button onClick={() => handleSellerAction(seller.id, 'approve')} className="px-3 py-1.5 bg-green-600 hover:bg-green-700 rounded-lg text-xs font-bold">Approve</button>
                        <button onClick={() => { if (confirm('Reject this seller?')) handleSellerAction(seller.id, 'reject'); }} className="px-3 py-1.5 bg-red-600 hover:bg-red-700 rounded-lg text-xs font-bold">Reject</button>
                        <button onClick={() => handleSellerAction(seller.id, 'suspend')} className="px-3 py-1.5 bg-yellow-600 hover:bg-yellow-700 rounded-lg text-xs font-bold">Suspend</button>
                        <button onClick={() => handleSellerAction(seller.id, 'restore')} className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 rounded-lg text-xs font-bold">Restore</button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (<p className="text-gray-400 text-xs">No pending seller approvals.</p>)}
            </div>
          )}

          {/* Product Approval Center */}
          {data && activeTab === 'products' && (
            <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
              <h2 className="font-bold text-base mb-4 flex items-center gap-2"><PackageCheck size={18} className="text-orange-500" /> Product Approval Center</h2>
              <p className="text-xs text-gray-400">Pending products: {data.marketplace.pendingProducts}. Approved: {data.marketplace.approvedProducts}. Blocked: {data.marketplace.blockedProducts}.</p>
            </div>
          )}

          {/* Finance */}
          {data && activeTab === 'finance' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
                <h2 className="font-bold text-sm mb-3 flex items-center gap-2"><DollarSign size={16} className="text-orange-500" /> Revenue</h2>
                <div className="space-y-3 text-xs">
                  <div className="flex justify-between p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded"><span className="text-gray-400">Total Revenue</span><span className="font-bold text-green-400">{formatCurrency(data.company.totalRevenue)}</span></div>
                  <div className="flex justify-between p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded"><span className="text-gray-400">Monthly Revenue</span><span className="font-bold">{formatCurrency(data.company.monthlyRevenue)}</span></div>
                  <div className="flex justify-between p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded"><span className="text-gray-400">Commission</span><span className="font-bold">{formatCurrency(data.payments.commissionCollected)}</span></div>
                </div>
              </div>
              <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
                <h2 className="font-bold text-sm mb-3 flex items-center gap-2"><Globe size={16} className="text-orange-500" /> Gateway Wise</h2>
                <div className="space-y-3 text-xs">
                  <div className="flex justify-between p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded"><span className="text-gray-400">Razorpay</span><span className="font-bold">{formatCurrency(data.payments.razorpay)}</span></div>
                  <div className="flex justify-between p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded"><span className="text-gray-400">COD</span><span className="font-bold">{formatCurrency(data.payments.cod)}</span></div>
                  {data.payments.other > 0 && (
                    <div className="flex justify-between p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded"><span className="text-gray-400">Legacy (retired methods)</span><span className="font-bold">{formatCurrency(data.payments.other)}</span></div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Shipping */}
          {data && activeTab === 'shipping' && (
            <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
              <h2 className="font-bold text-sm mb-3 flex items-center gap-2"><Truck size={16} className="text-orange-500" /> Shipping Status</h2>
              <div className="grid grid-cols-3 md:grid-cols-6 gap-2 text-xs">
                {[
                  { label: 'Ready', value: data.shipping.ready },
                  { label: 'Packed', value: data.shipping.packed },
                  { label: 'Shipped', value: data.shipping.shipped },
                  { label: 'In Transit', value: data.shipping.inTransit },
                  { label: 'Delivered', value: data.shipping.delivered },
                  { label: 'Returned', value: data.shipping.returned },
                ].map((sh, i) => (
                  <div key={i} className="p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded-lg text-center"><p className="font-bold text-sm">{sh.value}</p><p className="text-[10px] text-gray-400">{sh.label}</p></div>
                ))}
              </div>
            </div>
          )}

          {/* Analytics */}
          {data && activeTab === 'analytics' && (
            <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
              <h2 className="font-bold text-sm mb-3 flex items-center gap-2"><BarChart3 size={16} className="text-orange-500" /> Business Analytics</h2>
              {data.analytics.topProducts.length > 0 ? (
                <div className="space-y-2 text-xs">
                  {data.analytics.topProducts.map((p: any, i: number) => (
                    <div key={i} className="flex justify-between p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded"><span>{p.title}</span><span className="font-bold">{p.soldCount} sold</span></div>
                  ))}
                </div>
              ) : <p className="text-gray-400 text-xs">No analytics available.</p>}
            </div>
          )}

          {/* Support */}
          {data && activeTab === 'support' && (
            <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
              <h2 className="font-bold text-sm mb-3 flex items-center gap-2"><Ticket size={16} className="text-orange-500" /> Support Tickets</h2>
              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="p-4 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded-lg"><p className="text-2xl font-bold text-red-400">{data.support.open}</p><p className="text-xs text-gray-400">Open</p></div>
                <div className="p-4 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded-lg"><p className="text-2xl font-bold text-green-400">{data.support.resolved}</p><p className="text-xs text-gray-400">Resolved</p></div>
                <div className="p-4 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded-lg"><p className="text-2xl font-bold text-yellow-400">{data.support.pending}</p><p className="text-xs text-gray-400">Pending</p></div>
              </div>
            </div>
          )}

          {/* Security */}
          {data && activeTab === 'security' && (
            <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
              <h2 className="font-bold text-sm mb-3 flex items-center gap-2"><Shield size={16} className="text-orange-500" /> Security Center</h2>
              <div className="space-y-2 text-xs">
                <div className="flex justify-between p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded"><span className="text-gray-400">JWT Status</span><span className="font-bold text-green-400">{data.security.jwtStatus}</span></div>
                <div className="flex justify-between p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded"><span className="text-gray-400">Current Role</span><span className="font-bold text-orange-400">{roleLabel}</span></div>
                <div className="flex justify-between p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded"><span className="text-gray-400">Logged in as</span><span className="font-bold">{corpUser?.email || '—'}</span></div>
              </div>
            </div>
          )}

          {/* Business */}
          {data && activeTab === 'business' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
                <h2 className="font-bold text-sm mb-3 flex items-center gap-2"><Building2 size={16} className="text-orange-500" /> Operations</h2>
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded"><span className="text-gray-400">Branches</span><span className="font-bold">{data.business.totalBranches}</span></div>
                  <div className="flex justify-between p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded"><span className="text-gray-400">Employees</span><span className="font-bold">{data.business.totalEmployees}</span></div>
                  <div className="flex justify-between p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded"><span className="text-gray-400">Active Ads</span><span className="font-bold">{data.business.totalAdvertisements}</span></div>
                  <div className="flex justify-between p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded"><span className="text-gray-400">Coupons</span><span className="font-bold">{data.business.totalCoupons}</span></div>
                </div>
              </div>
              <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
                <h2 className="font-bold text-sm mb-3 flex items-center gap-2"><ClipboardList size={16} className="text-orange-500" /> Reviews</h2>
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded"><span className="text-gray-400">Total Reviews</span><span className="font-bold">{data.business.totalReviews}</span></div>
                  <div className="flex justify-between p-2 bg-gray-100/70 dark:bg-brand-navy-light/20 rounded"><span className="text-gray-400">Categories</span><span className="font-bold">{data.marketplace.totalCategories}</span></div>
                </div>
              </div>
            </div>
          )}

          {/* Seller Documents */}
          {activeTab === 'documents' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-bold text-base flex items-center gap-2"><FileText size={18} className="text-orange-500" /> Seller Registration Documents</h2>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    placeholder="Filter by store name or email…"
                    value={docsFilter}
                    onChange={(e) => setDocsFilter(e.target.value)}
                    className="px-3 py-1.5 rounded-lg border border-gray-200 dark:border-brand-navy-light/20 bg-white dark:bg-brand-navy text-xs w-56 focus:outline-none focus:ring-1 focus:ring-orange-400"
                  />
                  <button
                    onClick={() => loadDocs()}
                    disabled={docsLoading}
                    className="px-3 py-1.5 rounded-lg bg-white dark:bg-brand-navy text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-brand-navy-light/30 text-xs font-bold flex items-center gap-1"
                  >
                    <RefreshCw size={13} className={docsLoading ? 'animate-spin' : ''} /> Refresh
                  </button>
                </div>
              </div>

              {docsLoading ? (
                <div className="p-10 text-center bg-white dark:bg-brand-navy rounded-xl border border-gray-100 dark:border-brand-navy-light/10 shadow-sm">
                  <RefreshCw className="w-6 h-6 animate-spin text-orange-500 mx-auto" />
                </div>
              ) : docs.length === 0 ? (
                <div className="p-10 text-center bg-white dark:bg-brand-navy rounded-xl border border-gray-100 dark:border-brand-navy-light/10 shadow-sm">
                  <FileText className="w-10 h-10 text-gray-400 mx-auto mb-3" />
                  <p className="text-gray-400 text-sm font-bold">No seller documents found.</p>
                  <p className="text-xs text-gray-500 mt-1">Documents are generated when a new seller registers. Click Refresh to reload.</p>
                </div>
              ) : (
                <div className="bg-white dark:bg-brand-navy rounded-xl border border-gray-100 dark:border-brand-navy-light/10 shadow-sm overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="bg-gray-100 dark:bg-brand-navy-dark text-left text-[10px] uppercase tracking-wider text-gray-400">
                          <th className="px-4 py-3">Seller / Business</th>
                          <th className="px-4 py-3">Owner</th>
                          <th className="px-4 py-3">Seller ID</th>
                          <th className="px-4 py-3">Document Type</th>
                          <th className="px-4 py-3">Status</th>
                          <th className="px-4 py-3">Generated At</th>
                          <th className="px-4 py-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {docs
                          .filter((d) => {
                            if (!docsFilter) return true;
                            const f = docsFilter.toLowerCase();
                            return (
                              d.seller?.storeName?.toLowerCase().includes(f) ||
                              d.seller?.owner?.email?.toLowerCase().includes(f) ||
                              d.seller?.owner?.fullName?.toLowerCase().includes(f) ||
                              d.sellerBusinessId?.toLowerCase().includes(f)
                            );
                          })
                          .map((doc) => {
                            const statusColor =
                              doc.generationStatus === 'GENERATED'
                                ? 'bg-green-100 text-green-700 dark:bg-green-500/20 dark:text-green-400'
                                : doc.generationStatus === 'FAILED'
                                ? 'bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-400'
                                : 'bg-yellow-100 text-yellow-700 dark:bg-yellow-500/20 dark:text-yellow-400';
                            return (
                              <tr key={doc.id} className="border-t border-gray-100 dark:border-brand-navy-light/10 hover:bg-gray-50 dark:hover:bg-brand-navy-light/20 transition">
                                <td className="px-4 py-3">
                                  <p className="font-bold">{doc.seller?.storeName || '—'}</p>
                                  <p className="text-[10px] text-gray-400">{[doc.seller?.city, doc.seller?.state].filter(Boolean).join(', ') || '—'}</p>
                                </td>
                                <td className="px-4 py-3">
                                  <p>{doc.seller?.owner?.fullName || '—'}</p>
                                  <p className="text-gray-400">{doc.seller?.owner?.email || '—'}</p>
                                </td>
                                <td className="px-4 py-3 font-mono text-[10px]">{doc.sellerBusinessId || '—'}</td>
                                <td className="px-4 py-3">
                                  <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-400 text-[10px] font-bold">
                                    {doc.documentType || 'PDF'}
                                  </span>
                                </td>
                                <td className="px-4 py-3">
                                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${statusColor}`}>
                                    {doc.generationStatus}
                                  </span>
                                </td>
                                <td className="px-4 py-3 text-gray-400">
                                  {doc.generatedAt ? new Date(doc.generatedAt).toLocaleString('en-IN') : '—'}
                                </td>
                                <td className="px-4 py-3">
                                  <div className="flex justify-end gap-1.5">
                                    {doc.downloadUrl && doc.generationStatus === 'GENERATED' ? (
                                      <a
                                        href={doc.downloadUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-[10px] font-bold flex items-center gap-1"
                                      >
                                        <Download size={11} /> Download PDF
                                      </a>
                                    ) : null}
                                    {(doc.generationStatus === 'FAILED' || doc.generationStatus === 'PENDING' || !doc.downloadUrl) && doc.sellerProfileId ? (
                                      <button
                                        onClick={() => handleRegenerate(doc.sellerProfileId)}
                                        disabled={regenLoading === doc.sellerProfileId}
                                        className="px-2.5 py-1 bg-orange-600 hover:bg-orange-700 text-white rounded-lg text-[10px] font-bold flex items-center gap-1 disabled:opacity-50"
                                      >
                                        <RefreshCw size={11} className={regenLoading === doc.sellerProfileId ? 'animate-spin' : ''} /> Regenerate
                                      </button>
                                    ) : null}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Settings */}
          {activeTab === 'settings' && (
            <div className="bg-white dark:bg-brand-navy rounded-xl shadow-sm p-4 border border-gray-100 dark:border-brand-navy-light/10">
              <h2 className="font-bold text-sm mb-3 flex items-center gap-2"><Settings size={16} className="text-orange-500" /> System Settings</h2>
              <p className="text-xs text-gray-400">System settings management coming soon. All core ERP dashboard modules are active.</p>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}