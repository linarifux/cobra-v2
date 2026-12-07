import { useEffect, useMemo, useState, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Link, useNavigate } from 'react-router-dom';
import {
  Download,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Search,
  ClipboardList,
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
} from 'lucide-react';
import { toast } from 'sonner';

import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import PageHeader from '../components/PageHeader';
import OrdersSidebar from '../components/order/OrdersSidebar';
import { useConfirm } from '../providers/ConfirmProvider';
import { motion, AnimatePresence } from 'framer-motion';

import api from '../utils/api';

// Redux Actions
import { fetchOrders, updateOrder, deleteOrder } from '../store/slices/orderSlice';
import { fetchCustomers } from '../store/slices/customerSlice';
import { fetchDivisions } from '../store/slices/divisionSlice';
import { fetchInventory } from '../store/slices/inventorySlice';
import { fetchNetSuiteRecords } from '../store/slices/netSuiteSlice';
import {
  fetchShipStationShipmentsByStore,
  THOMAS_DAMBO_WOO_STORE_ID,
} from '../store/slices/shipStationSlice';

// Verifies the order is saved in our COBRA MongoDB database (not an unimported NetSuite or ShipStation record)
const hasDatabaseOrderId = (order) =>
  !order?.isNetSuite &&
  !order?.isShipStationWoo &&
  /^[0-9a-fA-F]{24}$/.test(String(order?._id || '')) &&
  Boolean(String(order?.orderNumber || '').trim());

// Converts any valid date into local YYYY-MM-DD to avoid UTC timezone off-by-one mismatches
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
      (order?.isNetSuite ? 'NETSUITE' : order?.isShipStationWoo ? 'WOOCOMMERCE' : 'COBRA')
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

const SOURCE_TABS = [
  { id: 'All', label: 'All Sources' },
  { id: 'COBRA', label: 'COBRA' },
  { id: 'NETSUITE', label: 'NetSuite' },
  { id: 'WOOCOMMERCE', label: 'WooCommerce' },
];

export default function OrdersPage() {
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const confirm = useConfirm();

  // --- 1. Fetch from COBRA, NetSuite & ShipStation Store ---
  const { items: cobraOrders = [], status: ordersStatus, error: ordersError } = useSelector((state) => state.orders || {});

  const { recordsByRecordType = {}, status: nsStatus } = useSelector((state) => state.netsuite || {});
  const rawNsOrders = recordsByRecordType['orders'] || [];

  const {
    shipmentsByStoreId = {},
    storeShipmentsStatus = 'idle',
  } = useSelector((state) => state.shipstation || {});
  const rawWooShipments = shipmentsByStoreId[THOMAS_DAMBO_WOO_STORE_ID] || [];

  const { items: customersData = [] } = useSelector((state) => state.customers || {});
  const { items: divisionsData = [] } = useSelector((state) => state.divisions || {});
  const { items: inventoryData = [], status: inventoryStatus } = useSelector((state) => state.inventory || {});
  const { user: currentUser } = useSelector((state) => state.auth || {});

  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedOrders, setSelectedOrders] = useState([]);
  const [isReleasing, setIsReleasing] = useState(null);
  const [importingShipmentId, setImportingShipmentId] = useState(null);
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

  // --- PAGINATION STATE ---
  const [currentPage, setCurrentPage] = useState(1);
  const ITEMS_PER_PAGE = 50;

  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingOrder, setEditingOrder] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const [isGeneratingDocs, setIsGeneratingDocs] = useState(false);

  const canReleaseOrder =
    ['super_user', 'super_admin', 'admin'].includes(currentUser?.role) ||
    currentUser?.portal === 'admin' ||
    currentUser?.releasePendingOrders === true;
  const canViewCosts =
    currentUser?.showCostsInCp === true || ['admin', 'super_admin'].includes(currentUser?.role);

  const filterInitialized = useRef(false);

  // Wait until all 3 order sources have finished fetching before showing the page
  useEffect(() => {
    let isMounted = true;

    const loadAllOrders = async () => {
      setIsInitialLoading(true);
      try {
        await Promise.allSettled([
          dispatch(fetchOrders({})).unwrap(),
          dispatch(fetchNetSuiteRecords({ recordType: 'orders', forceRefresh: false })).unwrap(),
          dispatch(fetchShipStationShipmentsByStore(THOMAS_DAMBO_WOO_STORE_ID)).unwrap(),
        ]);
      } finally {
        if (isMounted) setIsInitialLoading(false);
      }
    };

    loadAllOrders();

    if (customersData.length === 0) dispatch(fetchCustomers());
    if (divisionsData.length === 0) dispatch(fetchDivisions());
    if (inventoryStatus === 'idle') dispatch(fetchInventory());

    return () => {
      isMounted = false;
    };
  }, [dispatch]);

  const isLoadingAllOrders =
    isInitialLoading ||
    isRefreshing ||
    ordersStatus === 'loading' ||
    nsStatus === 'loading' ||
    storeShipmentsStatus === 'loading';

  // Resolve Thomas Dambo Customer & Division records for filter alignment
  const thomasDamboCustomer = useMemo(() => {
    const envId = import.meta.env.VITE_THOMAS_DAMBO_CUSTOMER_ID;
    if (envId) {
      const byId = customersData.find((c) => String(c._id) === String(envId));
      if (byId) return byId;
    }
    return (
      customersData.find((c) =>
        String(c.customerName || '').toLowerCase().includes('thomas dambo')
      ) || { _id: envId || 'thomas_dambo_woo', customerName: 'Thomas Dambo' }
    );
  }, [customersData]);

  const thomasDamboDivision = useMemo(() => {
    const envDivId = import.meta.env.VITE_THOMAS_DAMBO_DIVISION_ID;
    if (envDivId) {
      const byId = divisionsData.find((d) => String(d._id) === String(envDivId));
      if (byId) return byId;
    }
    const custId = thomasDamboCustomer?._id;
    return (
      divisionsData.find(
        (d) =>
          String(d.customer?._id || d.customer) === String(custId) &&
          String(d.divisionName || '').toLowerCase().includes('woo')
      ) ||
      divisionsData.find(
        (d) => String(d.customer?._id || d.customer) === String(custId)
      ) ||
      divisionsData.find((d) =>
        String(d.divisionName || '').toLowerCase().includes('thomas dambo')
      ) || { _id: envDivId || 'thomas_dambo_woo_div', divisionName: 'WooCommerce' }
    );
  }, [divisionsData, thomasDamboCustomer]);

  // --- 2. Combine, Deduplicate, Map, and Sort Data ---
  const ordersData = useMemo(() => {
    // Prevent duplicate rows for NetSuite & WooCommerce orders already imported into COBRA
    const importedLegacyNumbers = new Set(
      cobraOrders
        .map((o) => String(o.legacyNumber || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const importedShipStationIds = new Set(
      cobraOrders
        .map((o) => String(o.shipstationDetails?.orderId || '').trim().toLowerCase())
        .filter(Boolean)
    );

    const mappedNsOrders = rawNsOrders
      .filter((ns) => !importedLegacyNumbers.has(String(ns.tranid || '').trim().toLowerCase()))
      .map((ns) => {
        const isTransfer = ns.recordtype === 'transferorder';

        const rawStatus = (ns.status_name || '').toLowerCase();
        let cobraStatus = 'New';
        if (rawStatus.includes('pending')) cobraStatus = 'New';
        if (rawStatus.includes('picked')) cobraStatus = 'Picked';
        if (rawStatus.includes('shipped')) cobraStatus = 'Shipped';
        if (rawStatus.includes('billed') || rawStatus.includes('closed')) cobraStatus = 'Billed';

        let nsShopperName = ns.entity_name || ns.email || 'NetSuite Shopper';
        if (String(ns.employee) === '129856') nsShopperName = 'Leah Mockridge';
        else if (String(ns.employee) === '72236') nsShopperName = 'Ryan Smith';

        return {
          _id: ns.id,
          isNetSuite: true,
          orderSource: 'NETSUITE',
          orderNumber: '', // Empty until processed into COBRA
          legacyNumber: ns.tranid, // E.g., SO16317959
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

    // Map unimported ShipStation WooCommerce store (5008728) shipments
    const mappedWooOrders = rawWooShipments
      .filter((sh) => {
        const ssId = String(sh.shipment_id || sh.shipmentId || '').trim().toLowerCase();
        const wooOrderNo = String(
          sh.shipment_number || sh.external_shipment_id || sh.shipment_id || ''
        )
          .trim()
          .toLowerCase();

        if (ssId && importedShipStationIds.has(ssId)) return false;
        if (wooOrderNo && importedLegacyNumbers.has(wooOrderNo)) return false;
        return Boolean(ssId);
      })
      .map((sh) => {
        const ssId = sh.shipment_id || sh.shipmentId;
        const wooOrderNo = String(
          sh.shipment_number || sh.external_shipment_id || ssId
        ).trim();
        const rawStatus = String(
          sh.shipment_status || sh.shipmentStatus || 'pending'
        ).toLowerCase();

        let cobraStatus = 'New';
        if (rawStatus === 'cancelled') cobraStatus = 'Cancelled';
        else if (rawStatus === 'label_purchased' || rawStatus === 'shipped') cobraStatus = 'Shipped';
        else if (rawStatus === 'on_hold') cobraStatus = 'Hold';

        const shipTo = sh.ship_to || {};
        const recipientName = shipTo.name || shipTo.company_name || 'WooCommerce Shopper';

        return {
          _id: ssId,
          isShipStationWoo: true,
          shipStationShipmentId: ssId,
          orderSource: 'WOOCOMMERCE',
          orderNumber: '', // Empty (TBA) until imported into COBRA DB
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

    // Sort descending by date/time (newest first)
    combined.sort((a, b) => {
      const dateA = new Date(a.createdAt || 0).getTime();
      const dateB = new Date(b.createdAt || 0).getTime();
      return dateB - dateA;
    });

    return combined;
  }, [cobraOrders, rawNsOrders, rawWooShipments, thomasDamboCustomer, thomasDamboDivision]);

  // Initialize default status filter only after ALL order sources have completely loaded
  useEffect(() => {
    if (!isLoadingAllOrders && !filterInitialized.current) {
      const hasNewOrders = ordersData.some((o) => (o.status || 'New') === 'New');
      const hasPendingOrders = ordersData.some((o) => (o.status || 'New') === 'Pending');

      setFilters((prev) => ({
        ...prev,
        status: hasNewOrders ? 'New' : hasPendingOrders ? 'Pending' : 'All',
      }));
      filterInitialized.current = true;
    }
  }, [isLoadingAllOrders, ordersData]);

  // Reset pagination to page 1 when filters or search changes
  useEffect(() => {
    setCurrentPage(1);
    setSelectedOrders([]);
  }, [searchQuery, filters]);

  // Refresh all sources (COBRA DB + NetSuite + Thomas Dambo ShipStation store)
  const handleRefreshOrders = async () => {
    setIsRefreshing(true);
    try {
      await Promise.allSettled([
        dispatch(fetchOrders({})).unwrap(),
        dispatch(fetchNetSuiteRecords({ recordType: 'orders', forceRefresh: true })).unwrap(),
        dispatch(
          fetchShipStationShipmentsByStore({
            storeId: THOMAS_DAMBO_WOO_STORE_ID,
            forceRefresh: true,
          })
        ).unwrap(),
      ]);
      toast.success('Orders synced.');
    } finally {
      setIsRefreshing(false);
    }
  };

  // Import an unimported ShipStation WooCommerce order into COBRA DB and open it
  const handleImportWooOrder = async (order) => {
    const shipmentId = order.shipStationShipmentId || order._id;
    if (!shipmentId || importingShipmentId) return;

    setImportingShipmentId(shipmentId);
    try {
      const importPromise = api
        .post(`/shipstation/shipments/${encodeURIComponent(shipmentId)}/import`)
        .then((res) => res.data?.data);

      toast.promise(importPromise, {
        loading: `Importing WooCommerce order ${order.legacyNumber}...`,
        success: (data) =>
          data?.status === 'duplicate'
            ? `Order already in COBRA (${data.orderNumber}). Opening...`
            : `Imported as ${data?.orderNumber || 'COBRA order'}!`,
        error: (err) =>
          err?.response?.data?.message || 'Failed to import WooCommerce order.',
      });

      const result = await importPromise;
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
  };

  const handleRowClick = (order) => {
    if (order.isNetSuite) {
      navigate(`/netsuite/orders/${order._id}`);
    } else if (order.isShipStationWoo) {
      handleImportWooOrder(order);
    } else {
      navigate(`/orders/${order._id}`);
    }
  };

  // --- Shared Non-Status Filter Matcher (keeps sidebar counts, source counts & table rows 100% synced) ---
  const matchesFilters = (order, { ignoreStatus = false, ignoreSource = false } = {}) => {
    const queryLower = searchQuery.trim().toLowerCase();

    const orderCustomerId = String(order.customer?._id || order.customer || '');
    const orderDivisionId = String(order.division?._id || order.division || '');
    const orderShopperKey = getOrderShopperKey(order);
    const orderType = order.orderType || 'WEBORD';
    const orderSource = getOrderSourceKey(order);
    const exactStatus = order.status || 'New';
    const orderDate = getLocalDateKey(order.createdAt);

    if (queryLower) {
      const divisionObj = divisionsData.find((d) => String(d._id) === orderDivisionId);
      const searchableFields = [
        order.customer?.customerName,
        divisionObj?.divisionName || order.division?.divisionName,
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
        ...(Array.isArray(order.items) ? order.items.map((i) => i.sku) : []),
      ];

      const matchesSearch = searchableFields.some((val) =>
        String(val || '').toLowerCase().includes(queryLower)
      );
      if (!matchesSearch) return false;
    }

    if (!ignoreStatus) {
      const matchStatus =
        filters.status === 'All' ||
        (exactStatus === filters.status &&
          (filters.status !== 'Billed' || hasDatabaseOrderId(order)));
      if (!matchStatus) return false;
    }

    if (!ignoreSource && filters.orderSource !== 'All' && orderSource !== filters.orderSource) {
      return false;
    }

    if (filters.orderType !== 'All' && orderType !== filters.orderType) return false;
    if (filters.customer !== 'All' && orderCustomerId !== String(filters.customer)) return false;
    if (filters.division !== 'All' && orderDivisionId !== String(filters.division)) return false;
    if (filters.user !== 'All' && orderShopperKey !== String(filters.user)) return false;

    if (filters.dateStart && (!orderDate || orderDate < filters.dateStart)) return false;
    if (filters.dateEnd && (!orderDate || orderDate > filters.dateEnd)) return false;

    return true;
  };

  // --- Cascading Filter Options ---
  const availableDivisions = useMemo(() => {
    if (filters.customer === 'All') return divisionsData;
    return divisionsData.filter(
      (d) => String(d.customer?._id || d.customer) === String(filters.customer)
    );
  }, [divisionsData, filters.customer]);

  const uniqueShoppers = useMemo(() => {
    const map = new Map();
    ordersData.forEach((o) => {
      const orderCustomerId = String(o.customer?._id || o.customer || '');
      const orderDivisionId = String(o.division?._id || o.division || '');
      const orderSource = getOrderSourceKey(o);

      const matchSource = filters.orderSource === 'All' || orderSource === filters.orderSource;
      const matchCustomer = filters.customer === 'All' || orderCustomerId === String(filters.customer);
      const matchDivision = filters.division === 'All' || orderDivisionId === String(filters.division);

      if (matchSource && matchCustomer && matchDivision) {
        const id = getOrderShopperKey(o);
        const name = getOrderShopperLabel(o);
        if (id && name && !map.has(id)) {
          map.set(id, { id, name });
        }
      }
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [ordersData, filters.orderSource, filters.customer, filters.division]);

  const handleSourceChange = (sourceId) => {
    setFilters((prev) => ({
      ...prev,
      orderSource: sourceId,
      user: 'All',
    }));
  };

  const handleCustomerChange = (e) => {
    setFilters((prev) => ({
      ...prev,
      customer: e.target.value,
      division: 'All',
      user: 'All',
    }));
  };

  const handleDivisionChange = (e) => {
    setFilters((prev) => ({
      ...prev,
      division: e.target.value,
      user: 'All',
    }));
  };

  const clearAllFilters = () => {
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
  };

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

  // --- Dynamic Source Pill Counts (respects current status + other filters) ---
  const sourceCounts = useMemo(() => {
    const counts = { All: 0, COBRA: 0, NETSUITE: 0, WOOCOMMERCE: 0 };
    if (!Array.isArray(ordersData)) return counts;

    ordersData.forEach((order) => {
      if (matchesFilters(order, { ignoreSource: true })) {
        counts.All++;
        const src = getOrderSourceKey(order);
        if (counts[src] !== undefined) counts[src]++;
      }
    });

    return counts;
  }, [ordersData, searchQuery, filters, divisionsData]);

  // --- Dynamic Sidebar Status Counts ---
  const statusCounts = useMemo(() => {
    const counts = {
      All: 0,
      New: 0,
      Pending: 0,
      Picked: 0,
      Shipped: 0,
      Hold: 0,
      Cancelled: 0,
      Delivered: 0,
      Billed: 0,
    };

    if (!Array.isArray(ordersData)) return counts;

    ordersData.forEach((order) => {
      if (matchesFilters(order, { ignoreStatus: true })) {
        const exactStatus = order.status || 'New';
        counts.All++;
        if (exactStatus === 'Billed') {
          if (hasDatabaseOrderId(order)) counts.Billed++;
        } else if (counts[exactStatus] !== undefined) {
          counts[exactStatus]++;
        }
      }
    });

    return counts;
  }, [ordersData, searchQuery, filters, divisionsData]);

  // --- Data Processing & Filtering ---
  const filteredOrders = useMemo(() => {
    if (!Array.isArray(ordersData)) return [];
    return ordersData.filter((order) => matchesFilters(order));
  }, [ordersData, searchQuery, filters, divisionsData]);

  // --- Pagination Slice ---
  const totalPages = Math.ceil(filteredOrders.length / ITEMS_PER_PAGE);
  const paginatedOrders = useMemo(() => {
    const startIndex = (currentPage - 1) * ITEMS_PER_PAGE;
    return filteredOrders.slice(startIndex, startIndex + ITEMS_PER_PAGE);
  }, [filteredOrders, currentPage]);

  const toggleSelect = (id) => {
    setSelectedOrders((prev) => (prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]));
  };

  const handleSelectAll = () => {
    if (selectedOrders.length === paginatedOrders.length) {
      setSelectedOrders([]);
    } else {
      setSelectedOrders(paginatedOrders.map((o) => o._id));
    }
  };

  const handleBulkExport = () => {
    if (filteredOrders.length === 0) {
      return toast.warning('No orders to export.');
    }
    try {
      const headers = [
        'Order Number', 'Legacy Ref', 'Order Source', 'Date', 'Status', 'Customer/Brand', 'Division', 'Shopper Email',
        'Recipient Name', 'Recipient Company', 'Address', 'City', 'State', 'Zip',
        'Country', 'Carrier', 'Service', 'Tracking', 'Item Quantity', 'Subtotal',
        'Shipping Cost', 'Processing Fees', 'Total Amount',
      ];
      const csvRows = filteredOrders.map((o) => {
        const itemQtyCount = o.items ? o.items.reduce((sum, i) => sum + (Number(i.quantity) || 0), 0) : 0;
        const orderSource = getOrderSourceKey(o);
        return [
          o.orderNumber || '',
          o.legacyNumber || '',
          orderSource,
          new Date(o.createdAt).toLocaleDateString('en-US'),
          o.status || '',
          o.customer?.customerName || '',
          o.division?.divisionName || '',
          o.user?.email || '',
          o.shippingAddress?.recipientName || '',
          o.shippingAddress?.companyName || '',
          `"${o.shippingAddress?.line1 || ''} ${o.shippingAddress?.line2 || ''}"`,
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
        ];
      });
      const csvContent = [headers.join(','), ...csvRows.map((row) => row.join(','))].join('\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `Orders_Export_${new Date().toISOString().split('T')[0]}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      toast.success('Spreadsheet exported successfully.');
    } catch (err) {
      toast.error('Failed to generate CSV spreadsheet.');
    }
  };

  const openQuickEdit = (order) => {
    setEditingOrder({
      _id: order._id,
      orderNumber: order.orderNumber,
      status: order.status || 'New',
      notes: order.notes || '',
      orderType: order.orderType || 'WEBORD',
    });
    setIsEditModalOpen(true);
  };

  const submitQuickEdit = async (e) => {
    e.preventDefault();
    setIsSubmitting(true);
    try {
      const originalOrder = ordersData.find((o) => o._id === editingOrder._id);
      const isChangingToCancelled =
        editingOrder.status === 'Cancelled' && originalOrder?.status !== 'Cancelled';

      const actionPromise = dispatch(
        updateOrder({
          id: editingOrder._id,
          updateData: {
            status: editingOrder.status,
            notes: editingOrder.notes,
            orderType: editingOrder.orderType,
          },
        })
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

  const handleDeleteOrder = async (id, orderNumber) => {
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
  };

  const handleReleaseOrder = async (orderId) => {
    setIsReleasing(orderId);
    try {
      await dispatch(
        updateOrder({ id: orderId, updateData: { status: 'New', qtyLimitExceeds: false } })
      ).unwrap();
      toast.success('Order released successfully.');
      dispatch(fetchOrders({}));
    } catch (err) {
      toast.error('Failed to release order: ' + (err.message || err));
    } finally {
      setIsReleasing(null);
    }
  };

  const handleBulkPrintAndFulfill = async () => {
    setIsGeneratingDocs(true);
    try {
      const selectedOrderObjects = ordersData.filter((o) => selectedOrders.includes(o._id));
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
        33
      );

      const itemMap = {};
      selectedOrderObjects.forEach((order) => {
        order.items?.forEach((item) => {
          if (!itemMap[item.sku]) {
            const invItem = inventoryData.find(
              (inv) =>
                String(inv.sku || '').trim().toLowerCase() === String(item.sku || '').trim().toLowerCase() ||
                String(inv.productCode || '').trim().toLowerCase() === String(item.sku || '').trim().toLowerCase()
            );
            let locationStr = '';
            if (invItem?.locations && Array.isArray(invItem.locations) && invItem.locations.length > 0) {
              locationStr = invItem.locations
                .map((loc) => (typeof loc === 'object' ? loc.designation || loc.name || '' : String(loc)))
                .filter(Boolean)
                .join(', ');
            }
            if (!locationStr && invItem?.location) {
              locationStr =
                typeof invItem.location === 'object'
                  ? invItem.location.designation || invItem.location.name || ''
                  : String(invItem.location);
            }
            itemMap[item.sku] = { name: item.name, sku: item.sku, qty: 0, location: locationStr || '' };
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
        headStyles: { fillColor: [240, 240, 240], textColor: 20, fontStyle: 'bold', lineWidth: 0.1 },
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
        doc.text(`${address.line1 || ''} ${address.line2 || ''}`.trim(), 130, currentYOffset);
        currentYOffset += 5;
        doc.text(
          `${address.city || ''}, ${address.state || ''} ${address.zip || ''}`.trim(),
          130,
          currentYOffset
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
          head: [['Item Code / Lot(s) #', 'Description', 'Qty.\nPicked', 'Qty.\nOrdered', 'Qty.\nShipped']],
          body: tableRows,
          theme: 'plain',
          headStyles: { fontStyle: 'bold', textColor: 0, halign: 'left', borderBottomColor: 0, borderBottomWidth: 0.5 },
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
                data.cell.y + data.cell.height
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
        doc.text('*** THANK YOU FOR YOUR ORDER! ***', 105, finalY + 5.5, { align: 'center' });

        doc.setLineWidth(1.5);
        doc.line(14, 280, 196, 280);
      });

      doc.autoPrint();
      const blobUrl = doc.output('bloburl');
      window.open(blobUrl, '_blank');

      // Only transition COBRA DB orders to Picked (skip unimported external rows)
      const eligibleOrders = selectedOrderObjects.filter((order) => {
        const st = order.status || 'New';
        return hasDatabaseOrderId(order) && (st === 'New' || st === 'Pending');
      });

      if (eligibleOrders.length > 0) {
        await Promise.all(
          eligibleOrders.map((order) =>
            dispatch(updateOrder({ id: order._id, updateData: { status: 'Picked' } })).unwrap()
          )
        );
      }

      dispatch(fetchOrders({}));
      toast.success(
        `Successfully processed ${selectedOrderObjects.length} orders. New/Pending COBRA orders marked as Picked.`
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

  useEffect(() => {
    document.body.style.overflow = isEditModalOpen || isPrintModalOpen ? 'hidden' : 'unset';
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isEditModalOpen, isPrintModalOpen]);

  const selectClass =
    'w-full min-w-0 pl-8 pr-7 py-2 rounded-xl border border-slate-200 bg-white/80 text-xs font-bold text-slate-700 outline-none cursor-pointer focus:border-brand-gold/60 focus:ring-2 focus:ring-brand-gold/20 transition-all appearance-none truncate';

  const dateInputClass =
    'w-full min-w-0 pl-8 pr-2.5 py-2 rounded-xl border border-slate-200 bg-white/80 text-xs font-bold text-slate-700 outline-none cursor-pointer focus:border-brand-gold/60 focus:ring-2 focus:ring-brand-gold/20 transition-all';

  const getStatusBadgeStyle = (status) => {
    if (['Shipped', 'Delivered', 'Billed'].includes(status)) return 'bg-emerald-50 text-emerald-600 border-emerald-200';
    if (['Hold', 'Cancelled'].includes(status)) return 'bg-rose-50 text-rose-600 border-rose-200';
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

  // Block rendering partial orders/counts until COBRA, NetSuite & WooCommerce have all finished fetching
  if (isLoadingAllOrders) {
    const sourcesProgress = [
      { label: 'COBRA', status: ordersStatus },
      { label: 'NetSuite', status: nsStatus },
      { label: 'WooCommerce', status: storeShipmentsStatus },
    ];

    return (
      <div className="relative p-4 sm:p-5 flex items-center justify-center max-w-[1600px] mx-auto h-[calc(100vh-5rem)] min-h-[600px]">
        <div className="bg-white/75 backdrop-blur-2xl border border-white/80 rounded-3xl p-8 sm:p-10 shadow-xl flex flex-col items-center gap-5 max-w-md w-full text-center">
          <div className="w-16 h-16 rounded-2xl bg-slate-900 text-brand-gold flex items-center justify-center shadow-lg">
            <Loader2 className="animate-spin" size={30} />
          </div>
          <div>
            <h2 className="text-sm font-black uppercase tracking-widest text-slate-900">
              {isRefreshing ? 'Syncing All Orders...' : 'Fetching All Orders...'}
            </h2>
            <p className="text-xs font-medium text-slate-500 mt-1">
              Loading orders across COBRA, NetSuite, and WooCommerce.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {sourcesProgress.map((src) => {
              const isDone = src.status === 'succeeded';
              const isFailed = src.status === 'failed';
              return (
                <span
                  key={src.label}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider border transition-all ${
                    isDone
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : isFailed
                        ? 'bg-rose-50 text-rose-600 border-rose-200'
                        : 'bg-slate-50 text-slate-600 border-slate-200'
                  }`}
                >
                  {isDone ? (
                    <CheckCircle2 size={12} className="text-emerald-600" />
                  ) : isFailed ? (
                    <AlertCircle size={12} className="text-rose-500" />
                  ) : (
                    <Loader2 size={12} className="animate-spin text-brand-gold" />
                  )}
                  {src.label}
                </span>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative p-4 sm:p-5 flex flex-col gap-4 animate-fade-in max-w-[1600px] mx-auto h-[calc(100vh-5rem)] min-h-[600px] overflow-hidden">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0 pb-1">
        <div className="flex items-center gap-2" />
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={handleRefreshOrders}
            disabled={isRefreshing}
            className="flex items-center justify-center gap-2 bg-white border border-slate-200 text-slate-700 px-4 py-3 rounded-2xl text-xs font-black uppercase tracking-widest hover:bg-slate-50 hover:border-slate-300 transition-all shadow-sm active:scale-95 disabled:opacity-60"
            title="Refresh COBRA, NetSuite & WooCommerce orders"
          >
            <RefreshCw size={14} className={isRefreshing ? 'animate-spin text-brand-gold' : ''} />
            <span className="hidden sm:inline">Sync</span>
          </button>
          <button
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
            onStatusChange={(newStatus) => setFilters({ ...filters, status: newStatus })}
            statusCounts={statusCounts}
          />
        </div>

        <div className="flex-1 flex flex-col min-w-0 gap-4 overflow-hidden">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
            {[
              { label: 'Total Orders', val: ordersData.length, color: 'text-slate-900' },
              {
                label: 'Awaiting Action',
                val: ordersData.filter((o) => ['New', 'Pending'].includes(o.status || 'New')).length,
                color: 'text-rose-600',
              },
              {
                label: 'Picked / Ready',
                val: ordersData.filter((o) => o.status === 'Picked').length,
                color: 'text-indigo-600',
              },
              {
                label: 'Shipped / Billed',
                val: ordersData.filter(
                  (o) =>
                    ['Shipped', 'Delivered'].includes(o.status) ||
                    (o.status === 'Billed' && hasDatabaseOrderId(o))
                ).length,
                color: 'text-emerald-600',
              },
            ].map((stat, i) => (
              <div
                key={i}
                className="bg-white/50 border border-white/60 p-3 rounded-2xl backdrop-blur-md shadow-sm transition-all hover:bg-white/70"
              >
                <p className="text-[10px] uppercase font-black text-slate-400">{stat.label}</p>
                <p className={`text-xl font-black ${stat.color}`}>{stat.val}</p>
              </div>
            ))}
          </div>

          {/* ORDER FILTER PANEL */}
          <div className="bg-white/50 backdrop-blur-2xl border border-white/70 p-3 sm:p-4 rounded-3xl flex flex-col gap-3 shadow-sm shrink-0">
            {/* Row 1: Search + Source Quick-Filter Pills + Clear Button */}
            <div className="flex flex-col xl:flex-row gap-2.5 xl:items-center justify-between">
              <div className="relative flex-1 min-w-0">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
                <input
                  className="w-full pl-9 pr-8 py-2 rounded-xl border border-slate-200 bg-white/80 text-xs sm:text-sm font-bold text-slate-800 placeholder:text-slate-400 outline-none focus:ring-2 focus:ring-brand-gold/40 focus:border-brand-gold/60 transition-all shadow-xs"
                  placeholder="Search Order #, Woo/Legacy #, Brand, Shopper, SKU, Tracking..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 rounded-lg"
                    title="Clear search"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <div className="inline-flex items-center p-1 bg-slate-100/90 border border-slate-200/70 rounded-xl gap-0.5 overflow-x-auto max-w-full">
                  {SOURCE_TABS.map((tab) => {
                    const isActive = filters.orderSource === tab.id;
                    const count = sourceCounts[tab.id] || 0;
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
                          className={`px-1.5 py-0.2 rounded-md text-[9px] font-black ${
                            isActive
                              ? 'bg-white/15 text-brand-gold'
                              : 'bg-slate-200/80 text-slate-600'
                          }`}
                        >
                          {count}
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

            {/* Row 2: Responsive Dropdown & Date Filters */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-2 border-t border-slate-200/60 pt-3">
              <div className="relative min-w-0">
                <Package className="absolute left-2.5 top-1/2 -translate-y-1/2 text-brand-gold pointer-events-none" size={13} />
                <select
                  className={selectClass}
                  value={filters.orderType}
                  onChange={(e) => setFilters({ ...filters, orderType: e.target.value })}
                  title="Filter by Order Type"
                >
                  <option value="All">All Types</option>
                  <option value="WEBORD">WEBORD</option>
                  <option value="PRODUCTION">PRODUCTION</option>
                  <option value="SCRAP">SCRAP</option>
                  <option value="TRADESHOW">TRADESHOW</option>
                  <option value="TRANSFER">TRANSFER</option>
                </select>
                <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" size={13} />
              </div>

              <div className="relative min-w-0">
                <Briefcase className="absolute left-2.5 top-1/2 -translate-y-1/2 text-brand-gold pointer-events-none" size={13} />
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
                <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" size={13} />
              </div>

              <div className="relative min-w-0">
                <Building2 className="absolute left-2.5 top-1/2 -translate-y-1/2 text-brand-gold pointer-events-none" size={13} />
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
                <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" size={13} />
              </div>

              <div className="relative min-w-0">
                <User className="absolute left-2.5 top-1/2 -translate-y-1/2 text-brand-gold pointer-events-none" size={13} />
                <select
                  className={selectClass}
                  value={filters.user}
                  onChange={(e) => setFilters({ ...filters, user: e.target.value })}
                  title="Filter by Shopper / Recipient"
                >
                  <option value="All">All Shoppers</option>
                  {uniqueShoppers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
                <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" size={13} />
              </div>

              <div className="relative min-w-0">
                <Calendar className="absolute left-2.5 top-1/2 -translate-y-1/2 text-brand-gold pointer-events-none" size={13} />
                <input
                  type="date"
                  className={dateInputClass}
                  value={filters.dateStart}
                  max={filters.dateEnd || undefined}
                  onChange={(e) => setFilters({ ...filters, dateStart: e.target.value })}
                  title="From Date"
                  aria-label="From Date"
                />
              </div>

              <div className="relative min-w-0">
                <Calendar className="absolute left-2.5 top-1/2 -translate-y-1/2 text-brand-gold pointer-events-none" size={13} />
                <input
                  type="date"
                  className={dateInputClass}
                  value={filters.dateEnd}
                  min={filters.dateStart || undefined}
                  onChange={(e) => setFilters({ ...filters, dateEnd: e.target.value })}
                  title="To Date"
                  aria-label="To Date"
                />
              </div>
            </div>
          </div>

          <div className="flex-1 min-h-0 flex flex-col bg-white/60 backdrop-blur-2xl border border-white/80 rounded-[2rem] overflow-hidden shadow-[0_8px_30px_rgba(0,0,0,0.04)] relative">
            {ordersStatus === 'failed' ? (
              <div className="m-5 bg-red-50 text-red-600 p-6 rounded-3xl text-center text-sm font-bold border border-red-200 shadow-sm">
                Failed to load orders: {ordersError}
              </div>
            ) : (
              <div className="flex-1 flex flex-col overflow-hidden">
                <div className="flex-1 overflow-y-auto custom-scrollbar">
                  <table className="w-full text-left border-collapse text-xs whitespace-nowrap min-w-[1000px]">
                    <thead className="sticky top-0 bg-slate-50/90 backdrop-blur-xl z-10 shadow-[0_1px_2px_rgba(0,0,0,0.05)] border-b border-slate-200/60">
                      <tr className="text-[10px] uppercase font-black text-slate-400 tracking-widest">
                        <th className="p-4 w-12 text-center">
                          <input
                            type="checkbox"
                            className="rounded border-slate-300 text-brand-gold focus:ring-brand-gold cursor-pointer"
                            checked={
                              paginatedOrders.length > 0 &&
                              selectedOrders.length === paginatedOrders.length
                            }
                            onChange={handleSelectAll}
                          />
                        </th>
                        <th className="p-4">Order Reference</th>
                        <th className="p-4">Date Logged</th>
                        <th className="p-4">Customer & Origin</th>
                        <th className="p-4">Shopper & Dest.</th>
                        <th className="p-4">Assets</th>
                        {canViewCosts && <th className="p-4 text-right">Shipping</th>}
                        {canViewCosts && <th className="p-4 text-right">Processing</th>}
                        {canViewCosts && <th className="p-4 text-right">Total</th>}
                        <th className="p-4">Status</th>
                        <th className="p-4 text-right pr-6">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100/80">
                      {paginatedOrders.length > 0 ? (
                        paginatedOrders.map((order) => {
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

                          const divRef = order.division;
                          const divisionObj = divisionsData.find((d) => d._id === (divRef?._id || divRef));
                          const displayDivision = divisionObj
                            ? divisionObj.divisionName
                            : order.division?.divisionName || 'Unassigned Branch';

                          const shopperName = getOrderShopperLabel(order);
                          const currentStatus = order.status || 'New';
                          const orderSource = getOrderSourceKey(order);
                          const isImportingThis = importingShipmentId === order._id;

                          return (
                            <tr
                              key={order._id}
                              className="hover:bg-white/80 transition-colors group cursor-pointer"
                              onClick={() => handleRowClick(order)}
                            >
                              <td className="p-4 text-center" onClick={(e) => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  className="rounded border-slate-300 text-brand-gold focus:ring-brand-gold cursor-pointer"
                                  checked={selectedOrders.includes(order._id)}
                                  onChange={() => toggleSelect(order._id)}
                                />
                              </td>
                              <td className="p-4">
                                <div className="font-black text-slate-800 text-sm group-hover:text-brand-gold transition-colors flex items-center gap-2">
                                  {order.orderNumber && order.orderNumber !== '-' ? (
                                    <span>{order.orderNumber}</span>
                                  ) : (
                                    <span className="text-xs italic font-bold text-yellow-600">
                                      TBA
                                    </span>
                                  )}
                                  {orderSource !== 'COBRA' ? (
                                    <span
                                      className={`text-[8px] font-bold px-1.5 py-0.5 rounded uppercase tracking-widest border ${getSourceBadgeStyle(
                                        orderSource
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
                                <div className="text-[9px] font-bold text-slate-400 uppercase tracking-widest mt-0.5 flex items-center gap-1">
                                  <Layers size={10} /> {displayDivision}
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
                                    currentStatus
                                  )}`}
                                  title={order.qtyLimitExceeds ? 'Quantity limit exceeded flag is active.' : ''}
                                >
                                  {currentStatus}
                                  {order.qtyLimitExceeds && (
                                    <AlertTriangle size={10} className="shrink-0 text-amber-500" />
                                  )}
                                </span>
                              </td>
                              <td className="p-4 text-right pr-6" onClick={(e) => e.stopPropagation()}>
                                {!order.isNetSuite && !order.isShipStationWoo ? (
                                  <div className="flex items-center justify-end gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                                    {(currentStatus === 'Pending' || order.qtyLimitExceeds) && canReleaseOrder && (
                                      <button
                                        onClick={(e) => {
                                          e.preventDefault();
                                          handleReleaseOrder(order._id);
                                        }}
                                        disabled={isReleasing === order._id}
                                        className="p-1.5 text-slate-400 bg-white border border-slate-200 rounded-lg hover:text-emerald-600 hover:border-emerald-200 hover:bg-emerald-50 shadow-sm transition-all"
                                        title="Release Order"
                                      >
                                        {isReleasing === order._id ? (
                                          <Loader2 size={14} className="animate-spin" />
                                        ) : (
                                          <Unlock size={14} />
                                        )}
                                      </button>
                                    )}
                                    <button
                                      onClick={() => openQuickEdit(order)}
                                      className="p-1.5 text-slate-400 bg-white border border-slate-200 rounded-lg hover:text-blue-600 hover:border-blue-200 hover:bg-blue-50 shadow-sm transition-all"
                                      title="Update Status"
                                    >
                                      <Edit2 size={14} />
                                    </button>
                                    <button
                                      onClick={() => navigate(`/orders/edit/${order._id}`)}
                                      className="p-1.5 text-slate-400 bg-white border border-slate-200 rounded-lg hover:text-amber-600 hover:border-amber-200 hover:bg-amber-50 shadow-sm transition-all"
                                      title="Full Edit"
                                    >
                                      <FileText size={14} />
                                    </button>
                                    <button
                                      onClick={() => handleDeleteOrder(order._id, order.orderNumber)}
                                      className="p-1.5 text-slate-400 bg-white border border-slate-200 rounded-lg hover:text-red-600 hover:border-red-200 hover:bg-red-50 shadow-sm transition-all"
                                      title="Delete Order"
                                    >
                                      <Trash2 size={14} />
                                    </button>
                                  </div>
                                ) : order.isShipStationWoo ? (
                                  <div className="flex items-center justify-end gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                                    <button
                                      onClick={() => handleImportWooOrder(order)}
                                      disabled={Boolean(importingShipmentId)}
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
                                  <div className="flex items-center justify-end gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                                    <button
                                      onClick={() => navigate(`/netsuite/orders/${order._id}`)}
                                      className="px-3 py-1.5 text-brand-gold bg-slate-900 rounded-lg text-[10px] font-black uppercase tracking-widest hover:bg-slate-800 shadow-sm transition-all whitespace-nowrap"
                                    >
                                      Process
                                    </button>
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      ) : (
                        <tr>
                          <td colSpan={canViewCosts ? 11 : 8} className="py-24 text-center text-slate-400 border-none">
                            <Package className="mx-auto mb-4 text-slate-300" size={56} strokeWidth={1} />
                            <p className="text-sm font-black uppercase tracking-widest mb-1 text-slate-500">
                              No Orders Found
                            </p>
                            <p className="text-xs font-bold text-slate-400">
                              Try adjusting your filters or search query.
                            </p>
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* PAGINATION CONTROLS */}
                {filteredOrders.length > 0 && (
                  <div className="flex items-center justify-between p-4 border-t border-slate-200/60 bg-slate-50/50 shrink-0">
                    <div className="text-xs font-medium text-slate-500">
                      Showing{' '}
                      <span className="font-bold text-slate-800">
                        {(currentPage - 1) * ITEMS_PER_PAGE + 1}
                      </span>{' '}
                      to{' '}
                      <span className="font-bold text-slate-800">
                        {Math.min(currentPage * ITEMS_PER_PAGE, filteredOrders.length)}
                      </span>{' '}
                      of <span className="font-bold text-slate-800">{filteredOrders.length}</span> orders
                    </div>
                    <div className="flex items-center gap-4">
                      <button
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
                        onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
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

      <AnimatePresence>
        {selectedOrders.length > 0 && !isPrintModalOpen && (
          <motion.div
            initial={{ opacity: 0, y: 50, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 50, scale: 0.95 }}
            className="fixed bottom-8 left-1/2 -translate-x-1/2 z-50 bg-slate-900 text-white px-6 py-4 rounded-2xl shadow-2xl border border-slate-700 flex items-center gap-6"
          >
            <div className="flex items-center gap-3">
              <div className="bg-brand-gold text-slate-900 w-8 h-8 rounded-full flex items-center justify-center font-black text-xs shadow-inner">
                {selectedOrders.length}
              </div>
              <span className="text-[10px] font-black tracking-widest uppercase text-slate-300">
                Orders Selected
              </span>
            </div>

            <div className="w-px h-8 bg-slate-700"></div>

            <div className="flex gap-2">
              <button
                onClick={() => setIsPrintModalOpen(true)}
                className="flex items-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all shadow-lg"
              >
                <Printer size={14} /> Print Slips & Pick
              </button>
              <button
                onClick={handleBulkExport}
                className="flex items-center gap-2 px-4 py-2.5 bg-white/10 hover:bg-white/20 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all"
              >
                <FileText size={14} /> Export CSV
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {isPrintModalOpen && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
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
                {ordersData.filter(
                  (o) =>
                    selectedOrders.includes(o._id) &&
                    hasDatabaseOrderId(o) &&
                    (o.status === 'New' || o.status === 'Pending')
                ).length > 0 ? (
                  <>
                    {' '}
                    Once generated, eligible New/Pending COBRA orders will be marked as{' '}
                    <strong className="text-indigo-600 bg-indigo-50 px-1 rounded">Picked</strong>.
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
                      <Printer size={16} /> Generate & Pick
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
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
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
                  <h2 className="text-lg font-black text-slate-900 tracking-tight">Quick Update</h2>
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1">
                    Order {editingOrder.orderNumber}
                  </p>
                </div>
                <button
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
                      onChange={(e) => setEditingOrder({ ...editingOrder, status: e.target.value })}
                      disabled={isSubmitting}
                    >
                      <option value="New">New</option>
                      <option value="Pending">Pending</option>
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
                      onChange={(e) => setEditingOrder({ ...editingOrder, orderType: e.target.value })}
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
                    onChange={(e) => setEditingOrder({ ...editingOrder, notes: e.target.value })}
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
    </div>
  );
}