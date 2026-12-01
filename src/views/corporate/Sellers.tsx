import { useState, useEffect, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Store, RefreshCw, CheckCircle2, XCircle, Ban, PauseCircle, PackageX, FileText, Download, X } from 'lucide-react';

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'approved', label: 'Approved' },
  { key: 'pending', label: 'Pending' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'suspended', label: 'Suspended' },
  { key: 'blocked', label: 'Blocked' },
];

const STATUS_STYLES: Record<string, string> = {
  ACTIVE: 'bg-green-100 text-green-700 dark:bg-green-500/20 dark:text-green-400',
  APPROVED: 'bg-green-100 text-green-700 dark:bg-green-500/20 dark:text-green-400',
  PENDING: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-500/20 dark:text-yellow-400',
  REJECTED: 'bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-400',
  SUSPENDED: 'bg-orange-100 text-orange-700 dark:bg-orange-500/20 dark:text-orange-400',
  BLOCKED: 'bg-gray-600/30 text-gray-500 dark:text-gray-400',
};

// Verification is driven by the authoritative Seller.verificationStatus field
// (VERIFIED / PENDING_VERIFICATION), NOT by the redundant emailVerified boolean.
// This prevents an approved/active seller from being mislabelled "Unverified"
// simply because their email OTP flag was never switched on.
const VERIFICATION_OF = (s: any) =>
  s?.verificationStatus === 'VERIFIED'
    ? { label: 'Verified', cls: 'bg-green-100 text-green-700 dark:bg-green-500/20 dark:text-green-400' }
    : { label: 'Unverified', cls: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-500/20 dark:text-yellow-400' };

export default function CorporateSellers() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const status = searchParams.get('status') || 'all';

  const [items, setItems] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState<string | null>(null);

  // Documents modal state
  const [docsModal, setDocsModal] = useState<{ sellerId: string; storeName: string } | null>(null);
  const [docs, setDocs] = useState<any[]>([]);
  const [docsLoading, setDocsLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/corporate/sellers?status=${status}`, { credentials: 'include' });
      const json = await res.json();
      if (json.success && json.data) {
        setItems(json.data.items || []);
        setTotal(json.data.total || 0);
      }
    } catch (e) {
      console.error('Sellers load error:', e);
      setItems([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => { load(); }, [load]);

  const handleAction = async (sellerId: string, action: string) => {
    if (action === 'reject' && !confirm('Reject this seller?')) return;
    setActing(sellerId);
    try {
      const res = await fetch('/api/corporate/seller-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ sellerId, action }),
      });
      const json = await res.json();
      if (json.success) await load();
      else alert(json.error || 'Action failed');
    } catch (e) {
      alert('Failed to update seller');
    } finally {
      setActing(null);
    }
  };

  const openDocs = async (sellerId: string, storeName: string) => {
    setDocsModal({ sellerId, storeName });
    setDocsLoading(true);
    setDocs([]);
    try {
      const res = await fetch(`/api/corporate/seller-documents?sellerId=${encodeURIComponent(sellerId)}`, { credentials: 'include' });
      const json = await res.json();
      setDocs(json.data?.documents || []);
    } catch (e) {
      setDocs([]);
    } finally {
      setDocsLoading(false);
    }
  };

  const selectFilter = (key: string) => {
    setSearchParams(key === 'all' ? {} : { status: key }, { replace: false });
  };

  const activeFilter = FILTERS.find((f) => f.key === status)?.label || 'All';

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-brand-navy-dark">
      <div className="max-w-7xl mx-auto p-4 lg:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button onClick={() => navigate('/corporate/dashboard')} className="p-2 rounded-lg bg-white dark:bg-brand-navy text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-brand-navy-light/30 transition" title="Back to dashboard">
              <ArrowLeft size={18} />
            </button>
            <div>
              <h1 className="font-bold text-lg flex items-center gap-2"><Store size={20} className="text-orange-500" /> Seller Approval Center</h1>
              <p className="text-xs text-gray-400">{total} seller{total === 1 ? '' : 's'} · Filter: <span className="font-bold text-orange-400">{activeFilter}</span></p>
            </div>
          </div>
          <button onClick={load} className="px-3 py-2 rounded-lg bg-white dark:bg-brand-navy text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-brand-navy-light/30 text-xs font-bold flex items-center gap-2">
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              onClick={() => selectFilter(f.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${status === f.key ? 'bg-orange-500 text-white' : 'bg-white dark:bg-brand-navy text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-brand-navy-light/30'}`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="bg-white dark:bg-brand-navy rounded-xl border border-gray-100 dark:border-brand-navy-light/10 shadow-sm overflow-hidden">
          {loading ? (
            <div className="p-10 text-center"><RefreshCw className="w-6 h-6 animate-spin text-orange-500 mx-auto" /></div>
          ) : items.length === 0 ? (
            <div className="p-10 text-center">
              <PackageX className="w-10 h-10 text-gray-500 mx-auto mb-3" />
              <p className="text-gray-400 text-sm">No sellers found for <span className="font-bold text-orange-400">{activeFilter}</span>.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-gray-100 dark:bg-brand-navy-dark text-left text-[10px] uppercase tracking-wider text-gray-400">
                    <th className="px-4 py-3">Store</th>
                    <th className="px-4 py-3">Owner</th>
                    <th className="px-4 py-3">Location</th>
                    <th className="px-4 py-3 text-center">Products</th>
                    <th className="px-4 py-3 text-center">Orders</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Verification</th>
                    <th className="px-4 py-3">Joined</th>
                    <th className="px-4 py-3">Docs</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
{items.map((s) => (
                    <tr key={s.id} className="border-t border-gray-100 dark:border-brand-navy-light/10 hover:bg-gray-50 dark:hover:bg-brand-navy-light/20 transition">
                      <td className="px-4 py-3">
                        <p className="font-bold">{s.storeName}</p>
                        <p className="text-[10px] text-gray-400">{s.storeDescription ? s.storeDescription.slice(0, 40) + (s.storeDescription.length > 40 ? '…' : '') : s.id.slice(0, 8) + '…'}</p>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <p>{s.user?.fullName || '—'}</p>
                        <p className="text-gray-400">{s.user?.email || '—'}</p>
                      </td>
                      <td className="px-4 py-3 text-xs">{[s.city, s.state].filter(Boolean).join(', ') || '—'}</td>
                      <td className="px-4 py-3 text-center font-bold">{s._count?.products ?? 0}</td>
                      <td className="px-4 py-3 text-center font-bold">{s._count?.orders ?? 0}</td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${STATUS_STYLES[s.status] || 'bg-gray-100 dark:bg-brand-navy-light/30 text-gray-600 dark:text-gray-300'}`}>{s.status}</span>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${VERIFICATION_OF(s).cls}`}>{VERIFICATION_OF(s).label}</span>
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-400">{s.createdAt ? new Date(s.createdAt).toLocaleDateString('en-IN') : '—'}</td>
                      <td className="px-4 py-3">
                        <div className="flex justify-end flex-wrap gap-1.5">
                          {s.status !== 'ACTIVE' && s.status !== 'APPROVED' && (
                            <button onClick={() => handleAction(s.id, 'approve')} disabled={acting === s.id} className="px-2.5 py-1 bg-green-600 hover:bg-green-700 rounded-lg text-[10px] font-bold flex items-center gap-1 disabled:opacity-50">
                              <CheckCircle2 size={12} /> Approve
                            </button>
                          )}
                          {s.status !== 'REJECTED' && (
                            <button onClick={() => handleAction(s.id, 'reject')} disabled={acting === s.id} className="px-2.5 py-1 bg-red-600 hover:bg-red-700 rounded-lg text-[10px] font-bold flex items-center gap-1 disabled:opacity-50">
                              <XCircle size={12} /> Reject
                            </button>
                          )}
                          {s.status !== 'SUSPENDED' && (
                            <button onClick={() => handleAction(s.id, 'suspend')} disabled={acting === s.id} className="px-2.5 py-1 bg-orange-600 hover:bg-orange-700 rounded-lg text-[10px] font-bold flex items-center gap-1 disabled:opacity-50">
                              <PauseCircle size={12} /> Suspend
                            </button>
                          )}
                          {s.status !== 'BLOCKED' && (
                            <button onClick={() => handleAction(s.id, 'block')} disabled={acting === s.id} className="px-2.5 py-1 bg-gray-600 hover:bg-gray-500 rounded-lg text-[10px] font-bold flex items-center gap-1 disabled:opacity-50">
                              <Ban size={12} /> Block
                            </button>
                          )}
                          <button onClick={() => openDocs(s.id, s.storeName)} className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-[10px] font-bold flex items-center gap-1">
                            <FileText size={12} /> Docs
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Seller Documents Modal */}
      {docsModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4" onClick={() => setDocsModal(null)}>
          <div className="bg-white dark:bg-[#1B3A6B] rounded-xl shadow-2xl w-full max-w-3xl max-h-[80vh] overflow-hidden flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 dark:border-white/10">
              <h2 className="font-bold text-sm flex items-center gap-2 text-gray-800 dark:text-white">
                <FileText size={16} className="text-orange-500" /> Documents — {docsModal.storeName}
              </h2>
              <button onClick={() => setDocsModal(null)} className="text-gray-400 hover:text-gray-600 dark:hover:text-white"><X size={18} /></button>
            </div>
            <div className="overflow-y-auto flex-1 p-4">
              {docsLoading ? (
                <div className="flex justify-center py-10"><RefreshCw className="w-6 h-6 animate-spin text-orange-500" /></div>
              ) : docs.length === 0 ? (
                <div className="text-center py-10">
                  <FileText className="w-10 h-10 text-gray-400 mx-auto mb-3" />
                  <p className="text-gray-400 text-sm">No documents found for this seller.</p>
                  <p className="text-xs text-gray-500 mt-1">PDF is generated during registration. It may still be processing.</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {docs.map((doc) => {
                    const statusColor = doc.generationStatus === 'GENERATED'
                      ? 'bg-green-100 text-green-700 dark:bg-green-500/20 dark:text-green-400'
                      : doc.generationStatus === 'FAILED'
                      ? 'bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-400'
                      : 'bg-yellow-100 text-yellow-700 dark:bg-yellow-500/20 dark:text-yellow-400';
                    return (
                      <div key={doc.id} className="bg-gray-50 dark:bg-white/5 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
                        <div className="text-xs space-y-1">
                          <p className="font-bold text-gray-800 dark:text-white">{doc.documentType || 'Registration PDF'}</p>
                          <p className="text-gray-400">Seller ID: <span className="font-mono">{doc.sellerBusinessId || '—'}</span></p>
                          <p className="text-gray-400">Generated: {doc.generatedAt ? new Date(doc.generatedAt).toLocaleString('en-IN') : '—'}</p>
                          <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold ${statusColor}`}>{doc.generationStatus}</span>
                        </div>
                        <div className="flex gap-2">
                          {doc.downloadUrl && doc.generationStatus === 'GENERATED' && (
                            <a
                              href={doc.downloadUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold flex items-center gap-1"
                            >
                              <Download size={12} /> Download PDF
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}