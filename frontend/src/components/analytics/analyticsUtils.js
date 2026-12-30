export const PROCESSED_STATUSES = new Set([
  'Picked',
  'Shipped',
  'Delivered',
  'Billed',
]);

export const SHIPPED_STATUSES = new Set(['Shipped', 'Delivered', 'Billed']);
export const ERROR_STATUSES = new Set(['Cancelled', 'Hold', 'Backorder']);

export const STATUS_PIPELINE_ORDER = [
  'New',
  'Pending',
  'Backorder',
  'Picked',
  'Shipped',
  'Delivered',
  'Billed',
  'Hold',
  'Cancelled',
];

export const hasOrderError = (order) => {
  const status = order?.status || 'New';
  return (
    ERROR_STATUSES.has(status) ||
    Boolean(order?.qtyLimitExceeds) ||
    Boolean(order?.hasError)
  );
};

export const isProcessedWithoutError = (order) => {
  const status = order?.status || 'New';
  return PROCESSED_STATUSES.has(status) && !hasOrderError(order);
};

export const toDateKey = (dateVal) => {
  if (!dateVal) return '';
  const d = new Date(dateVal);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export const addDays = (dateStr, days) => {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + days);
  return toDateKey(d);
};

export const getDaysDiffInclusive = (startStr, endStr) => {
  const s = new Date(`${startStr}T00:00:00`);
  const e = new Date(`${endStr}T00:00:00`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e < s) return 1;
  return Math.floor((e - s) / (1000 * 60 * 60 * 24)) + 1;
};

export const getPresetRange = (preset) => {
  const today = new Date();
  const end = toDateKey(today);

  if (preset === 'today') {
    return { start: end, end };
  }
  if (preset === '7d') {
    const start = new Date(today);
    start.setDate(today.getDate() - 6);
    return { start: toDateKey(start), end };
  }
  if (preset === '30d') {
    const start = new Date(today);
    start.setDate(today.getDate() - 29);
    return { start: toDateKey(start), end };
  }
  if (preset === 'this_month') {
    const start = new Date(today.getFullYear(), today.getMonth(), 1);
    return { start: toDateKey(start), end };
  }
  if (preset === 'last_month') {
    const start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    const lastDay = new Date(today.getFullYear(), today.getMonth(), 0);
    return { start: toDateKey(start), end: toDateKey(lastDay) };
  }
  if (preset === 'ytd') {
    const start = new Date(today.getFullYear(), 0, 1);
    return { start: toDateKey(start), end };
  }
  return {
    start: toDateKey(new Date(today.getFullYear(), today.getMonth(), 1)),
    end,
  };
};

const TIMEFRAME_STORAGE_KEY = 'cobra_analytics_timeframe';

export const loadSavedTimeframe = () => {
  const fallbackRange = getPresetRange('30d');
  const fallback = {
    activePreset: '30d',
    startDate: fallbackRange.start,
    endDate: fallbackRange.end,
    dateBasis: 'createdAt',
  };

  try {
    const raw = sessionStorage.getItem(TIMEFRAME_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    const preset = parsed?.activePreset || '30d';
    const dateBasis = parsed?.dateBasis === 'shippedAt' ? 'shippedAt' : 'createdAt';

    if (preset !== 'custom') {
      const fresh = getPresetRange(preset);
      return {
        activePreset: preset,
        startDate: fresh.start,
        endDate: fresh.end,
        dateBasis,
      };
    }

    return {
      activePreset: 'custom',
      startDate: parsed.startDate || fallbackRange.start,
      endDate: parsed.endDate || fallbackRange.end,
      dateBasis,
    };
  } catch {
    return fallback;
  }
};

export const saveTimeframe = ({ activePreset, startDate, endDate, dateBasis }) => {
  try {
    sessionStorage.setItem(
      TIMEFRAME_STORAGE_KEY,
      JSON.stringify({ activePreset, startDate, endDate, dateBasis }),
    );
  } catch {
    // Ignore storage quota / privacy mode errors
  }
};


export const formatCurrency = (val) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 2,
  }).format(Number(val) || 0);

export const formatCompactCurrency = (val) => {
  const num = Number(val) || 0;
  if (Math.abs(num) >= 1_000_000) return `$${(num / 1_000_000).toFixed(2)}M`;
  if (Math.abs(num) >= 10_000) return `$${(num / 1_000).toFixed(1)}K`;
  return formatCurrency(num);
};

export const formatDelta = (current, previous) => {
  if (!previous && !current) {
    return { label: '0.0%', positive: true, neutral: true };
  }
  if (!previous && current > 0) {
    return { label: '+100%', positive: true, neutral: false };
  }
  const pct = ((current - previous) / previous) * 100;
  return {
    label: `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`,
    positive: pct >= 0,
    neutral: pct === 0,
  };
};

export const getStatusColor = (status) => {
  switch (status) {
    case 'Shipped':
    case 'Delivered':
    case 'Billed':
      return 'bg-emerald-500';
    case 'Picked':
      return 'bg-indigo-500';
    case 'New':
      return 'bg-blue-500';
    case 'Pending':
      return 'bg-amber-500';
    case 'Backorder':
      return 'bg-orange-500';
    case 'Hold':
    case 'Cancelled':
      return 'bg-rose-500';
    default:
      return 'bg-slate-400';
  }
};

export const getAvailableOrderStatuses = (
  orders = [],
  { customerId = 'All', divisionId = 'All', source = 'All' } = {},
) => {
  const found = new Set();

  orders.forEach((o) => {
    const cId = String(o.customer?._id || o.customer || '');
    if (customerId !== 'All' && cId !== String(customerId)) return;

    if (divisionId !== 'All') {
      const dId = String(o.division?._id || o.division || '');
      if (dId !== String(divisionId)) return;
    }

    if (source !== 'All') {
      const src = String(o.orderSource || 'COBRA').toUpperCase();
      if (src !== source) return;
    }

    found.add(o.status || 'New');
  });

  return Array.from(found).sort((a, b) => {
    const ia = STATUS_PIPELINE_ORDER.indexOf(a);
    const ib = STATUS_PIPELINE_ORDER.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
};

const getOrderPieces = (order) =>
  Array.isArray(order?.items)
    ? order.items.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0)
    : 0;

export const computeAnalytics = ({
  orders = [],
  receivingLogs = [],
  inventory = [],
  customers = [],
  divisions = [],
  startDate,
  endDate,
  selectedCustomer = 'All',
  selectedDivision = 'All',
  selectedSource = 'All',
  selectedStatus = 'All',
  dateBasis = 'createdAt',
}) => {
  const safeStart = startDate || '1970-01-01';
  const safeEnd = endDate || toDateKey(new Date());
  const periodDays = getDaysDiffInclusive(safeStart, safeEnd);

  const prevEnd = addDays(safeStart, -1);
  const prevStart = addDays(prevEnd, -(periodDays - 1));

  const customerNameMap = new Map();
  customers.forEach((c) => {
    if (c?._id) customerNameMap.set(String(c._id), c.customerName || 'Unknown');
  });
  orders.forEach((o) => {
    const id = String(o.customer?._id || o.customer || '');
    if (id && !customerNameMap.has(id)) {
      customerNameMap.set(id, o.customer?.customerName || 'Unknown');
    }
  });

  const divisionNameMap = new Map();
  divisions.forEach((d) => {
    if (d?._id) divisionNameMap.set(String(d._id), d.divisionName || 'Unknown');
  });
  orders.forEach((o) => {
    const id = String(o.division?._id || o.division || '');
    if (id && !divisionNameMap.has(id)) {
      divisionNameMap.set(id, o.division?.divisionName || 'Unknown');
    }
  });

  const matchesScope = (record, isOrder = false) => {
    const custId = String(record.customer?._id || record.customer || '');
    if (selectedCustomer !== 'All' && custId !== String(selectedCustomer)) {
      return false;
    }
    if (selectedDivision !== 'All') {
      const divId = String(record.division?._id || record.division || '');
      if (divId !== String(selectedDivision)) return false;
    }
    if (isOrder) {
      if (selectedSource !== 'All') {
        const src = String(record.orderSource || 'COBRA').toUpperCase();
        if (src !== selectedSource) return false;
      }
      if (selectedStatus !== 'All') {
        const st = record.status || 'New';
        if (st !== selectedStatus) return false;
      }
    }
    return true;
  };

  const getOrderDateKey = (order) => {
    if (dateBasis === 'shippedAt') {
      return toDateKey(order.shippedAt || order.shipmentCreatedAt);
    }
    return toDateKey(order.createdAt);
  };

  const periodOrders = [];
  const prevPeriodOrders = [];

  orders.forEach((o) => {
    if (!matchesScope(o, true)) return;
    const dKey = getOrderDateKey(o);
    if (!dKey) return;

    if (dKey >= safeStart && dKey <= safeEnd) {
      periodOrders.push(o);
    } else if (dKey >= prevStart && dKey <= prevEnd) {
      prevPeriodOrders.push(o);
    }
  });

  const periodReceiving = [];
  const prevPeriodReceiving = [];

  receivingLogs.forEach((r) => {
    if (!matchesScope(r, false)) return;
    const dKey = toDateKey(r.dateReceived || r.createdAt);
    if (!dKey) return;

    if (dKey >= safeStart && dKey <= safeEnd) {
      periodReceiving.push(r);
    } else if (dKey >= prevStart && dKey <= prevEnd) {
      prevPeriodReceiving.push(r);
    }
  });

  const scopedInventory = inventory.filter((inv) => matchesScope(inv, false));

  let processedOrdersCount = 0;
  let errorFreeProcessedCount = 0;
  let errorOrdersCount = 0;
  let shippedOrdersCount = 0;
  let openOrdersCount = 0;
  let cancelledOrdersCount = 0;
  let rushOrdersCount = 0;
  let intlOrdersCount = 0;

  let totalProcessingRevenue = 0;
  let totalShippingRevenue = 0;
  let totalWeightLbs = 0;
  let totalLineItems = 0;
  let totalBoxes = 0;
  let totalCartons = 0;
  let totalPallets = 0;
  let totalUnitsPicked = 0;
  let processedPiecesCount = 0;

  const feeTotals = {
    baseFee: { amount: 0, orderCount: 0 },
    weightSurcharge: { amount: 0, orderCount: 0 },
    lineItemSurcharge: { amount: 0, orderCount: 0 },
    packageSurcharge: { amount: 0, orderCount: 0 },
    pieceSurcharge: { amount: 0, orderCount: 0 },
    cartonSurcharge: { amount: 0, orderCount: 0 },
    palletFee: { amount: 0, orderCount: 0 },
    suppliedPalletFeeRate: { amount: 0, orderCount: 0 },
    rushFee: { amount: 0, orderCount: 0 },
    internationalFee: { amount: 0, orderCount: 0 },
  };

  let fulfillmentHoursSum = 0;
  let fulfillmentHoursSamples = 0;

  const statusCounts = {};
  const sourceCounts = { COBRA: 0, NETSUITE: 0, WOOCOMMERCE: 0 };
  const customerMap = new Map();
  const divisionMap = new Map();

  const ensureCustomerEntry = (custId, fallbackName) => {
    const key = String(custId || 'unassigned');
    if (!customerMap.has(key)) {
      customerMap.set(key, {
        id: key,
        name: customerNameMap.get(key) || fallbackName || 'Unassigned',
        totalOrders: 0,
        processedOrders: 0,
        errorFreeProcessed: 0,
        errorOrders: 0,
        totalPieces: 0,
        processingRevenue: 0,
        shippingRevenue: 0,
        receivingRevenue: 0,
        receivingLogs: 0,
        inventoryValue: 0,
        skuCount: 0,
      });
    }
    return customerMap.get(key);
  };

  const ensureDivisionEntry = (divId, fallbackName) => {
    const key = String(divId || 'unassigned');
    if (!divisionMap.has(key)) {
      divisionMap.set(key, {
        id: key,
        name: divisionNameMap.get(key) || fallbackName || 'Unassigned',
        totalOrders: 0,
        processedOrders: 0,
        errorFreeProcessed: 0,
        errorOrders: 0,
        totalPieces: 0,
        processingRevenue: 0,
        shippingRevenue: 0,
        receivingRevenue: 0,
        inventoryValue: 0,
      });
    }
    return divisionMap.get(key);
  };

  periodOrders.forEach((o) => {
    const status = o.status || 'New';
    const source = String(o.orderSource || 'COBRA').toUpperCase();
    const isProcessed = PROCESSED_STATUSES.has(status);
    const isError = hasOrderError(o);
    const isCleanProcessed = isProcessedWithoutError(o);
    const isShipped = SHIPPED_STATUSES.has(status);
    const orderPieces = getOrderPieces(o);

    statusCounts[status] = (statusCounts[status] || 0) + 1;
    sourceCounts[source] = (sourceCounts[source] || 0) + 1;

    if (isProcessed) processedOrdersCount += 1;
    if (isCleanProcessed) {
      errorFreeProcessedCount += 1;
      processedPiecesCount += orderPieces;
    }
    if (isError) errorOrdersCount += 1;
    if (isShipped) shippedOrdersCount += 1;
    if (status === 'Cancelled') cancelledOrdersCount += 1;
    if (!isProcessed && status !== 'Cancelled') openOrdersCount += 1;

    if (o.isRushOrder) rushOrdersCount += 1;
    if (o.isInternational) intlOrdersCount += 1;

    const pf = o.processingFees || {};
    const procFee = Number(pf.totalProcessingFee) || 0;
    const shipCost = Number(o.shippingDetails?.shippingCost) || 0;

    if (status !== 'Cancelled') {
      totalProcessingRevenue += procFee;
      totalShippingRevenue += shipCost;

      const orderBoxes =
        Number(o.shippingDetails?.totalBoxes) ||
        (Array.isArray(o.shippingDetails?.packages)
          ? o.shippingDetails.packages.length
          : 0);
      totalBoxes += orderBoxes;
      totalCartons += Number(o.shippingDetails?.cartoons) || 0;
      totalPallets += Number(o.shippingDetails?.pallets) || 0;
      totalWeightLbs += (Number(o.shippingDetails?.totalWeightOunces) || 0) / 16;

      if (Array.isArray(o.items)) {
        totalLineItems += o.items.length;
        totalUnitsPicked += orderPieces;
      }

      const addFee = (key, rawVal) => {
        const val = Number(rawVal) || 0;
        feeTotals[key].amount += val;
        if (val > 0) feeTotals[key].orderCount += 1;
      };

      addFee('baseFee', pf.baseFee);
      addFee('weightSurcharge', pf.weightSurcharge);
      addFee('lineItemSurcharge', pf.lineItemSurcharge);
      addFee('packageSurcharge', pf.packageSurcharge);
      addFee('pieceSurcharge', pf.pieceSurcharge);
      addFee('cartonSurcharge', pf.cartonSurcharge);
      addFee('palletFee', pf.palletFee);
      addFee(
        'suppliedPalletFeeRate',
        pf.suppliedPalletFeeRate ?? pf.palletFees ?? 0,
      );
      addFee('rushFee', pf.rushFee);
      addFee('internationalFee', pf.internationalFee);
    }

    if (o.createdAt && o.shippedAt) {
      const hrs =
        (new Date(o.shippedAt).getTime() - new Date(o.createdAt).getTime()) /
        (1000 * 60 * 60);
      if (hrs >= 0 && hrs < 24 * 60) {
        fulfillmentHoursSum += hrs;
        fulfillmentHoursSamples += 1;
      }
    }

    const custId = o.customer?._id || o.customer;
    const cEntry = ensureCustomerEntry(custId, o.customer?.customerName);
    cEntry.totalOrders += 1;
    if (isProcessed) cEntry.processedOrders += 1;
    if (isCleanProcessed) cEntry.errorFreeProcessed += 1;
    if (isError) cEntry.errorOrders += 1;
    if (status !== 'Cancelled') {
      cEntry.totalPieces += orderPieces;
      cEntry.processingRevenue += procFee;
      cEntry.shippingRevenue += shipCost;
    }

    const divId = o.division?._id || o.division;
    const dEntry = ensureDivisionEntry(divId, o.division?.divisionName);
    dEntry.totalOrders += 1;
    if (isProcessed) dEntry.processedOrders += 1;
    if (isCleanProcessed) dEntry.errorFreeProcessed += 1;
    if (isError) dEntry.errorOrders += 1;
    if (status !== 'Cancelled') {
      dEntry.totalPieces += orderPieces;
      dEntry.processingRevenue += procFee;
      dEntry.shippingRevenue += shipCost;
    }
  });

  const activeOrdersCount = Math.max(
    0,
    periodOrders.length - cancelledOrdersCount,
  );
  const avgDivisor = Math.max(1, activeOrdersCount);

  const feeBreakdown = [
    {
      key: 'baseFee',
      label: 'Base Processing',
      feeLabel: 'Base Processing Fee',
      volume: activeOrdersCount,
      unit: 'orders',
      avgPerOrder: 1,
      amount: feeTotals.baseFee.amount,
      orderCount: feeTotals.baseFee.orderCount,
      metricLabel: `${activeOrdersCount.toLocaleString()} active orders`,
    },
    {
      key: 'pieceSurcharge',
      label: 'Pieces',
      feeLabel: 'Piece Surcharge',
      volume: totalUnitsPicked,
      unit: 'pcs',
      avgPerOrder: totalUnitsPicked / avgDivisor,
      amount: feeTotals.pieceSurcharge.amount,
      orderCount: feeTotals.pieceSurcharge.orderCount,
      metricLabel: `${totalUnitsPicked.toLocaleString()} total pieces`,
    },
    {
      key: 'lineItemSurcharge',
      label: 'Line Items',
      feeLabel: 'Line Item Surcharge',
      volume: totalLineItems,
      unit: 'lines',
      avgPerOrder: totalLineItems / avgDivisor,
      amount: feeTotals.lineItemSurcharge.amount,
      orderCount: feeTotals.lineItemSurcharge.orderCount,
      metricLabel: `${totalLineItems.toLocaleString()} total line items`,
    },
    {
      key: 'packageSurcharge',
      label: 'Packages / Boxes',
      feeLabel: 'Package Surcharge',
      volume: totalBoxes,
      unit: 'boxes',
      avgPerOrder: totalBoxes / avgDivisor,
      amount: feeTotals.packageSurcharge.amount,
      orderCount: feeTotals.packageSurcharge.orderCount,
      metricLabel: `${totalBoxes.toLocaleString()} total packages`,
    },
    {
      key: 'cartonSurcharge',
      label: 'Cartons',
      feeLabel: 'Carton Surcharge',
      volume: totalCartons,
      unit: 'cartons',
      avgPerOrder: totalCartons / avgDivisor,
      amount: feeTotals.cartonSurcharge.amount,
      orderCount: feeTotals.cartonSurcharge.orderCount,
      metricLabel: `${totalCartons.toLocaleString()} cartons`,
    },
    {
      key: 'weightSurcharge',
      label: 'Weight',
      feeLabel: 'Weight Surcharge',
      volume: Number(totalWeightLbs.toFixed(1)),
      unit: 'lbs',
      avgPerOrder: totalWeightLbs / avgDivisor,
      amount: feeTotals.weightSurcharge.amount,
      orderCount: feeTotals.weightSurcharge.orderCount,
      metricLabel: `${totalWeightLbs.toLocaleString(undefined, { maximumFractionDigits: 1 })} total lbs`,
    },
    {
      key: 'palletFee',
      label: 'Pallets Processed',
      feeLabel: 'Pallet Processing Fee',
      volume: totalPallets,
      unit: 'pallets',
      avgPerOrder: totalPallets / avgDivisor,
      amount: feeTotals.palletFee.amount,
      orderCount: feeTotals.palletFee.orderCount,
      metricLabel: `${totalPallets.toLocaleString()} pallets processed`,
    },
    {
      key: 'suppliedPalletFeeRate',
      label: 'Supplied Wood Pallets',
      feeLabel: 'Supplied Pallet Fee Rate',
      volume: totalPallets,
      unit: 'pallets',
      avgPerOrder: totalPallets / avgDivisor,
      amount: feeTotals.suppliedPalletFeeRate.amount,
      orderCount: feeTotals.suppliedPalletFeeRate.orderCount,
      metricLabel: `${totalPallets.toLocaleString()} wooden pallets supplied`,
    },
    {
      key: 'rushFee',
      label: 'Rush Orders',
      feeLabel: 'Rush Surcharge',
      volume: rushOrdersCount,
      unit: 'orders',
      avgPerOrder: rushOrdersCount / avgDivisor,
      amount: feeTotals.rushFee.amount,
      orderCount: feeTotals.rushFee.orderCount,
      metricLabel: `${rushOrdersCount.toLocaleString()} rush orders`,
    },
    {
      key: 'internationalFee',
      label: 'International Orders',
      feeLabel: 'International Surcharge',
      volume: intlOrdersCount,
      unit: 'orders',
      avgPerOrder: intlOrdersCount / avgDivisor,
      amount: feeTotals.internationalFee.amount,
      orderCount: feeTotals.internationalFee.orderCount,
      metricLabel: `${intlOrdersCount.toLocaleString()} international orders`,
    },
  ].map((item) => ({
    ...item,
    sharePct:
      totalProcessingRevenue > 0
        ? (item.amount / totalProcessingRevenue) * 100
        : 0,
  }));

  // Previous period comparison
  let prevErrorFreeCount = 0;
  let prevBillingRevenue = 0;
  let prevTotalPieces = 0;
  prevPeriodOrders.forEach((o) => {
    const st = o.status || 'New';
    if (isProcessedWithoutError(o)) prevErrorFreeCount += 1;
    if (st !== 'Cancelled') {
      prevTotalPieces += getOrderPieces(o);
      prevBillingRevenue +=
        (Number(o.processingFees?.totalProcessingFee) || 0) +
        (Number(o.shippingDetails?.shippingCost) || 0);
    }
  });

  // Receiving Metrics
  let totalReceivingRevenue = 0;
  let totalReceivingUnits = 0;
  let totalReceivingPallets = 0;

  periodReceiving.forEach((r) => {
    const charge = Number(r.totalCharge) || 0;
    totalReceivingRevenue += charge;
    totalReceivingUnits += Number(r.quantity) || 0;
    totalReceivingPallets +=
      (Number(r.palletsReceived) || 0) + (Number(r.suppliedPallets) || 0);

    const custId = r.customer?._id || r.customer;
    const cEntry = ensureCustomerEntry(custId, r.customer?.customerName);
    cEntry.receivingLogs += 1;
    cEntry.receivingRevenue += charge;

    const divId = r.division?._id || r.division;
    if (divId) {
      const dEntry = ensureDivisionEntry(divId, r.division?.divisionName);
      dEntry.receivingRevenue += charge;
    }
  });

  prevPeriodReceiving.forEach((r) => {
    prevBillingRevenue += Number(r.totalCharge) || 0;
  });

  // Inventory Metrics
  let totalInventoryValue = 0;
  let totalUnitsOnHand = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;

  scopedInventory.forEach((inv) => {
    const avail = Number(inv.available) || 0;
    const unitVal = Number(inv.price || inv.unitCost) || 0;
    const minQty = Number(inv.min) || 0;
    const valuation = Math.max(0, avail) * unitVal;

    totalInventoryValue += valuation;
    totalUnitsOnHand += Math.max(0, avail);
    if (avail <= 0) outOfStockCount += 1;
    else if (minQty > 0 && avail <= minQty) lowStockCount += 1;

    const custId = inv.customer?._id || inv.customer;
    const cEntry = ensureCustomerEntry(custId, inv.customer?.customerName);
    cEntry.skuCount += 1;
    cEntry.inventoryValue += valuation;

    const divId = inv.division?._id || inv.division;
    if (divId) {
      const dEntry = ensureDivisionEntry(divId, inv.division?.divisionName);
      dEntry.inventoryValue += valuation;
    }
  });

  // Time-series bucketing
  const granularity =
    periodDays <= 45 ? 'day' : periodDays <= 150 ? 'week' : 'month';

  const getBucketKey = (dateStr) => {
    if (granularity === 'day') return dateStr;
    if (granularity === 'month') return dateStr.slice(0, 7);
    const d = new Date(`${dateStr}T00:00:00`);
    const day = d.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + diff);
    return toDateKey(d);
  };

  const formatBucketLabel = (bucketKey) => {
    if (granularity === 'month') {
      const [y, m] = bucketKey.split('-');
      return new Date(Number(y), Number(m) - 1, 1).toLocaleDateString('en-US', {
        month: 'short',
        year: '2-digit',
      });
    }
    const d = new Date(`${bucketKey}T00:00:00`);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };

  const makeEmptyBucket = (key, label) => ({
    key,
    label,
    errorFree: 0,
    withError: 0,
    open: 0,
    total: 0,
    pieces: 0,
    packages: 0,
    cartons: 0,
    pallets: 0,
    weightLbs: 0,
    revenue: 0,
  });

  const bucketMap = new Map();
  if (granularity === 'day') {
    let cursor = safeStart;
    let guard = 0;
    while (cursor <= safeEnd && guard < 60) {
      bucketMap.set(cursor, makeEmptyBucket(cursor, formatBucketLabel(cursor)));
      cursor = addDays(cursor, 1);
      guard += 1;
    }
  } else if (granularity === 'week') {
    let cursor = getBucketKey(safeStart);
    let guard = 0;
    while (cursor <= safeEnd && guard < 30) {
      bucketMap.set(
        cursor,
        makeEmptyBucket(cursor, `Wk ${formatBucketLabel(cursor)}`),
      );
      cursor = addDays(cursor, 7);
      guard += 1;
    }
  } else {
    const startD = new Date(`${safeStart}T00:00:00`);
    const endD = new Date(`${safeEnd}T00:00:00`);
    const cursor = new Date(startD.getFullYear(), startD.getMonth(), 1);
    let guard = 0;
    while (cursor <= endD && guard < 36) {
      const key = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}`;
      bucketMap.set(key, makeEmptyBucket(key, formatBucketLabel(key)));
      cursor.setMonth(cursor.getMonth() + 1);
      guard += 1;
    }
  }

  periodOrders.forEach((o) => {
    const dKey = getOrderDateKey(o);
    if (!dKey) return;
    const bKey = getBucketKey(dKey);
    if (!bucketMap.has(bKey)) {
      bucketMap.set(bKey, makeEmptyBucket(bKey, formatBucketLabel(bKey)));
    }
    const bucket = bucketMap.get(bKey);
    const status = o.status || 'New';

    bucket.total += 1;
    if (isProcessedWithoutError(o)) bucket.errorFree += 1;
    else if (hasOrderError(o)) bucket.withError += 1;
    else bucket.open += 1;

    if (status !== 'Cancelled') {
      const orderBoxes =
        Number(o.shippingDetails?.totalBoxes) ||
        (Array.isArray(o.shippingDetails?.packages)
          ? o.shippingDetails.packages.length
          : 0);

      bucket.pieces += getOrderPieces(o);
      bucket.packages += orderBoxes;
      bucket.cartons += Number(o.shippingDetails?.cartoons) || 0;
      bucket.pallets += Number(o.shippingDetails?.pallets) || 0;
      bucket.weightLbs = Number(
        (
          bucket.weightLbs +
          (Number(o.shippingDetails?.totalWeightOunces) || 0) / 16
        ).toFixed(1),
      );
      bucket.revenue +=
        (Number(o.processingFees?.totalProcessingFee) || 0) +
        (Number(o.shippingDetails?.shippingCost) || 0);
    }
  });

  const timeline = Array.from(bucketMap.values());
  const maxBucketTotal = Math.max(1, ...timeline.map((b) => b.total));
  const peakBucket = timeline.reduce(
    (best, b) => (b.errorFree > (best?.errorFree ?? -1) ? b : best),
    null,
  );

  const totalBillableRevenue =
    totalProcessingRevenue + totalShippingRevenue + totalReceivingRevenue;

  const avgProcessedPerDay = errorFreeProcessedCount / Math.max(1, periodDays);
  const avgPiecesPerOrder =
    activeOrdersCount > 0 ? totalUnitsPicked / activeOrdersCount : 0;
  const avgPiecesPerDay = totalUnitsPicked / Math.max(1, periodDays);

  const handledTotal = errorFreeProcessedCount + errorOrdersCount;
  const errorFreeRate =
    handledTotal > 0 ? (errorFreeProcessedCount / handledTotal) * 100 : 0;

  const avgFulfillmentHours =
    fulfillmentHoursSamples > 0
      ? fulfillmentHoursSum / fulfillmentHoursSamples
      : null;

  const customerRows = Array.from(customerMap.values())
    .map((row) => ({
      ...row,
      totalBillable:
        row.processingRevenue + row.shippingRevenue + row.receivingRevenue,
    }))
    .sort(
      (a, b) =>
        b.totalPieces - a.totalPieces ||
        b.errorFreeProcessed - a.errorFreeProcessed,
    );

  const divisionRows = Array.from(divisionMap.values())
    .map((row) => ({
      ...row,
      totalBillable:
        row.processingRevenue + row.shippingRevenue + row.receivingRevenue,
    }))
    .sort(
      (a, b) =>
        b.totalPieces - a.totalPieces ||
        b.errorFreeProcessed - a.errorFreeProcessed,
    );

  const statusRows = Object.entries(statusCounts)
    .map(([status, count]) => ({
      status,
      count,
      pct: periodOrders.length > 0 ? (count / periodOrders.length) * 100 : 0,
    }))
    .sort((a, b) => b.count - a.count);

  return {
    periodDays,
    granularity,
    totalOrdersCount: periodOrders.length,
    activeOrdersCount,
    processedOrdersCount,
    errorFreeProcessedCount,
    errorOrdersCount,
    errorFreeRate,
    prevErrorFreeCount,
    errorFreeDelta: formatDelta(errorFreeProcessedCount, prevErrorFreeCount),
    shippedOrdersCount,
    openOrdersCount,
    cancelledOrdersCount,
    rushOrdersCount,
    intlOrdersCount,
    totalProcessingRevenue,
    totalShippingRevenue,
    totalReceivingRevenue,
    totalBillableRevenue,
    revenueDelta: formatDelta(totalBillableRevenue, prevBillingRevenue),
    totalWeightLbs,
    totalLineItems,
    totalBoxes,
    totalCartons,
    totalPallets,
    totalUnitsPicked,
    processedPiecesCount,
    prevTotalPieces,
    piecesDelta: formatDelta(totalUnitsPicked, prevTotalPieces),
    avgPiecesPerOrder,
    avgPiecesPerDay,
    feeTotals,
    feeBreakdown,
    avgProcessedPerDay,
    avgFulfillmentHours,
    receivingLogsCount: periodReceiving.length,
    totalReceivingUnits,
    totalReceivingPallets,
    totalInventoryValue,
    totalUnitsOnHand,
    totalSkuCount: scopedInventory.length,
    lowStockCount,
    outOfStockCount,
    timeline,
    maxBucketTotal,
    peakBucket,
    statusRows,
    sourceCounts,
    customerRows,
    divisionRows,
    periodOrders,
  };
};