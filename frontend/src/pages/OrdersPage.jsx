import React, {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import {
  Download,
  Hourglass,
  Loader2,
  Search,
  Unlock,
  Plus,
  Package,
  Briefcase,
  Building2,
  User,
  Calendar,
  Layers,
  MapPin,
  Edit2,
  FileText,
  Trash2,
  CheckSquare,
  Printer,
  X,
  Save,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  RefreshCw,
  Tag,
} from 'lucide-react';
import { toast } from 'sonner';
import { motion, AnimatePresence } from 'framer-motion';

import OrdersSidebar from '../components/order/OrdersSidebar';
import { useConfirm } from '../providers/ConfirmProvider';
import api from '../utils/api';

// Redux Actions
import { fetchOrders, updateOrder, deleteOrder } from '../store/slices/orderSlice';
import { fetchCustomers } from '../store/slices/customerSlice';
import { fetchDivisions } from '../store/slices/divisionSlice';
import { fetchInventory } from '../store/slices/inventorySlice';
import { fetchNetSuiteRecords } from '../store/slices/netSuiteSlice';
import {
  fetchShipStationShipmentsByStore,
  syncShipStationOrders,
  invalidateShipStationShipmentCache,
  invalidateShipStationStoreShipmentsCache,
  THOMAS_DAMBO_WOO_STORE_ID,
} from '../store/slices/shipStationSlice';

const ITEMS_PER_PAGE = 50;
const INITIAL_VISIBLE_ROWS = 25;
const ROW_BATCH_STEP = 25;
const MONGO_ID_RE = /^[0-9a-fA-F]{24}$/;
const BACKORDER_SKUS = new Set(['TD-1200']);
const AUTO_BACKFILL_COOLDOWN_MS = 60 * 1000;

let lastAutoWooBackfillAt = 0;

const isMongoObjectId = (val) => MONGO_ID_RE.test(String(val || ''));

const normalizeOrderRef = (val) =>
  String(val || '')
    .trim()
    .replace(/^#+/, '')
    .toLowerCase();

const hasDatabaseOrderId = (order) =>
  !order?.isNetSuite &&
  !order?.isShipStationWoo &&
  isMongoObjectId(order?._id) &&
  Boolean(String(order?.orderNumber || '').trim());

const getLocalDateKey = (dateValue) => {
  if (!dateValue) return '';
  const d = new Date(dateValue);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const getOrderSourceKey = (order) =>
  String(
    order?.orderSource ||
      (order?.isNetSuite
        ? 'NETSUITE'
        : order?.isShipStationWoo
          ? 'WOOCOMMERCE'
          : 'COBRA'),
  ).toUpperCase();

const getOrderShopperKey = (order) => {
  if (order?.user?._id) return String(order.user._id);
  if (typeof order?.user === 'string' && order.user.trim()) return order.user.trim();
  const fallbackName =
    order?.user?.name ||
    order?.user?.firstName ||
    order?.user?.email ||
    order?.shippingAddress?.recipientName ||
    '';
  return fallbackName ? `name:${String(fallbackName).trim().toLowerCase()}` : '';
};

const getOrderShopperLabel = (order) =>
  order?.user?.name ||
  order?.user?.firstName ||
  order?.user?.email ||
  order?.shippingAddress?.recipientName ||
  'Unknown Shopper';

const getStatusBadgeStyle = (status) => {
  if (['Shipped', 'Delivered', 'Billed'].includes(status))
    return 'bg-emerald-50 text-emerald-600 border-emerald-200';
  if (['Hold', 'Cancelled'].includes(status))
    return 'bg-rose-50 text-rose-600 border-rose-200';
  if (status === 'Backorder')
    return 'bg-orange-50 text-orange-700 border-orange-200';
  if (status === 'Picked') return 'bg-indigo-50 text-indigo-600 border-indigo-200';
  if (status === 'New') return 'bg-blue-50 text-blue-600 border-blue-200';
  if (status === 'Pending') return 'bg-amber-50 text-amber-600 border-amber-200';
  return 'bg-slate-50 text-slate-600 border-slate-200';
};

const getSourceBadgeStyle = (source) => {
  if (source === 'NETSUITE') return 'bg-purple-50 text-purple-600 border-purple-200';
  if (source === 'WOOCOMMERCE') return 'bg-sky-50 text-sky-600 border-sky-200';
  return 'bg-slate-100 text-slate-500 border-slate-200';
};

// Backorder rule: unfulfilled WooCommerce orders containing SKU TD-1200
const isWooBackorder = (order) => {
  if (getOrderSourceKey(order) !== 'WOOCOMMERCE') return false;

  const status = order?.status || 'New';
  if (['Picked', 'Shipped', 'Delivered', 'Billed', 'Cancelled'].includes(status)) {
    return false;
  }

  if (!Array.isArray(order?.items) || order.items.length === 0) return false;

  return order.items.some((item) =>
    BACKORDER_SKUS.has(String(item?.sku || '').trim().toUpperCase()),
  );
};

const SOURCE_TABS = [
  { id: 'All', label: 'All Sources' },
  { id: 'COBRA', label: 'COBRA' },
  { id: 'NETSUITE', label: 'NetSuite' },
  { id: 'WOOCOMMERCE', label: 'WooCommerce' },
];

// =====================================================================
// MEMOIZED TABLE ROW (Prevents full-table re-renders on checkbox/hover)
// =====================================================================
const OrderTableRow = memo(function OrderTableRow({
  order,
  divisionName,
  divisionTag,
  effectiveStatus,
  isBackorder,
  canViewCosts,
  canReleaseOrder,
  isSelected,
  isReleasing,
  isImportingThis,
  isAnyImporting,
  onToggleSelect,
  onRowClick,
  onRelease,
  onQuickEdit,
  onFullEdit,
  onDelete,
  onImportWoo,
  onProcessNetSuite,
}) {
  const displayDate = order.createdAt
    ? new Date(order.createdAt).toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })
    : 'N/A';

  const location =
    [order.shippingAddress?.city, order.shippingAddress?.state]
      .filter(Boolean)
      .join(', ') || 'N/A';

  const grandTotal = order.totalAmount || 0;
  const shippingCost = order.shippingDetails?.shippingCost || 0;
  const processingCost = order.processingFees?.totalProcessingFee || 0;
  const shopperName = getOrderShopperLabel(order);
  const currentStatus = order.status || 'New';
  const orderSource = getOrderSourceKey(order);

  return (
    <tr
      className={`transition-colors group cursor-pointer ${
        isSelected ? 'bg-amber-50/60 hover:bg-amber-50/90' : 'hover:bg-white/85'
      }`}
      onClick={() => onRowClick(order)}
    >
      <td className="p-4 text-center" onClick={(e) => e.stopPropagation()}>
        <input
          type="checkbox"
          className="rounded border-slate-300 text-brand-gold focus:ring-brand-gold cursor-pointer"
          checked={isSelected}
          onChange={() => onToggleSelect(order._id)}
          aria-label={`Select order ${order.orderNumber || order.legacyNumber}`}
        />
      </td>
      <td className="p-4">
        <div className="font-black text-slate-800 text-sm group-hover:text-brand-gold transition-colors flex items-center gap-2">
          {order.orderNumber && order.orderNumber !== '-' ? (
            <span>{order.orderNumber}</span>
          ) : (
            <span className="text-xs italic font-bold text-amber-600">TBA</span>
          )}
          {orderSource !== 'COBRA' ? (
            <span
              className={`text-[8px] font-bold px-1.5 py-0.5 rounded uppercase tracking-widest border ${getSourceBadgeStyle(
                orderSource,
              )}`}
            >
              {orderSource}
            </span>
          ) : (
            <span className="text-[8px] font-bold bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded uppercase tracking-widest border border-slate-200">
              {order.orderType}
            </span>
          )}
        </div>
        {order.legacyNumber && (
          <div className="text-[10px] font-mono font-bold text-indigo-600 mt-0.5 flex items-center gap-1">
            <span className="font-sans text-[9px] uppercase tracking-wider text-indigo-400">
              {orderSource === 'WOOCOMMERCE' ? 'Woo #:' : 'Legacy:'}
            </span>
            {order.legacyNumber}
          </div>
        )}
      </td>
      <td className="p-4 text-slate-500 font-bold">{displayDate}</td>
      <td className="p-4">
        <div className="font-black text-slate-700">
          {order.customer?.customerName || 'Unknown Brand'}
        </div>
        <div className="text-[9px] font-bold text-slate-400 uppercase tracking-widest mt-0.5 flex items-center gap-1.5">
          <span className="inline-flex items-center gap-1">
            <Layers size={10} /> {divisionName}
          </span>
          {divisionTag && (
            <span
              className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-amber-50 text-amber-700 border border-amber-200/80 text-[8px] font-black tracking-wider"
              title={`ShipStation Division Tag: ${divisionTag}`}
            >
              <Tag size={8} /> {divisionTag}
            </span>
          )}
        </div>
      </td>
      <td className="p-4">
        <div className="font-black text-slate-700">{shopperName}</div>
        {!order.isNetSuite && (
          <div className="text-[9px] font-bold text-slate-400 uppercase tracking-widest mt-0.5 flex items-center gap-1">
            <MapPin size={10} className="text-brand-gold" /> {location}
          </div>
        )}
      </td>
      <td className="p-4">
        <span className="bg-slate-100 border border-slate-200 px-2 py-1 rounded text-slate-600 font-black">
          {order.items?.length || 0}
        </span>
      </td>

      {canViewCosts && (
        <td className="p-4 text-right font-medium text-slate-600">
          ${shippingCost.toFixed(2)}
        </td>
      )}
      {canViewCosts && (
        <td className="p-4 text-right font-medium text-slate-600">
          ${processingCost.toFixed(2)}
        </td>
      )}
      {canViewCosts && (
        <td className="p-4 text-right font-extrabold text-slate-900">
          ${grandTotal.toFixed(2)}
        </td>
      )}

      <td className="p-4">
        <span
          className={`px-2.5 py-1 text-[9px] uppercase tracking-wider rounded border shadow-sm font-black flex items-center gap-1.5 w-max ${getStatusBadgeStyle(
            effectiveStatus,
          )}`}
          title={
            isBackorder
              ? 'WooCommerce Backorder (contains SKU TD-1200)'
              : order.qtyLimitExceeds
                ? 'Quantity limit exceeded flag is active.'
                : ''
          }
        >
          {isBackorder && <Hourglass size={10} className="shrink-0" />}
          {effectiveStatus}
          {order.qtyLimitExceeds && (
            <AlertTriangle size={10} className="shrink-0 text-amber-500" />
          )}
        </span>
      </td>

      <td className="p-4 text-right pr-6" onClick={(e) => e.stopPropagation()}>
        {!order.isNetSuite && !order.isShipStationWoo ? (
          <div className="flex items-center justify-end gap-1.5 opacity-80 sm:opacity-0 sm:group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
            {(currentStatus === 'Pending' || order.qtyLimitExceeds) &&
              canReleaseOrder && (
                <button
                  type="button"
                  onClick={() => onRelease(order._id)}
                  disabled={isReleasing}
                  className="p-1.5 text-slate-400 bg-white border border-slate-200 rounded-lg hover:text-emerald-600 hover:border-emerald-200 hover:bg-emerald-50 shadow-sm transition-all"
                  title="Release Order"
                >
                  {isReleasing ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Unlock size={14} />
                  )}
                </button>
              )}
            <button
              type="button"
              onClick={() => onQuickEdit(order)}
              className="p-1.5 text-slate-400 bg-white border border-slate-200 rounded-lg hover:text-blue-600 hover:border-blue-200 hover:bg-blue-50 shadow-sm transition-all"
              title="Update Status"
            >
              <Edit2 size={14} />
            </button>
            <button
              type="button"
              onClick={() => onFullEdit(order._id)}
              className="p-1.5 text-slate-400 bg-white border border-slate-200 rounded-lg hover:text-amber-600 hover:border-amber-200 hover:bg-amber-50 shadow-sm transition-all"
              title="Full Edit"
            >
              <FileText size={14} />
            </button>
            <button
              type="button"
              onClick={() => onDelete(order._id, order.orderNumber)}
              className="p-1.5 text-slate-400 bg-white border border-slate-200 rounded-lg hover:text-red-600 hover:border-red-200 hover:bg-red-50 shadow-sm transition-all"
              title="Delete Order"
            >
              <Trash2 size={14} />
            </button>
          </div>
        ) : order.isShipStationWoo ? (
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => onImportWoo(order)}
              disabled={isAnyImporting}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-white bg-sky-600 rounded-lg text-[10px] font-black uppercase tracking-widest hover:bg-sky-700 shadow-sm transition-all whitespace-nowrap disabled:opacity-60"
            >
              {isImportingThis ? (
                <>
                  <Loader2 size={12} className="animate-spin" /> Importing...
                </>
              ) : (
                'Import'
              )}
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => onProcessNetSuite(order._id)}
              className="px-3 py-1.5 text-brand-gold bg-slate-900 rounded-lg text-[10px] font-black uppercase tracking-widest hover:bg-slate-800 shadow-sm transition-all whitespace-nowrap"
            >
              Process
            </button>
          </div>
        )}
      </td>
    </tr>
  );
});

// =====================================================================
// SHIMMER SKELETON ROWS (Zero layout shift on cold start)
// =====================================================================
function OrdersTableSkeleton({ canViewCosts }) {
  const cols = canViewCosts ? 11 : 8;
  return (
    <div className="p-4 space-y-3 animate-pulse">
      {Array.from({ length: 10 }).map((_, idx) => (
        <div
          key={idx}
          className="grid gap-4 items-center p-3 rounded-2xl bg-white/70 border border-slate-100"
          style={{
            gridTemplateColumns: `repeat(${Math.min(cols, 7)}, minmax(0, 1fr))`,
          }}
        >
          <div className="h-4 bg-slate-200/80 rounded-lg w-28" />
          <div className="h-3.5 bg-slate-200/60 rounded-lg w-20" />
          <div className="h-4 bg-slate-200/80 rounded-lg w-32" />
          <div className="h-3.5 bg-slate-200/60 rounded-lg w-24" />
          <div className="h-4 bg-slate-200/70 rounded-lg w-12" />
          <div className="h-5 bg-slate-200/70 rounded-lg w-16" />
          <div className="h-6 bg-slate-200/60 rounded-lg w-16 ml-auto" />
        </div>
      ))}
    </div>
  );
}

// =====================================================================
// MAIN PAGE COMPONENT
// =====================================================================
export default function OrdersPage() {
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const confirm = useConfirm();

  // --- Redux State ---
  const {
    items: cobraOrders = [],
    status: ordersStatus,
    error: ordersError,
  } = useSelector((state) => state.orders || {});
  const { recordsByRecordType = {}, status: nsStatus } = useSelector(
    (state) => state.netsuite || {},
  );
  const rawNsOrders = recordsByRecordType['orders'] || [];

  const {
    shipmentsByStoreId = {},
    storeShipmentsStatus = 'idle',
    syncOrdersStatus = 'idle',
  } = useSelector((state) => state.shipstation || {});
  const rawWooShipments = shipmentsByStoreId[THOMAS_DAMBO_WOO_STORE_ID] || [];

  const { items: customersData = [] } = useSelector((state) => state.customers || {});
  const { items: divisionsData = [] } = useSelector((state) => state.divisions || {});
  const { items: inventoryData = [], status: inventoryStatus } = useSelector(
    (state) => state.inventory || {},
  );
  const { user: currentUser } = useSelector((state) => state.auth || {});

  // --- UI State ---
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearch = useDeferredValue(searchQuery);
  const [selectedOrders, setSelectedOrders] = useState([]);
  const [isReleasing, setIsReleasing] = useState(null);
  const [importingShipmentId, setImportingShipmentId] = useState(null);
  const [isBulkImportingWoo, setIsBulkImportingWoo] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [filters, setFilters] = useState({
    status: 'New',
    orderSource: 'All',
    orderType: 'All',
    customer: 'All',
    division: 'All',
    user: 'All',
    dateStart: '',
    dateEnd: '',
  });

  const [currentPage, setCurrentPage] = useState(1);
  const [visibleRowLimit, setVisibleRowLimit] = useState(INITIAL_VISIBLE_ROWS);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingOrder, setEditingOrder] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const [isGeneratingDocs, setIsGeneratingDocs] = useState(false);

  const searchInputRef = useRef(null);
  const tableScrollRef = useRef(null);
  const loadMoreSentinelRef = useRef(null);
  const userChangedStatusRef = useRef(false);
  const fallbackAppliedRef = useRef(false);

  const canReleaseOrder =
    ['super_user', 'super_admin', 'admin'].includes(currentUser?.role) ||
    currentUser?.portal === 'admin' ||
    currentUser?.releasePendingOrders === true;
  const canViewCosts =
    currentUser?.showCostsInCp === true ||
    ['admin', 'super_admin'].includes(currentUser?.role);

  // O(1) Division & Inventory lookup Maps
  const divisionsById = useMemo(() => {
    const map = new Map();
    divisionsData.forEach((d) => {
      if (d?._id) map.set(String(d._id), d);
    });
    return map;
  }, [divisionsData]);

  const inventoryBySku = useMemo(() => {
    const map = new Map();
    inventoryData.forEach((inv) => {
      [inv?.sku, inv?.corporateSku, inv?.productCode].forEach((code) => {
        const norm = String(code || '').trim().toLowerCase();
        if (norm && !map.has(norm)) map.set(norm, inv);
      });
    });
    return map;
  }, [inventoryData]);

  const thomasDamboCustomer = useMemo(() => {
    const envId = import.meta.env.VITE_THOMAS_DAMBO_CUSTOMER_ID;
    if (envId) {
      const byId = customersData.find((c) => String(c._id) === String(envId));
      if (byId) return byId;
    }
    return (
      customersData.find((c) =>
        String(c.customerName || '').toLowerCase().includes('thomas dambo'),
      ) || { _id: envId || 'thomas_dambo_woo', customerName: 'Thomas Dambo' }
    );
  }, [customersData]);

  const thomasDamboDivision = useMemo(() => {
    const envDivId = import.meta.env.VITE_THOMAS_DAMBO_DIVISION_ID;
    if (envDivId && divisionsById.has(String(envDivId))) {
      return divisionsById.get(String(envDivId));
    }
    const custId = thomasDamboCustomer?._id;
    return (
      divisionsData.find(
        (d) =>
          String(d.customer?._id || d.customer) === String(custId) &&
          String(d.divisionName || '').toLowerCase().includes('woo'),
      ) ||
      divisionsData.find(
        (d) => String(d.customer?._id || d.customer) === String(custId),
      ) ||
      divisionsData.find((d) =>
        String(d.divisionName || '').toLowerCase().includes('thomas dambo'),
      ) || {
        _id: envDivId || 'thomas_dambo_woo_div',
        divisionName: 'WooCommerce',
        tagName: '',
      }
    );
  }, [divisionsData, divisionsById, thomasDamboCustomer]);

  // Full store backfill helper (imports ALL unimported store orders including TD-1200 backorders)
  const triggerStoreBackfill = useCallback(
    async ({ force = false, silent = false } = {}) => {
      const resolvedDivisionId = thomasDamboDivision?._id;
      const resolvedTagName = String(thomasDamboDivision?.tagName || '').trim();
      const payload = {
        force,
        ...(isMongoObjectId(resolvedDivisionId)
          ? { divisionId: resolvedDivisionId }
          : {}),
        ...(resolvedTagName ? { tagName: resolvedTagName } : {}),
      };

      const res = await api.post(
        `/shipstation/stores/${encodeURIComponent(THOMAS_DAMBO_WOO_STORE_ID)}/import-all`,
        payload,
      );
      const data = res.data?.data || {};
      const createdCount = Number(data.createdCount || 0);

      if (createdCount > 0) {
        dispatch(invalidateShipStationShipmentCache());
        dispatch(invalidateShipStationStoreShipmentsCache());
        dispatch(fetchOrders({}));
        dispatch(fetchInventory());
        if (!silent) {
          toast.success(
            `Imported ${createdCount} WooCommerce ${
              createdCount === 1 ? 'order' : 'orders'
            } into COBRA.`,
          );
        }
      } else if (!silent) {
        toast.info('All WooCommerce store orders are already synced with COBRA.');
      }

      return data;
    },
    [thomasDamboDivision, dispatch],
  );

  // --- 1. Progressive SWR Data Bootstrap (Fetches ALL statuses including backorders) ---
  useEffect(() => {
    let isMounted = true;

    dispatch(fetchOrders({}));

    dispatch(syncShipStationOrders())
      .unwrap()
      .then((res) => {
        if (isMounted && (res?.syncedCount || 0) > 0) {
          dispatch(fetchOrders({}));
        }
      })
      .catch(() => null);

    dispatch(fetchNetSuiteRecords({ recordType: 'orders', forceRefresh: false }));

    dispatch(
      fetchShipStationShipmentsByStore({
        storeId: THOMAS_DAMBO_WOO_STORE_ID,
        params: { slim: true, fetchAll: true },
      }),
    );

    if (Date.now() - lastAutoWooBackfillAt > AUTO_BACKFILL_COOLDOWN_MS) {
      lastAutoWooBackfillAt = Date.now();
      api
        .post(
          `/shipstation/stores/${encodeURIComponent(THOMAS_DAMBO_WOO_STORE_ID)}/import-all`,
          { force: false },
        )
        .then((res) => {
          const createdCount = Number(res.data?.data?.createdCount || 0);
          if (isMounted && createdCount > 0) {
            dispatch(invalidateShipStationStoreShipmentsCache());
            dispatch(fetchOrders({}));
            dispatch(fetchInventory());
            toast.success(
              `Synced ${createdCount} new WooCommerce ${
                createdCount === 1 ? 'order' : 'orders'
              } into COBRA.`,
            );
          }
        })
        .catch(() => null);
    }

    if (customersData.length === 0) dispatch(fetchCustomers());
    if (divisionsData.length === 0) dispatch(fetchDivisions());
    if (inventoryStatus === 'idle') dispatch(fetchInventory());

    return () => {
      isMounted = false;
    };
  }, [dispatch]);

  // Keyboard shortcuts: `/` focuses search, `Esc` clears modals or selection
  useEffect(() => {
    const handleKeyDown = (e) => {
      const tag = e.target?.tagName?.toLowerCase();
      const isInputFocused =
        tag === 'input' || tag === 'textarea' || tag === 'select';

      if (
        e.key === '/' &&
        !isInputFocused &&
        !isEditModalOpen &&
        !isPrintModalOpen
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape') {
        if (isEditModalOpen && !isSubmitting) setIsEditModalOpen(false);
        else if (isPrintModalOpen && !isGeneratingDocs)
          setIsPrintModalOpen(false);
        else if (selectedOrders.length > 0) setSelectedOrders([]);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isEditModalOpen,
    isSubmitting,
    isPrintModalOpen,
    isGeneratingDocs,
    selectedOrders.length,
  ]);

  useEffect(() => {
    document.body.style.overflow =
      isEditModalOpen || isPrintModalOpen ? 'hidden' : 'unset';
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isEditModalOpen, isPrintModalOpen]);

  // --- 2. Unified, Deduplicated, Pre-Indexed Order Dataset ---
  const ordersData = useMemo(() => {
    const importedNsLegacyNumbers = new Set();
    const importedWooLegacyNumbers = new Set();
    const importedShipStationIds = new Set();

    cobraOrders.forEach((o) => {
      const src = getOrderSourceKey(o);
      const legacy = normalizeOrderRef(o.legacyNumber);
      if (legacy) {
        if (src === 'NETSUITE') importedNsLegacyNumbers.add(legacy);
        else if (src === 'WOOCOMMERCE') importedWooLegacyNumbers.add(legacy);
      }
      const ssId = String(o.shipstationDetails?.orderId || '').trim().toLowerCase();
      if (ssId) importedShipStationIds.add(ssId);
    });

    const mappedNsOrders = rawNsOrders
      .filter(
        (ns) => !importedNsLegacyNumbers.has(normalizeOrderRef(ns.tranid)),
      )
      .map((ns) => {
        const isTransfer = ns.recordtype === 'transferorder';
        const rawStatus = (ns.status_name || '').toLowerCase();
        let cobraStatus = 'New';
        if (rawStatus.includes('pending')) cobraStatus = 'New';
        if (rawStatus.includes('picked')) cobraStatus = 'Picked';
        if (rawStatus.includes('shipped')) cobraStatus = 'Shipped';
        if (rawStatus.includes('billed') || rawStatus.includes('closed'))
          cobraStatus = 'Billed';

        let nsShopperName = ns.entity_name || ns.email || 'NetSuite Shopper';
        if (String(ns.employee) === '129856') nsShopperName = 'Leah Mockridge';
        else if (String(ns.employee) === '72236') nsShopperName = 'Ryan Smith';

        return {
          _id: ns.id,
          isNetSuite: true,
          orderSource: 'NETSUITE',
          orderNumber: '',
          legacyNumber: ns.tranid,
          orderType: isTransfer ? 'TRANSFER' : 'WEBORD',
          status: cobraStatus,
          createdAt: ns.createddate,
          totalAmount: 0,
          customer: { _id: '6a85c4d6f9743a6adff9cac3', customerName: 'Gateway' },
          division: { _id: '6a970ae2a05720738c1318ab', divisionName: 'Corporate' },
          user: { name: nsShopperName },
          shippingAddress: {
            recipientName: ns.entity_name || 'N/A',
            city: '',
            state: '',
          },
        };
      });

    const mappedWooOrders = rawWooShipments
      .filter((sh) => {
        const ssId = String(sh.shipment_id || sh.shipmentId || '')
          .trim()
          .toLowerCase();
        const wooOrderNo = normalizeOrderRef(
          sh.shipment_number || sh.external_shipment_id || sh.shipment_id || '',
        );

        if (ssId && importedShipStationIds.has(ssId)) return false;
        if (wooOrderNo && importedWooLegacyNumbers.has(wooOrderNo)) return false;
        return Boolean(ssId);
      })
      .map((sh) => {
        const ssId = sh.shipment_id || sh.shipmentId;
        const wooOrderNo = String(
          sh.shipment_number || sh.external_shipment_id || ssId,
        ).trim();
        const rawStatus = String(
          sh.shipment_status || sh.shipmentStatus || 'pending',
        ).toLowerCase();

        let cobraStatus = 'New';
        if (rawStatus === 'cancelled' || rawStatus === 'canceled') cobraStatus = 'Cancelled';
        else if (rawStatus === 'delivered') cobraStatus = 'Delivered';
        else if (rawStatus === 'label_purchased' || rawStatus === 'shipped')
          cobraStatus = 'Shipped';
        else if (rawStatus === 'on_hold' || rawStatus === 'hold') cobraStatus = 'Hold';

        const shipTo = sh.ship_to || {};
        const recipientName =
          shipTo.name || shipTo.company_name || 'WooCommerce Shopper';

        return {
          _id: ssId,
          isShipStationWoo: true,
          shipStationShipmentId: ssId,
          orderSource: 'WOOCOMMERCE',
          orderNumber: '',
          legacyNumber: wooOrderNo,
          orderType: 'WEBORD',
          status: cobraStatus,
          createdAt: sh.created_at || sh.ship_date || new Date().toISOString(),
          totalAmount: 0,
          subtotal: 0,
          customer: {
            _id: thomasDamboCustomer._id,
            customerName: thomasDamboCustomer.customerName,
          },
          division: {
            _id: thomasDamboDivision._id,
            divisionName: thomasDamboDivision.divisionName,
            divisionCode: thomasDamboDivision.divisionCode || '',
            tagName: thomasDamboDivision.tagName || '',
          },
          user: { name: recipientName, email: shipTo.email || '' },
          shippingAddress: {
            recipientName,
            companyName: shipTo.company_name || '',
            email: shipTo.email || '',
            phone: shipTo.phone || '',
            line1: shipTo.address_line1 || '',
            line2: shipTo.address_line2 || '',
            city: shipTo.city_locality || '',
            state: shipTo.state_province || '',
            zip: shipTo.postal_code || '',
            country: shipTo.country_code || 'US',
          },
          shippingDetails: {
            carrierType: sh.carrier_code || '',
            serviceCode: sh.service_code || '',
            trackingNumber: '',
            shippingCost: 0,
          },
          items: Array.isArray(sh.items)
            ? sh.items.map((item) => ({
                sku: item.sku || 'UNKNOWN',
                name: item.name || 'WooCommerce Item',
                quantity: Number(item.quantity) || 1,
              }))
            : [],
        };
      });

    const combined = [...cobraOrders, ...mappedNsOrders, ...mappedWooOrders];
    combined.sort(
      (a, b) =>
        new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime(),
    );
    return combined;
  }, [
    cobraOrders,
    rawNsOrders,
    rawWooShipments,
    thomasDamboCustomer,
    thomasDamboDivision,
  ]);

  const unimportedWooOrders = useMemo(
    () =>
      ordersData.filter(
        (o) => o.isShipStationWoo && o.status !== 'Cancelled',
      ),
    [ordersData],
  );

  const indexedOrders = useMemo(() => {
    return ordersData.map((order) => {
      const customerId = String(order.customer?._id || order.customer || '');
      const divisionId = String(order.division?._id || order.division || '');
      const divisionObj = divisionsById.get(divisionId);
      const divisionName =
        divisionObj?.divisionName ||
        order.division?.divisionName ||
        'Unassigned Branch';
      const divisionTag = divisionObj?.tagName || order.division?.tagName || '';
      const orderType = order.orderType || 'WEBORD';
      const orderSource = getOrderSourceKey(order);
      const exactStatus = order.status || 'New';
      const isBackorder = isWooBackorder(order);
      const effectiveStatus = isBackorder ? 'Backorder' : exactStatus;
      const shopperKey = getOrderShopperKey(order);
      const shopperLabel = getOrderShopperLabel(order);
      const localDateKey = getLocalDateKey(order.createdAt);

      const searchBlob = [
        order.customer?.customerName,
        divisionName,
        divisionTag,
        order.orderNumber,
        order.legacyNumber,
        order.shippingAddress?.recipientName,
        order.shippingAddress?.companyName,
        order.shippingAddress?.email,
        order.user?.name,
        order.user?.firstName,
        order.user?.email,
        order.shippingDetails?.trackingNumber,
        orderType,
        orderSource,
        isBackorder ? 'backorder' : '',
        ...(Array.isArray(order.items) ? order.items.map((i) => i.sku) : []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      return {
        order,
        customerId,
        divisionId,
        divisionName,
        divisionTag,
        orderType,
        orderSource,
        exactStatus,
        effectiveStatus,
        isBackorder,
        shopperKey,
        shopperLabel,
        localDateKey,
        searchBlob,
        hasDbId: hasDatabaseOrderId(order),
      };
    });
  }, [ordersData, divisionsById]);

  const isColdLoading = ordersStatus === 'loading' && cobraOrders.length === 0;
  const isExternalSyncing =
    nsStatus === 'loading' ||
    storeShipmentsStatus === 'loading' ||
    syncOrdersStatus === 'loading';

  // Glitch-free initial fallback only when all sources settle and user hasn't picked a status
  useEffect(() => {
    const allSettled =
      ordersStatus !== 'loading' &&
      ordersStatus !== 'idle' &&
      nsStatus !== 'loading' &&
      storeShipmentsStatus !== 'loading';

    if (allSettled && !userChangedStatusRef.current && !fallbackAppliedRef.current) {
      fallbackAppliedRef.current = true;
      const hasNew = indexedOrders.some((x) => x.effectiveStatus === 'New');
      if (!hasNew) {
        const hasPending = indexedOrders.some((x) => x.effectiveStatus === 'Pending');
        const hasBackorder = indexedOrders.some((x) => x.effectiveStatus === 'Backorder');
        setFilters((prev) => ({
          ...prev,
          status: hasPending ? 'Pending' : hasBackorder ? 'Backorder' : 'All',
        }));
      }
    }
  }, [ordersStatus, nsStatus, storeShipmentsStatus, indexedOrders]);

  useEffect(() => {
    setCurrentPage(1);
    setVisibleRowLimit(INITIAL_VISIBLE_ROWS);
    setSelectedOrders([]);
  }, [deferredSearch, filters]);

  useEffect(() => {
    setVisibleRowLimit(INITIAL_VISIBLE_ROWS);
    if (tableScrollRef.current) {
      tableScrollRef.current.scrollTop = 0;
    }
  }, [currentPage]);

  // --- 3. Single-Pass Aggregation (KPIs + Sidebar Counts + Source Counts + Filtered Rows) ---
  const { kpiStats, statusCounts, sourceCounts, filteredItems } = useMemo(() => {
    const queryLower = deferredSearch.trim().toLowerCase();

    const kpi = { total: indexedOrders.length, awaiting: 0, picked: 0, shipped: 0 };
    const sCounts = {
      All: 0,
      New: 0,
      Pending: 0,
      Backorder: 0,
      Picked: 0,
      Shipped: 0,
      Hold: 0,
      Cancelled: 0,
      Delivered: 0,
      Billed: 0,
    };
    const srcCounts = { All: 0, COBRA: 0, NETSUITE: 0, WOOCOMMERCE: 0 };
    const matched = [];

    for (let i = 0; i < indexedOrders.length; i += 1) {
      const item = indexedOrders[i];
      const { effectiveStatus, orderSource, hasDbId } = item;

      if (
        effectiveStatus === 'New' ||
        effectiveStatus === 'Pending' ||
        effectiveStatus === 'Backorder'
      ) {
        kpi.awaiting += 1;
      } else if (effectiveStatus === 'Picked') {
        kpi.picked += 1;
      } else if (
        effectiveStatus === 'Shipped' ||
        effectiveStatus === 'Delivered' ||
        (effectiveStatus === 'Billed' && hasDbId)
      ) {
        kpi.shipped += 1;
      }

      if (queryLower && !item.searchBlob.includes(queryLower)) continue;
      if (filters.orderType !== 'All' && item.orderType !== filters.orderType)
        continue;
      if (
        filters.customer !== 'All' &&
        item.customerId !== String(filters.customer)
      )
        continue;
      if (
        filters.division !== 'All' &&
        item.divisionId !== String(filters.division)
      )
        continue;
      if (filters.user !== 'All' && item.shopperKey !== String(filters.user))
        continue;
      if (
        filters.dateStart &&
        (!item.localDateKey || item.localDateKey < filters.dateStart)
      )
        continue;
      if (
        filters.dateEnd &&
        (!item.localDateKey || item.localDateKey > filters.dateEnd)
      )
        continue;

      const matchesSource =
        filters.orderSource === 'All' || orderSource === filters.orderSource;
      const matchesStatus =
        filters.status === 'All' ||
        (effectiveStatus === filters.status &&
          (filters.status !== 'Billed' || hasDbId));

      if (matchesSource) {
        sCounts.All += 1;
        if (effectiveStatus === 'Billed') {
          if (hasDbId) sCounts.Billed += 1;
        } else if (sCounts[effectiveStatus] !== undefined) {
          sCounts[effectiveStatus] += 1;
        }
      }

      if (matchesStatus) {
        srcCounts.All += 1;
        if (srcCounts[orderSource] !== undefined) {
          srcCounts[orderSource] += 1;
        }
      }

      if (matchesSource && matchesStatus) {
        matched.push(item);
      }
    }

    return {
      kpiStats: kpi,
      statusCounts: sCounts,
      sourceCounts: srcCounts,
      filteredItems: matched,
    };
  }, [indexedOrders, deferredSearch, filters]);

  const availableDivisions = useMemo(() => {
    if (filters.customer === 'All') return divisionsData;
    return divisionsData.filter(
      (d) => String(d.customer?._id || d.customer) === String(filters.customer),
    );
  }, [divisionsData, filters.customer]);

  const uniqueShoppers = useMemo(() => {
    const map = new Map();
    indexedOrders.forEach((item) => {
      if (
        filters.orderSource !== 'All' &&
        item.orderSource !== filters.orderSource
      )
        return;
      if (
        filters.customer !== 'All' &&
        item.customerId !== String(filters.customer)
      )
        return;
      if (
        filters.division !== 'All' &&
        item.divisionId !== String(filters.division)
      )
        return;

      if (item.shopperKey && item.shopperLabel && !map.has(item.shopperKey)) {
        map.set(item.shopperKey, { id: item.shopperKey, name: item.shopperLabel });
      }
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [indexedOrders, filters.orderSource, filters.customer, filters.division]);

  // --- Pagination + Progressive Lazy Row Hydration ---
  const totalPages = Math.ceil(filteredItems.length / ITEMS_PER_PAGE);
  const paginatedItems = useMemo(() => {
    const startIndex = (currentPage - 1) * ITEMS_PER_PAGE;
    return filteredItems.slice(startIndex, startIndex + ITEMS_PER_PAGE);
  }, [filteredItems, currentPage]);

  const visibleItems = useMemo(
    () => paginatedItems.slice(0, visibleRowLimit),
    [paginatedItems, visibleRowLimit],
  );
  const hasMoreRowsOnPage = visibleItems.length < paginatedItems.length;

  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    const scrollRoot = tableScrollRef.current;
    if (!sentinel || !hasMoreRowsOnPage) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisibleRowLimit((prev) =>
            Math.min(prev + ROW_BATCH_STEP, paginatedItems.length),
          );
        }
      },
      { root: scrollRoot, rootMargin: '200px' },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMoreRowsOnPage, paginatedItems.length]);

  const selectedOrderSet = useMemo(
    () => new Set(selectedOrders),
    [selectedOrders],
  );

  const isAllPageSelected =
    paginatedItems.length > 0 &&
    paginatedItems.every((item) => selectedOrderSet.has(item.order._id));

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (searchQuery.trim()) count++;
    if (filters.status !== 'All') count++;
    if (filters.orderSource !== 'All') count++;
    if (filters.orderType !== 'All') count++;
    if (filters.customer !== 'All') count++;
    if (filters.division !== 'All') count++;
    if (filters.user !== 'All') count++;
    if (filters.dateStart || filters.dateEnd) count++;
    return count;
  }, [searchQuery, filters]);

  // --- Stable Callbacks ---
  const handleStatusChange = useCallback((newStatus) => {
    userChangedStatusRef.current = true;
    setFilters((prev) => ({ ...prev, status: newStatus }));
  }, []);

  const handleSourceChange = useCallback((sourceId) => {
    setFilters((prev) => ({
      ...prev,
      orderSource: sourceId,
      user: 'All',
    }));
  }, []);

  const handleCustomerChange = useCallback((e) => {
    setFilters((prev) => ({
      ...prev,
      customer: e.target.value,
      division: 'All',
      user: 'All',
    }));
  }, []);

  const handleDivisionChange = useCallback((e) => {
    setFilters((prev) => ({
      ...prev,
      division: e.target.value,
      user: 'All',
    }));
  }, []);

  const clearAllFilters = useCallback(() => {
    userChangedStatusRef.current = true;
    setSearchQuery('');
    setFilters({
      status: 'All',
      orderSource: 'All',
      orderType: 'All',
      customer: 'All',
      division: 'All',
      user: 'All',
      dateStart: '',
      dateEnd: '',
    });
  }, []);

  const toggleSelect = useCallback((id) => {
    setSelectedOrders((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id],
    );
  }, []);

  const handleSelectAll = useCallback(() => {
    if (isAllPageSelected) {
      const pageIds = new Set(paginatedItems.map((i) => i.order._id));
      setSelectedOrders((prev) => prev.filter((id) => !pageIds.has(id)));
    } else {
      setSelectedOrders((prev) => {
        const merged = new Set(prev);
        paginatedItems.forEach((i) => merged.add(i.order._id));
        return Array.from(merged);
      });
    }
  }, [isAllPageSelected, paginatedItems]);

  const handleImportAllWooOrders = async () => {
    if (isBulkImportingWoo) return;
    setIsBulkImportingWoo(true);
    try {
      await triggerStoreBackfill({ force: true, silent: false });
      await dispatch(
        fetchShipStationShipmentsByStore({
          storeId: THOMAS_DAMBO_WOO_STORE_ID,
          params: { slim: true, fetchAll: true },
          forceRefresh: true,
        }),
      );
    } catch (err) {
      if (err?.response?.status === 404 && unimportedWooOrders.length > 0) {
        let importedCount = 0;
        const resolvedDivisionId = thomasDamboDivision?._id;
        const resolvedTagName = String(thomasDamboDivision?.tagName || '').trim();
        const importPayload = {
          ...(isMongoObjectId(resolvedDivisionId)
            ? { divisionId: resolvedDivisionId }
            : {}),
          ...(resolvedTagName ? { tagName: resolvedTagName } : {}),
        };

        for (const order of unimportedWooOrders) {
          const sid = order.shipStationShipmentId || order._id;
          try {
            const singleRes = await api.post(
              `/shipstation/shipments/${encodeURIComponent(sid)}/import`,
              importPayload,
            );
            if (singleRes.data?.data?.status === 'created') importedCount += 1;
          } catch {
            // Continue importing remaining orders
          }
        }

        dispatch(invalidateShipStationShipmentCache());
        dispatch(invalidateShipStationStoreShipmentsCache());
        dispatch(fetchOrders({}));
        dispatch(fetchInventory());
        toast.success(
          importedCount > 0
            ? `Imported ${importedCount} WooCommerce ${
                importedCount === 1 ? 'order' : 'orders'
              } into COBRA.`
            : 'No new WooCommerce orders to import.',
        );
      } else {
        toast.error(
          err?.response?.data?.message || 'Failed to import WooCommerce store orders.',
        );
      }
    } finally {
      setIsBulkImportingWoo(false);
    }
  };

  const handleRefreshOrders = async () => {
    setIsRefreshing(true);
    try {
      const [syncResult, backfillResult] = await Promise.all([
        dispatch(syncShipStationOrders({ force: true }))
          .unwrap()
          .catch(() => null),
        triggerStoreBackfill({ force: true, silent: true }).catch(() => null),
      ]);

      await Promise.allSettled([
        dispatch(fetchOrders({})).unwrap(),
        dispatch(
          fetchNetSuiteRecords({ recordType: 'orders', forceRefresh: true }),
        ).unwrap(),
        dispatch(
          fetchShipStationShipmentsByStore({
            storeId: THOMAS_DAMBO_WOO_STORE_ID,
            params: { slim: true, fetchAll: true },
            forceRefresh: true,
          }),
        ).unwrap(),
      ]);

      const updatedCount = Number(syncResult?.syncedCount || 0);
      const importedCount = Number(backfillResult?.createdCount || 0);

      const summaryParts = [];
      if (importedCount > 0) summaryParts.push(`${importedCount} imported from WooCommerce`);
      if (updatedCount > 0) summaryParts.push(`${updatedCount} updated from ShipStation`);

      toast.success(
        summaryParts.length > 0
          ? `Orders synced (${summaryParts.join(', ')}).`
          : 'Orders synced.',
      );
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleImportWooOrder = useCallback(
    async (order) => {
      const shipmentId = order.shipStationShipmentId || order._id;
      if (!shipmentId || importingShipmentId) return;

      const resolvedDivisionId = order.division?._id || thomasDamboDivision?._id;
      const divisionObj = divisionsById.get(String(resolvedDivisionId));
      const resolvedTagName = String(
        divisionObj?.tagName ||
          order.division?.tagName ||
          thomasDamboDivision?.tagName ||
          '',
      ).trim();

      const importPayload = {
        ...(isMongoObjectId(resolvedDivisionId)
          ? { divisionId: resolvedDivisionId }
          : {}),
        ...(resolvedTagName ? { tagName: resolvedTagName } : {}),
      };

      setImportingShipmentId(shipmentId);
      try {
        const importPromise = api
          .post(
            `/shipstation/shipments/${encodeURIComponent(shipmentId)}/import`,
            importPayload,
          )
          .then((res) => res.data?.data);

        toast.promise(importPromise, {
          loading: `Importing WooCommerce order ${order.legacyNumber}...`,
          success: (data) => {
            const tagSuffix = data?.appliedDivisionTag
              ? ` • Tag: ${data.appliedDivisionTag}`
              : '';
            return data?.status === 'duplicate'
              ? `Order already in COBRA (${data.orderNumber})${tagSuffix}. Opening...`
              : `Imported as ${data?.orderNumber || 'COBRA order'}${tagSuffix}!`;
          },
          error: (err) =>
            err?.response?.data?.message || 'Failed to import WooCommerce order.',
        });

        const result = await importPromise;
        dispatch(invalidateShipStationShipmentCache());
        dispatch(invalidateShipStationStoreShipmentsCache());
        dispatch(fetchOrders({}));
        dispatch(fetchInventory());

        if (result?.orderId) {
          navigate(`/orders/${result.orderId}`);
        }
      } catch (err) {
        console.error('WooCommerce import failed:', err);
      } finally {
        setImportingShipmentId(null);
      }
    },
    [importingShipmentId, thomasDamboDivision, divisionsById, dispatch, navigate],
  );

  const handleRowClick = useCallback(
    (order) => {
      if (order.isNetSuite) {
        navigate(`/netsuite/orders/${order._id}`);
      } else if (order.isShipStationWoo) {
        handleImportWooOrder(order);
      } else {
        navigate(`/orders/${order._id}`);
      }
    },
    [navigate, handleImportWooOrder],
  );

  const openQuickEdit = useCallback((order) => {
    setEditingOrder({
      _id: order._id,
      orderNumber: order.orderNumber,
      status: order.status || 'New',
      notes: order.notes || '',
      orderType: order.orderType || 'WEBORD',
    });
    setIsEditModalOpen(true);
  }, []);

  const handleFullEdit = useCallback(
    (orderId) => navigate(`/orders/edit/${orderId}`),
    [navigate],
  );

  const handleProcessNetSuite = useCallback(
    (orderId) => navigate(`/netsuite/orders/${orderId}`),
    [navigate],
  );

  const handleReleaseOrder = useCallback(
    async (orderId) => {
      setIsReleasing(orderId);
      try {
        await dispatch(
          updateOrder({
            id: orderId,
            updateData: { status: 'New', qtyLimitExceeds: false },
          }),
        ).unwrap();
        toast.success('Order released successfully.');
        dispatch(fetchOrders({}));
      } catch (err) {
        toast.error('Failed to release order: ' + (err.message || err));
      } finally {
        setIsReleasing(null);
      }
    },
    [dispatch],
  );

  const handleDeleteOrder = useCallback(
    async (id, orderNumber) => {
      const isConfirmed = await confirm({
        title: 'Delete Order?',
        message: `Are you sure you want to permanently delete order ${orderNumber}? This action cannot be undone.`,
        confirmText: 'Delete Order',
        cancelText: 'Cancel',
        variant: 'danger',
      });

      if (isConfirmed) {
        try {
          const actionPromise = dispatch(deleteOrder(id)).unwrap();
          toast.promise(actionPromise, {
            loading: 'Deleting order...',
            success: 'Order successfully deleted and stock adjusted.',
            error: 'Failed to delete order.',
          });
          await actionPromise;
          dispatch(fetchOrders({}));
          dispatch(fetchInventory());
        } catch (err) {
          toast.error(`Failed to delete order: ${err.message || 'Unknown error'}`);
        }
      }
    },
    [confirm, dispatch],
  );

  const submitQuickEdit = async (e) => {
    e.preventDefault();
    setIsSubmitting(true);
    try {
      const originalOrder = ordersData.find((o) => o._id === editingOrder._id);
      const isChangingToCancelled =
        editingOrder.status === 'Cancelled' &&
        originalOrder?.status !== 'Cancelled';

      const actionPromise = dispatch(
        updateOrder({
          id: editingOrder._id,
          updateData: {
            status: editingOrder.status,
            notes: editingOrder.notes,
            orderType: editingOrder.orderType,
          },
        }),
      ).unwrap();

      toast.promise(actionPromise, {
        loading: 'Updating order...',
        success: isChangingToCancelled
          ? 'Order cancelled. Items returned to stock.'
          : 'Order status updated successfully.',
        error: 'Failed to update order.',
      });

      await actionPromise;
      dispatch(fetchOrders({}));
      if (isChangingToCancelled) dispatch(fetchInventory());

      setIsEditModalOpen(false);
      setEditingOrder(null);
    } catch (err) {
      console.error(err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleBulkExport = () => {
    const targetOrders =
      selectedOrders.length > 0
        ? ordersData.filter((o) => selectedOrderSet.has(o._id))
        : filteredItems.map((i) => i.order);

    if (targetOrders.length === 0) {
      return toast.warning('No orders to export.');
    }

    const escapeCsv = (val) => {
      const str = String(val ?? '');
      return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
    };

    try {
      const headers = [
        'Order Number', 'Legacy Ref', 'Order Source', 'Date', 'Status', 'Customer/Brand',
        'Division', 'Shopper Email', 'Recipient Name', 'Recipient Company', 'Address',
        'City', 'State', 'Zip', 'Country', 'Carrier', 'Service', 'Tracking',
        'Item Quantity', 'Subtotal', 'Shipping Cost', 'Processing Fees', 'Total Amount',
      ];
      const csvRows = targetOrders.map((o) => {
        const itemQtyCount = o.items
          ? o.items.reduce((sum, i) => sum + (Number(i.quantity) || 0), 0)
          : 0;
        const orderSource = getOrderSourceKey(o);
        const exportStatus = isWooBackorder(o) ? 'Backorder' : o.status || '';
        return [
          o.orderNumber || '',
          o.legacyNumber || '',
          orderSource,
          o.createdAt ? new Date(o.createdAt).toLocaleDateString('en-US') : '',
          exportStatus,
          o.customer?.customerName || '',
          o.division?.divisionName || '',
          o.user?.email || '',
          o.shippingAddress?.recipientName || '',
          o.shippingAddress?.companyName || '',
          `${o.shippingAddress?.line1 || ''} ${o.shippingAddress?.line2 || ''}`.trim(),
          o.shippingAddress?.city || '',
          o.shippingAddress?.state || '',
          o.shippingAddress?.zip || '',
          o.shippingAddress?.country || '',
          o.shippingDetails?.carrierType || '',
          o.shippingDetails?.serviceCode || '',
          o.shippingDetails?.trackingNumber || '',
          itemQtyCount,
          (o.subtotal || 0).toFixed(2),
          (o.shippingDetails?.shippingCost || 0).toFixed(2),
          (o.processingFees?.totalProcessingFee || 0).toFixed(2),
          (o.totalAmount || 0).toFixed(2),
        ].map(escapeCsv);
      });

      const csvContent = [
        headers.join(','),
        ...csvRows.map((row) => row.join(',')),
      ].join('\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute(
        'download',
        `Orders_Export_${new Date().toISOString().split('T')[0]}.csv`,
      );
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      toast.success(`Exported ${targetOrders.length} orders to CSV.`);
    } catch {
      toast.error('Failed to generate CSV spreadsheet.');
    }
  };

  // Lazy-loads jsPDF + jspdf-autotable (~300KB) ONLY when user prints
  const handleBulkPrintAndFulfill = async () => {
    setIsGeneratingDocs(true);
    try {
      const [jsPDFMod, autoTableMod] = await Promise.all([
        import('jspdf'),
        import('jspdf-autotable'),
      ]);
      const jsPDF = jsPDFMod.default || jsPDFMod.jsPDF;
      const autoTable = autoTableMod.default || autoTableMod;

      const selectedOrderObjects = ordersData.filter((o) =>
        selectedOrderSet.has(o._id),
      );
      const doc = new jsPDF();

      doc.setFontSize(18);
      doc.setTextColor(15, 23, 42);
      doc.setFont('helvetica', 'bold');
      doc.text('MASTER PICKING LIST', 14, 20);

      doc.setLineWidth(0.5);
      doc.setDrawColor(0, 0, 0);
      doc.line(14, 22, 196, 22);

      doc.setFontSize(10);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(50, 50, 50);
      doc.text(`Orders Count: ${selectedOrderObjects.length}`, 14, 28);
      doc.text(
        `Date Printed: ${new Date().toLocaleDateString('en-GB', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        })}`,
        14,
        33,
      );

      const itemMap = {};
      selectedOrderObjects.forEach((order) => {
        order.items?.forEach((item) => {
          if (!itemMap[item.sku]) {
            const invItem = inventoryBySku.get(
              String(item.sku || '').trim().toLowerCase(),
            );
            let locationStr = '';
            if (
              invItem?.locations &&
              Array.isArray(invItem.locations) &&
              invItem.locations.length > 0
            ) {
              locationStr = invItem.locations
                .map((loc) =>
                  typeof loc === 'object'
                    ? loc.designation || loc.name || ''
                    : String(loc),
                )
                .filter(Boolean)
                .join(', ');
            }
            if (!locationStr && invItem?.location) {
              locationStr =
                typeof invItem.location === 'object'
                  ? invItem.location.designation || invItem.location.name || ''
                  : String(invItem.location);
            }
            itemMap[item.sku] = {
              name: item.name,
              sku: item.sku,
              qty: 0,
              location: locationStr || '',
            };
          }
          itemMap[item.sku].qty += Number(item.quantity || 0);
        });
      });

      const pickingRows = Object.values(itemMap).map((i) => [
        ' [    ] ',
        i.location,
        i.sku,
        i.name,
        i.qty.toString(),
      ]);

      autoTable(doc, {
        startY: 40,
        head: [['Picked', 'Location', 'SKU', 'Item Description', 'Total Qty Required']],
        body: pickingRows,
        theme: 'grid',
        headStyles: {
          fillColor: [240, 240, 240],
          textColor: 20,
          fontStyle: 'bold',
          lineWidth: 0.1,
        },
        columnStyles: {
          0: { cellWidth: 20, halign: 'center', fontStyle: 'bold' },
          1: { cellWidth: 30, halign: 'center' },
          4: { halign: 'center', fontStyle: 'bold' },
        },
        styles: { fontSize: 9, cellPadding: 4, textColor: 20, font: 'helvetica' },
      });

      selectedOrderObjects.forEach((order) => {
        doc.addPage();
        const customerName = order.customer?.customerName || 'Customer Order';
        const divisionName = order.division?.divisionName || 'custom division';
        const orderNo = order.orderNumber || order.legacyNumber || 'N/A';
        const orderDate = order.createdAt
          ? new Date(order.createdAt).toLocaleDateString('en-GB', {
              day: '2-digit',
              month: 'short',
              year: 'numeric',
            })
          : 'N/A';
        const shipVia =
          `${order.shippingDetails?.carrierType || ''} ${order.shippingDetails?.serviceCode || ''}`.trim() ||
          'UPS - Ground';
        const address = order.shippingAddress || {};
        const phone = address.phone || order.customer?.contactNumber || '';
        const notes = order.notes || '';

        doc.setFontSize(14);
        doc.setTextColor(0, 0, 0);
        doc.setFont('helvetica', 'bold');
        doc.text(`${customerName.toUpperCase()}\n${divisionName}`, 14, 20);

        const rightColKeyX = 160;
        const rightColValX = 162;
        let rightY = 20;

        doc.setFontSize(9);
        doc.setFont('helvetica', 'bold');
        doc.text('Order ID:', rightColKeyX, rightY, { align: 'right' });
        doc.setFont('helvetica', 'normal');
        doc.text(orderNo, rightColValX, rightY);
        rightY += 5;

        doc.setFont('helvetica', 'bold');
        doc.text('Order Type:', rightColKeyX, rightY, { align: 'right' });
        doc.setFont('helvetica', 'normal');
        doc.text(order.orderType || 'WEBORD', rightColValX, rightY);
        rightY += 5;

        doc.setFont('helvetica', 'bold');
        doc.text('Ordered:', rightColKeyX, rightY, { align: 'right' });
        doc.setFont('helvetica', 'normal');
        doc.text(orderDate, rightColValX, rightY);
        rightY += 5;

        doc.setFont('helvetica', 'bold');
        doc.text('Ship Via:', rightColKeyX, rightY, { align: 'right' });
        doc.setFont('helvetica', 'normal');
        doc.text(shipVia, rightColValX, rightY);

        const addressBlockY = 55;
        doc.setFontSize(10);

        doc.setFont('helvetica', 'bold');
        doc.text('SHIP FROM:', 14, addressBlockY);
        doc.setFont('helvetica', 'normal');
        doc.text('MI-KRO Industries', 40, addressBlockY + 5);
        doc.text('1509 RT 38, Unit 9', 40, addressBlockY + 10);
        doc.text('Hainesport, NJ 08036 US', 40, addressBlockY + 15);
        doc.text('Phone: 609-694-0521', 40, addressBlockY + 20);
        doc.text('Email: mike@mi-krologistics.com', 40, addressBlockY + 25);

        doc.setFont('helvetica', 'bold');
        doc.text('SHIP TO:', 110, addressBlockY);
        doc.setFont('helvetica', 'normal');

        let currentYOffset = addressBlockY;
        if (address.companyName) {
          doc.text(address.companyName, 130, currentYOffset);
          currentYOffset += 5;
          doc.text(`c/o ${address.recipientName || 'N/A'}`, 130, currentYOffset);
        } else {
          doc.text(address.recipientName || 'N/A', 130, currentYOffset);
        }

        currentYOffset += 5;
        doc.text(
          `${address.line1 || ''} ${address.line2 || ''}`.trim(),
          130,
          currentYOffset,
        );
        currentYOffset += 5;
        doc.text(
          `${address.city || ''}, ${address.state || ''} ${address.zip || ''}`.trim(),
          130,
          currentYOffset,
        );
        currentYOffset += 5;
        doc.text(address.country || 'US', 130, currentYOffset);

        if (phone) {
          currentYOffset += 5;
          doc.setFont('helvetica', 'bold');
          doc.text('Phone:', 110, currentYOffset);
          doc.setFont('helvetica', 'normal');
          doc.text(phone, 130, currentYOffset);
        }

        let commentsY = 95;
        doc.setFontSize(9);
        doc.setFont('helvetica', 'bold');
        doc.text('Comments:', 14, commentsY);

        if (notes) {
          doc.setFont('helvetica', 'normal');
          const splitNotes = doc.splitTextToSize(notes, 150);
          doc.text(splitNotes, 40, commentsY);
          commentsY += splitNotes.length * 5;
        } else {
          commentsY += 5;
        }

        const tableRows = (order.items || []).map((item) => {
          const qtyStr = (item.quantity || 0).toString();
          return [item.sku, item.name, ' ', qtyStr, ' '];
        });

        autoTable(doc, {
          startY: commentsY + 5,
          head: [
            [
              'Item Code / Lot(s) #',
              'Description',
              'Qty.\nPicked',
              'Qty.\nOrdered',
              'Qty.\nShipped',
            ],
          ],
          body: tableRows,
          theme: 'plain',
          headStyles: {
            fontStyle: 'bold',
            textColor: 0,
            halign: 'left',
            borderBottomColor: 0,
            borderBottomWidth: 0.5,
          },
          styles: { fontSize: 9, cellPadding: 3, textColor: 20, font: 'helvetica' },
          columnStyles: {
            0: { cellWidth: 45 },
            1: { cellWidth: 'auto' },
            2: { cellWidth: 20, halign: 'center' },
            3: { cellWidth: 20, halign: 'center' },
            4: { cellWidth: 20, halign: 'center' },
          },
          willDrawCell: function (data) {
            if (data.row.section === 'body') {
              doc.setDrawColor(200, 200, 200);
              doc.setLineWidth(0.1);
              doc.line(
                data.cell.x,
                data.cell.y + data.cell.height,
                data.cell.x + data.cell.width,
                data.cell.y + data.cell.height,
              );
            }
          },
        });

        const finalY = doc.lastAutoTable.finalY + 15;
        doc.setDrawColor(0);
        doc.setLineWidth(0.5);
        doc.rect(55, finalY, 100, 8);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.text('*** THANK YOU FOR YOUR ORDER! ***', 105, finalY + 5.5, {
          align: 'center',
        });

        doc.setLineWidth(1.5);
        doc.line(14, 280, 196, 280);
      });

      doc.autoPrint();
      const blobUrl = doc.output('bloburl');
      window.open(blobUrl, '_blank');

      const eligibleOrders = selectedOrderObjects.filter((order) => {
        const st = order.status || 'New';
        return (
          hasDatabaseOrderId(order) &&
          (st === 'New' || st === 'Pending' || st === 'Backorder')
        );
      });

      if (eligibleOrders.length > 0) {
        await Promise.all(
          eligibleOrders.map((order) =>
            dispatch(
              updateOrder({ id: order._id, updateData: { status: 'Picked' } }),
            ).unwrap(),
          ),
        );
      }

      dispatch(fetchOrders({}));
      toast.success(
        `Processed ${selectedOrderObjects.length} orders. Eligible COBRA orders marked Picked.`,
      );
      setSelectedOrders([]);
      setIsPrintModalOpen(false);
    } catch (error) {
      console.error(error);
      toast.error('Failed to generate documents or update orders.');
    } finally {
      setIsGeneratingDocs(false);
    }
  };

  const selectClass =
    'w-full min-w-0 pl-8 pr-7 py-2 rounded-xl border border-slate-200 bg-white/80 text-xs font-bold text-slate-700 outline-none cursor-pointer focus:border-brand-gold/60 focus:ring-2 focus:ring-brand-gold/20 transition-all appearance-none truncate';

  const dateInputClass =
    'w-full min-w-0 pl-8 pr-2.5 py-2 rounded-xl border border-slate-200 bg-white/80 text-xs font-bold text-slate-700 outline-none cursor-pointer focus:border-brand-gold/60 focus:ring-2 focus:ring-brand-gold/20 transition-all';

  const modalsPortal = (
    <>
      <AnimatePresence>
        {selectedOrders.length > 0 && !isPrintModalOpen && (
          <motion.div
            initial={{ opacity: 0, y: 50, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 50, scale: 0.95 }}
            className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[9000] bg-slate-900 text-white px-5 py-3.5 rounded-2xl shadow-2xl border border-slate-700 flex items-center gap-5 max-w-[95vw]"
          >
            <div className="flex items-center gap-3 shrink-0">
              <div className="bg-brand-gold text-slate-900 w-8 h-8 rounded-full flex items-center justify-center font-black text-xs shadow-inner">
                {selectedOrders.length}
              </div>
              <span className="text-[10px] font-black tracking-widest uppercase text-slate-300 hidden sm:inline">
                Orders Selected
              </span>
            </div>

            <div className="w-px h-7 bg-slate-700" />

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIsPrintModalOpen(true)}
                className="flex items-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all shadow-lg"
              >
                <Printer size={14} /> Print Slips &amp; Pick
              </button>
              <button
                type="button"
                onClick={handleBulkExport}
                className="flex items-center gap-2 px-4 py-2.5 bg-white/10 hover:bg-white/20 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all"
              >
                <FileText size={14} /> Export CSV
              </button>
              <button
                type="button"
                onClick={() => setSelectedOrders([])}
                className="p-2 text-slate-400 hover:text-white rounded-xl hover:bg-white/10 transition-colors"
                title="Clear selection (Esc)"
              >
                <X size={15} />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {isPrintModalOpen && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
              onClick={() => !isGeneratingDocs && setIsPrintModalOpen(false)}
            />
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="relative w-full max-w-md bg-white/95 backdrop-blur-xl border border-white/50 p-6 rounded-3xl shadow-2xl text-center"
            >
              <div className="w-16 h-16 bg-brand-gold/10 text-brand-gold rounded-full flex items-center justify-center mx-auto mb-4 border border-brand-gold/20">
                <CheckSquare size={32} />
              </div>
              <h2 className="text-xl font-black text-slate-900 tracking-tight mb-2">
                Process {selectedOrders.length} Orders
              </h2>
              <p className="text-sm font-medium text-slate-500 mb-6">
                This will generate a master picking list along with individual packing slips.
                {ordersData.some(
                  (o) =>
                    selectedOrderSet.has(o._id) &&
                    hasDatabaseOrderId(o) &&
                    (o.status === 'New' || o.status === 'Pending' || o.status === 'Backorder'),
                ) ? (
                  <>
                    {' '}
                    Eligible New/Pending COBRA orders will be marked as{' '}
                    <strong className="text-indigo-600 bg-indigo-50 px-1 rounded">
                      Picked
                    </strong>
                    .
                  </>
                ) : (
                  <> Order statuses will remain unchanged.</>
                )}
              </p>

              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => setIsPrintModalOpen(false)}
                  disabled={isGeneratingDocs}
                  className="flex-1 px-4 py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-black uppercase tracking-wider transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleBulkPrintAndFulfill}
                  disabled={isGeneratingDocs}
                  className="flex-[2] flex justify-center items-center gap-2 px-4 py-3 bg-brand-gold hover:bg-amber-500 text-white rounded-xl text-xs font-black uppercase tracking-wider shadow-lg shadow-brand-gold/20 transition-all disabled:opacity-70"
                >
                  {isGeneratingDocs ? (
                    <Loader2 size={16} className="animate-spin" />
                  ) : (
                    <>
                      <Printer size={16} /> Generate &amp; Pick
                    </>
                  )}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {isEditModalOpen && editingOrder && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm"
              onClick={() => !isSubmitting && setIsEditModalOpen(false)}
            />
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="relative w-full max-w-md bg-white/95 backdrop-blur-xl border border-white/50 p-6 rounded-3xl shadow-2xl"
            >
              <div className="flex justify-between items-center mb-6">
                <div>
                  <h2 className="text-lg font-black text-slate-900 tracking-tight">
                    Quick Update
                  </h2>
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1">
                    Order {editingOrder.orderNumber}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => !isSubmitting && setIsEditModalOpen(false)}
                  className="p-2 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-full transition-colors"
                >
                  <X size={16} />
                </button>
              </div>

              <form onSubmit={submitQuickEdit} className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1.5 block">
                      Pipeline Status
                    </label>
                    <select
                      className="w-full px-4 py-3 bg-white border border-slate-200 rounded-xl text-sm font-bold text-slate-900 outline-none focus:ring-2 focus:ring-brand-gold/50 transition-all cursor-pointer"
                      value={editingOrder.status}
                      onChange={(e) =>
                        setEditingOrder({ ...editingOrder, status: e.target.value })
                      }
                      disabled={isSubmitting}
                    >
                      <option value="New">New</option>
                      <option value="Pending">Pending</option>
                      <option value="Backorder">Backorder</option>
                      <option value="Picked">Picked</option>
                      <option value="Shipped">Shipped</option>
                      <option value="Hold">Hold</option>
                      <option value="Cancelled">Cancelled</option>
                      <option value="Delivered">Delivered</option>
                      <option value="Billed">Billed</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1.5 block">
                      Order Type
                    </label>
                    <select
                      className="w-full px-4 py-3 bg-white border border-slate-200 rounded-xl text-sm font-bold text-slate-900 outline-none focus:ring-2 focus:ring-brand-gold/50 transition-all cursor-pointer"
                      value={editingOrder.orderType}
                      onChange={(e) =>
                        setEditingOrder({ ...editingOrder, orderType: e.target.value })
                      }
                      disabled={isSubmitting}
                    >
                      <option value="WEBORD">WEBORD</option>
                      <option value="PRODUCTION">PRODUCTION</option>
                      <option value="SCRAP">SCRAP</option>
                      <option value="TRADESHOW">TRADESHOW</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1.5 block">
                    Fulfillment Notes
                  </label>
                  <textarea
                    className="w-full px-4 py-3 bg-white border border-slate-200 rounded-xl text-sm font-medium text-slate-900 outline-none focus:ring-2 focus:ring-brand-gold/50 transition-all resize-none"
                    rows="3"
                    placeholder="Internal logistics notes..."
                    value={editingOrder.notes}
                    onChange={(e) =>
                      setEditingOrder({ ...editingOrder, notes: e.target.value })
                    }
                    disabled={isSubmitting}
                  />
                </div>

                <div className="pt-4 flex gap-3">
                  <button
                    type="button"
                    onClick={() => setIsEditModalOpen(false)}
                    disabled={isSubmitting}
                    className="flex-1 px-4 py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-black uppercase tracking-wider transition-colors disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="flex-[2] flex justify-center items-center gap-2 px-4 py-3 bg-brand-gold hover:bg-amber-500 text-white rounded-xl text-xs font-black uppercase tracking-wider shadow-lg shadow-brand-gold/20 transition-all disabled:opacity-70"
                  >
                    {isSubmitting ? (
                      <Loader2 size={16} className="animate-spin" />
                    ) : (
                      <>
                        <Save size={16} /> Save Status
                      </>
                    )}
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </>
  );

  return (
    <div className="relative p-4 sm:p-5 flex flex-col gap-4 animate-fade-in max-w-[1600px] mx-auto h-[calc(100vh-5rem)] min-h-[600px] overflow-hidden">
      {/* Top Action Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0 pb-1">
        <div className="flex items-center gap-2" />
        <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
          {isExternalSyncing && !isRefreshing && (
            <span className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-2xl bg-white/80 border border-slate-200 text-[10px] font-black uppercase tracking-widest text-slate-500 shadow-2xs">
              <Loader2 size={12} className="animate-spin text-brand-gold" />
              <span className="hidden sm:inline">Syncing stores...</span>
            </span>
          )}
          {unimportedWooOrders.length > 0 && (
            <button
              type="button"
              onClick={handleImportAllWooOrders}
              disabled={isBulkImportingWoo || isRefreshing}
              className="flex items-center justify-center gap-2 bg-sky-600 hover:bg-sky-700 text-white px-4 py-3 rounded-2xl text-xs font-black uppercase tracking-widest transition-all shadow-sm active:scale-95 disabled:opacity-60"
              title="Import all unimported WooCommerce store orders (including backorders) into COBRA"
            >
              {isBulkImportingWoo ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Download size={14} />
              )}
              <span>
                {isBulkImportingWoo
                  ? 'Importing...'
                  : `Import Woo (${unimportedWooOrders.length})`}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={handleRefreshOrders}
            disabled={isRefreshing || isBulkImportingWoo}
            className="flex items-center justify-center gap-2 bg-white border border-slate-200 text-slate-700 px-4 py-3 rounded-2xl text-xs font-black uppercase tracking-widest hover:bg-slate-50 hover:border-slate-300 transition-all shadow-sm active:scale-95 disabled:opacity-60"
            title="Sync & import COBRA, ShipStation, NetSuite & WooCommerce orders"
          >
            <RefreshCw
              size={14}
              className={isRefreshing ? 'animate-spin text-brand-gold' : ''}
            />
            <span className="hidden sm:inline">Sync</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/orders/new')}
            className="flex items-center justify-center gap-2 bg-slate-900 text-brand-gold px-6 py-3 rounded-2xl text-xs font-black uppercase tracking-widest hover:bg-slate-800 transition-all shadow-lg active:scale-95 shrink-0"
          >
            <Plus size={16} /> New Order
          </button>
        </div>
      </div>

      <div className="flex flex-col md:flex-row gap-5 flex-1 min-h-0 overflow-hidden">
        <div className="shrink-0 overflow-y-auto custom-scrollbar md:w-64 pb-10">
          <OrdersSidebar
            activeStatus={filters.status}
            onStatusChange={handleStatusChange}
            statusCounts={statusCounts}
          />
        </div>

        <div className="flex-1 flex flex-col min-w-0 gap-4 overflow-hidden">
          {/* KPI Row */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
            {[
              { label: 'Total Orders', val: kpiStats.total, color: 'text-slate-900' },
              {
                label: 'Awaiting Action',
                val: kpiStats.awaiting,
                color: 'text-rose-600',
              },
              {
                label: 'Picked / Ready',
                val: kpiStats.picked,
                color: 'text-indigo-600',
              },
              {
                label: 'Shipped / Billed',
                val: kpiStats.shipped,
                color: 'text-emerald-600',
              },
            ].map((stat, i) => (
              <div
                key={i}
                className="bg-white/50 border border-white/60 p-3 rounded-2xl backdrop-blur-md shadow-sm transition-all hover:bg-white/70"
              >
                <p className="text-[10px] uppercase font-black text-slate-400">
                  {stat.label}
                </p>
                <p className={`text-xl font-black ${stat.color}`}>{stat.val}</p>
              </div>
            ))}
          </div>

          {/* Filter Panel */}
          <div className="bg-white/50 backdrop-blur-2xl border border-white/70 p-3 sm:p-4 rounded-3xl flex flex-col gap-3 shadow-sm shrink-0">
            <div className="flex flex-col xl:flex-row gap-2.5 xl:items-center justify-between">
              <div className="relative flex-1 min-w-0">
                <Search
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"
                  size={14}
                />
                <input
                  ref={searchInputRef}
                  className="w-full pl-9 pr-14 py-2 rounded-xl border border-slate-200 bg-white/80 text-xs sm:text-sm font-bold text-slate-800 placeholder:text-slate-400 outline-none focus:ring-2 focus:ring-brand-gold/40 focus:border-brand-gold/60 transition-all shadow-xs"
                  placeholder="Search Order #, Woo/Legacy #, Brand, Shopper, SKU, Tracking..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 rounded-lg"
                    title="Clear search"
                  >
                    <X size={13} />
                  </button>
                ) : (
                  <kbd className="hidden sm:inline-flex items-center justify-center absolute right-2.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 text-[9px] font-black text-slate-400 bg-slate-100 border border-slate-200 rounded-md pointer-events-none">
                    /
                  </kbd>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <div className="inline-flex items-center p-1 bg-slate-100/90 border border-slate-200/70 rounded-xl gap-0.5 overflow-x-auto max-w-full">
                  {SOURCE_TABS.map((tab) => {
                    const isActive = filters.orderSource === tab.id;
                    const count = sourceCounts[tab.id] || 0;
                    const isTabLoading =
                      (tab.id === 'NETSUITE' && nsStatus === 'loading') ||
                      (tab.id === 'WOOCOMMERCE' &&
                        storeShipmentsStatus === 'loading');
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => handleSourceChange(tab.id)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all whitespace-nowrap ${
                          isActive
                            ? 'bg-slate-900 text-brand-gold shadow-xs'
                            : 'text-slate-500 hover:text-slate-800 hover:bg-white/70'
                        }`}
                      >
                        <span>{tab.label}</span>
                        <span
                          className={`px-1.5 py-0.2 rounded-md text-[9px] font-black inline-flex items-center ${
                            isActive
                              ? 'bg-white/15 text-brand-gold'
                              : 'bg-slate-200/80 text-slate-600'
                          }`}
                        >
                          {isTabLoading ? (
                            <Loader2 size={9} className="animate-spin" />
                          ) : (
                            count
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={clearAllFilters}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-[10px] font-black uppercase tracking-widest text-rose-600 bg-rose-50/80 hover:bg-rose-100 rounded-xl transition-all border border-rose-200/70 shrink-0"
                  >
                    <X size={12} /> Reset ({activeFilterCount})
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-2 border-t border-slate-200/60 pt-3">
              <div className="relative min-w-0">
                <Package
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-brand-gold pointer-events-none"
                  size={13}
                />
                <select
                  className={selectClass}
                  value={filters.orderType}
                  onChange={(e) =>
                    setFilters((prev) => ({ ...prev, orderType: e.target.value }))
                  }
                  title="Filter by Order Type"
                >
                  <option value="All">All Types</option>
                  <option value="WEBORD">WEBORD</option>
                  <option value="PRODUCTION">PRODUCTION</option>
                  <option value="SCRAP">SCRAP</option>
                  <option value="TRADESHOW">TRADESHOW</option>
                  <option value="TRANSFER">TRANSFER</option>
                </select>
                <ChevronDown
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                  size={13}
                />
              </div>

              <div className="relative min-w-0">
                <Briefcase
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-brand-gold pointer-events-none"
                  size={13}
                />
                <select
                  className={selectClass}
                  value={filters.customer}
                  onChange={handleCustomerChange}
                  title="Filter by Brand / Customer"
                >
                  <option value="All">All Brands</option>
                  {customersData.map((c) => (
                    <option key={c._id} value={c._id}>
                      {c.customerName}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                  size={13}
                />
              </div>

              <div className="relative min-w-0">
                <Building2
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-brand-gold pointer-events-none"
                  size={13}
                />
                <select
                  className={selectClass}
                  value={filters.division}
                  onChange={handleDivisionChange}
                  title="Filter by Division"
                >
                  <option value="All">All Divisions</option>
                  {availableDivisions.map((d) => (
                    <option key={d._id} value={d._id}>
                      {d.divisionName}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                  size={13}
                />
              </div>

              <div className="relative min-w-0">
                <User
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-brand-gold pointer-events-none"
                  size={13}
                />
                <select
                  className={selectClass}
                  value={filters.user}
                  onChange={(e) =>
                    setFilters((prev) => ({ ...prev, user: e.target.value }))
                  }
                  title="Filter by Shopper / Recipient"
                >
                  <option value="All">All Shoppers</option>
                  {uniqueShoppers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                  size={13}
                />
              </div>

              <div className="relative min-w-0">
                <Calendar
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-brand-gold pointer-events-none"
                  size={13}
                />
                <input
                  type="date"
                  className={dateInputClass}
                  value={filters.dateStart}
                  max={filters.dateEnd || undefined}
                  onChange={(e) =>
                    setFilters((prev) => ({ ...prev, dateStart: e.target.value }))
                  }
                  title="From Date"
                  aria-label="From Date"
                />
              </div>

              <div className="relative min-w-0">
                <Calendar
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-brand-gold pointer-events-none"
                  size={13}
                />
                <input
                  type="date"
                  className={dateInputClass}
                  value={filters.dateEnd}
                  min={filters.dateStart || undefined}
                  onChange={(e) =>
                    setFilters((prev) => ({ ...prev, dateEnd: e.target.value }))
                  }
                  title="To Date"
                  aria-label="To Date"
                />
              </div>
            </div>
          </div>

          {/* Orders Table Canvas */}
          <div className="flex-1 min-h-0 flex flex-col bg-white/60 backdrop-blur-2xl border border-white/80 rounded-[2rem] overflow-hidden shadow-[0_8px_30px_rgba(0,0,0,0.04)] relative">
            {ordersStatus === 'failed' && cobraOrders.length === 0 ? (
              <div className="m-5 bg-red-50 text-red-600 p-6 rounded-3xl text-center text-sm font-bold border border-red-200 shadow-sm">
                Failed to load orders: {ordersError}
              </div>
            ) : isColdLoading ? (
              <OrdersTableSkeleton canViewCosts={canViewCosts} />
            ) : (
              <div className="flex-1 flex flex-col overflow-hidden">
                <div
                  ref={tableScrollRef}
                  className="flex-1 overflow-y-auto custom-scrollbar"
                >
                  <table className="w-full text-left border-collapse text-xs whitespace-nowrap min-w-[1000px]">
                    <thead className="sticky top-0 bg-slate-50/95 backdrop-blur-xl z-10 shadow-[0_1px_2px_rgba(0,0,0,0.05)] border-b border-slate-200/60">
                      <tr className="text-[10px] uppercase font-black text-slate-400 tracking-widest">
                        <th className="p-4 w-12 text-center">
                          <input
                            type="checkbox"
                            className="rounded border-slate-300 text-brand-gold focus:ring-brand-gold cursor-pointer"
                            checked={isAllPageSelected}
                            onChange={handleSelectAll}
                            aria-label="Select all orders on page"
                          />
                        </th>
                        <th className="p-4">Order Reference</th>
                        <th className="p-4">Date Logged</th>
                        <th className="p-4">Customer &amp; Origin</th>
                        <th className="p-4">Shopper &amp; Dest.</th>
                        <th className="p-4">Assets</th>
                        {canViewCosts && <th className="p-4 text-right">Shipping</th>}
                        {canViewCosts && (
                          <th className="p-4 text-right">Processing</th>
                        )}
                        {canViewCosts && <th className="p-4 text-right">Total</th>}
                        <th className="p-4">Status</th>
                        <th className="p-4 text-right pr-6">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100/80">
                      {visibleItems.length > 0 ? (
                        visibleItems.map((item) => (
                          <OrderTableRow
                            key={item.order._id}
                            order={item.order}
                            divisionName={item.divisionName}
                            divisionTag={item.divisionTag}
                            effectiveStatus={item.effectiveStatus}
                            isBackorder={item.isBackorder}
                            canViewCosts={canViewCosts}
                            canReleaseOrder={canReleaseOrder}
                            isSelected={selectedOrderSet.has(item.order._id)}
                            isReleasing={isReleasing === item.order._id}
                            isImportingThis={importingShipmentId === item.order._id}
                            isAnyImporting={Boolean(importingShipmentId) || isBulkImportingWoo}
                            onToggleSelect={toggleSelect}
                            onRowClick={handleRowClick}
                            onRelease={handleReleaseOrder}
                            onQuickEdit={openQuickEdit}
                            onFullEdit={handleFullEdit}
                            onDelete={handleDeleteOrder}
                            onImportWoo={handleImportWooOrder}
                            onProcessNetSuite={handleProcessNetSuite}
                          />
                        ))
                      ) : (
                        <tr>
                          <td
                            colSpan={canViewCosts ? 11 : 8}
                            className="py-24 text-center text-slate-400 border-none"
                          >
                            {isExternalSyncing ? (
                              <div className="flex flex-col items-center gap-3">
                                <Loader2
                                  className="animate-spin text-brand-gold"
                                  size={32}
                                />
                                <p className="text-xs font-black uppercase tracking-widest text-slate-600">
                                  Checking NetSuite &amp; WooCommerce...
                                </p>
                              </div>
                            ) : (
                              <>
                                <Package
                                  className="mx-auto mb-4 text-slate-300"
                                  size={56}
                                  strokeWidth={1}
                                />
                                <p className="text-sm font-black uppercase tracking-widest mb-1 text-slate-500">
                                  No Orders Found
                                </p>
                                <p className="text-xs font-bold text-slate-400">
                                  Try adjusting your filters or search query.
                                </p>
                              </>
                            )}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>

                  {hasMoreRowsOnPage && (
                    <div
                      ref={loadMoreSentinelRef}
                      className="py-4 flex items-center justify-center gap-2 text-[10px] font-black uppercase tracking-widest text-slate-400"
                    >
                      <Loader2 size={13} className="animate-spin text-brand-gold" />
                      Loading more rows...
                    </div>
                  )}
                </div>

                {/* Pagination Controls */}
                {filteredItems.length > 0 && (
                  <div className="flex items-center justify-between p-4 border-t border-slate-200/60 bg-slate-50/50 shrink-0">
                    <div className="text-xs font-medium text-slate-500">
                      Showing{' '}
                      <span className="font-bold text-slate-800">
                        {(currentPage - 1) * ITEMS_PER_PAGE + 1}
                      </span>{' '}
                      to{' '}
                      <span className="font-bold text-slate-800">
                        {Math.min(currentPage * ITEMS_PER_PAGE, filteredItems.length)}
                      </span>{' '}
                      of{' '}
                      <span className="font-bold text-slate-800">
                        {filteredItems.length}
                      </span>{' '}
                      orders
                    </div>
                    <div className="flex items-center gap-4">
                      <button
                        type="button"
                        onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                        disabled={currentPage === 1}
                        className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-brand-gold disabled:opacity-30 transition-all"
                      >
                        <ChevronLeft size={16} />
                      </button>
                      <span className="text-xs font-bold text-slate-700">
                        Page {currentPage} of {totalPages || 1}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setCurrentPage((p) => Math.min(totalPages, p + 1))
                        }
                        disabled={currentPage === totalPages || totalPages === 0}
                        className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-brand-gold disabled:opacity-30 transition-all"
                      >
                        <ChevronRight size={16} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {typeof document !== 'undefined'
        ? createPortal(modalsPortal, document.body)
        : modalsPortal}
    </div>
  );
}