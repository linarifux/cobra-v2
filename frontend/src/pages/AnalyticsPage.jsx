import React, { useState, useEffect, useMemo } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";
import {
  Loader2,
  BarChart3,
  TrendingUp,
  TrendingDown,
  Package,
  Truck,
  Box,
  DollarSign,
  Calendar,
  Users,
  Layers,
  AlertTriangle,
  Download,
  RefreshCw,
  ShieldCheck,
  Filter,
  ArrowUpRight,
  X,
  Boxes,
} from "lucide-react";
import { toast } from "sonner";

import { fetchOrders } from "../store/slices/orderSlice";
import { fetchReceivingLogs } from "../store/slices/receivingSlice";
import { fetchInventory } from "../store/slices/inventorySlice";
import { fetchCustomers } from "../store/slices/customerSlice";
import { fetchDivisions } from "../store/slices/divisionSlice";

import {
  getPresetRange,
  formatCurrency,
  formatCompactCurrency,
  getStatusColor,
  getAvailableOrderStatuses,
  computeAnalytics,
  loadSavedTimeframe,
  saveTimeframe,
} from "../components/analytics/analyticsUtils";
import ProcessingFeeBreakdownCard from "../components/analytics/ProcessingFeeBreakdownCard";

const CHART_METRICS = [
  { id: "pieces", label: "Pieces", unit: "pcs" },
  { id: "orders", label: "Orders", unit: "orders" },
  { id: "packages", label: "Packages", unit: "boxes" },
  { id: "cartons", label: "Cartons", unit: "cartons" },
  { id: "pallets", label: "Pallets", unit: "pallets" },
  { id: "weightLbs", label: "Weight", unit: "lbs" },
];

export default function AnalyticsPage() {
  const dispatch = useDispatch();
  const navigate = useNavigate();

  const { items: orders = [], status: ordersStatus } = useSelector(
    (state) => state.orders || {},
  );
  const { items: receivingLogs = [], status: receivingStatus } = useSelector(
    (state) => state.receiving || {},
  );
  const { items: inventory = [], status: inventoryStatus } = useSelector(
    (state) => state.inventory || {},
  );
  const { items: customers = [], status: customersStatus } = useSelector(
    (state) => state.customers || {},
  );
  const { items: divisions = [], status: divisionsStatus } = useSelector(
    (state) => state.divisions || {},
  );

  // --- FILTERS ---
  const [initialTimeframe] = useState(() => loadSavedTimeframe());
  const [activePreset, setActivePreset] = useState(
    initialTimeframe.activePreset,
  );
  const [startDate, setStartDate] = useState(initialTimeframe.startDate);
  const [endDate, setEndDate] = useState(initialTimeframe.endDate);
  const [selectedSource, setSelectedSource] = useState("All");
  const [selectedStatus, setSelectedStatus] = useState("All");
  const [dateBasis, setDateBasis] = useState(initialTimeframe.dateBasis);
  const [chartMetric, setChartMetric] = useState("pieces");
  const [hoveredBucket, setHoveredBucket] = useState(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  useEffect(() => {
    saveTimeframe({ activePreset, startDate, endDate, dateBasis });
  }, [activePreset, startDate, endDate, dateBasis]);

  useEffect(() => {
    if (ordersStatus === "idle") dispatch(fetchOrders());
    if (receivingStatus === "idle") dispatch(fetchReceivingLogs());
    if (inventoryStatus === "idle") dispatch(fetchInventory());
    if (customersStatus === "idle") dispatch(fetchCustomers());
    if (divisionsStatus === "idle") dispatch(fetchDivisions());
  }, [
    dispatch,
    ordersStatus,
    receivingStatus,
    inventoryStatus,
    customersStatus,
    divisionsStatus,
  ]);

  const isColdLoading =
    (ordersStatus === "loading" && orders.length === 0) ||
    (customersStatus === "loading" && customers.length === 0);

  const availableStatuses = useMemo(
    () =>
      getAvailableOrderStatuses(orders, {
        customerId: "All",
        divisionId: "All",
        source: selectedSource,
      }),
    [orders, selectedSource],
  );

  useEffect(() => {
    if (
      selectedStatus !== "All" &&
      !availableStatuses.includes(selectedStatus)
    ) {
      setSelectedStatus("All");
    }
  }, [availableStatuses, selectedStatus]);

  const handleApplyPreset = (preset) => {
    const range = getPresetRange(preset);
    setActivePreset(preset);
    setStartDate(range.start);
    setEndDate(range.end);
  };

  const handleRefreshAll = async () => {
    setIsRefreshing(true);
    try {
      await Promise.allSettled([
        dispatch(fetchOrders()).unwrap(),
        dispatch(fetchReceivingLogs()).unwrap(),
        dispatch(fetchInventory()).unwrap(),
        dispatch(fetchCustomers()).unwrap(),
        dispatch(fetchDivisions()).unwrap(),
      ]);
      toast.success("Analytics data refreshed.");
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleResetFilters = () => {
    handleApplyPreset("30d");
    setSelectedSource("All");
    setSelectedStatus("All");
    setDateBasis("createdAt");
  };

  const analytics = useMemo(
    () =>
      computeAnalytics({
        orders,
        receivingLogs,
        inventory,
        customers,
        divisions,
        startDate,
        endDate,
        selectedCustomer: "All",
        selectedDivision: "All",
        selectedSource,
        selectedStatus,
        dateBasis,
      }),
    [
      orders,
      receivingLogs,
      inventory,
      customers,
      divisions,
      startDate,
      endDate,
      selectedSource,
      selectedStatus,
      dateBasis,
    ],
  );

  const activeMetricMeta =
    CHART_METRICS.find((m) => m.id === chartMetric) || CHART_METRICS[0];

  const maxMetricValue = useMemo(() => {
    if (chartMetric === "orders") return analytics.maxBucketTotal;
    return Math.max(
      1,
      ...analytics.timeline.map((b) => Number(b[chartMetric]) || 0),
    );
  }, [analytics.timeline, analytics.maxBucketTotal, chartMetric]);

  const handleExportCsv = () => {
    if (analytics.customerRows.length === 0) {
      return toast.warning("No analytics data to export for this period.");
    }

    const headers = [
      "Customer",
      "Total Orders",
      "Processed Without Error",
      "Exceptions",
      "Total Pieces",
      "Processing Revenue",
      "Shipping Revenue",
      "Receiving Revenue",
      "Total Billable",
      "Inventory Valuation",
    ];

    const escapeCsv = (val) => {
      const str = String(val ?? "");
      return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
    };

    const rows = analytics.customerRows.map((r) =>
      [
        r.name,
        r.totalOrders,
        r.errorFreeProcessed,
        r.errorOrders,
        r.totalPieces,
        r.processingRevenue.toFixed(2),
        r.shippingRevenue.toFixed(2),
        r.receivingRevenue.toFixed(2),
        r.totalBillable.toFixed(2),
        r.inventoryValue.toFixed(2),
      ].map(escapeCsv),
    );

    const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `COBRA_Analytics_${startDate}_to_${endDate}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success("Analytics report exported to CSV.");
  };

  if (isColdLoading) {
    return (
      <div className="h-full flex flex-col justify-center items-center min-h-[60vh] gap-4">
        <Loader2 className="animate-spin text-brand-gold" size={36} />
        <p className="text-xs font-black text-slate-600 uppercase tracking-widest">
          Compiling Platform Analytics...
        </p>
      </div>
    );
  }

  const hasActiveFilters =
    selectedSource !== "All" ||
    selectedStatus !== "All" ||
    dateBasis !== "createdAt";

  return (
    <div className="h-full max-w-[1500px] mx-auto p-4 sm:p-6 space-y-6 animate-fade-in pb-24">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black text-slate-900 tracking-tight flex items-center gap-3">
            <BarChart3 className="text-brand-gold" size={28} />
            Operations &amp; Billing Analytics
          </h1>
          <p className="text-sm font-bold text-slate-500 mt-1">
            Platform-wide pieces volume, error-free order processing, billing,
            and per-customer drilldowns.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={isRefreshing}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl text-xs font-black uppercase tracking-widest text-slate-700 shadow-xs transition-all cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              size={14}
              className={isRefreshing ? "animate-spin text-brand-gold" : ""}
            />
            Sync
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-brand-gold rounded-xl text-xs font-black uppercase tracking-widest shadow-md transition-all cursor-pointer"
          >
            <Download size={14} /> Export CSV
          </button>
        </div>
      </div>

      {/* Customer Pages Quick Navigation */}
      {customers.length > 0 && (
        <div className="bg-white/75 backdrop-blur-xl border border-white/80 rounded-2xl p-4 shadow-xs">
          <div className="flex items-center justify-between gap-2 mb-2.5">
            <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
              <Users size={12} className="text-brand-gold" /> Customer Analytics
              Pages
            </span>
            <span className="text-[10px] font-bold text-slate-400">
              Select a customer to open their dedicated dashboard
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {customers.map((c) => (
              <button
                key={c._id}
                type="button"
                onClick={() => navigate(`/analytics/customer/${c._id}`)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-50 hover:bg-slate-900 text-slate-700 hover:text-brand-gold border border-slate-200 hover:border-slate-900 text-xs font-black transition-all cursor-pointer"
              >
                <span>{c.customerName}</span>
                <ArrowUpRight size={12} />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Filter & Timeframe Control Bar */}
      <div className="bg-slate-900 border border-slate-800 p-5 sm:p-6 rounded-3xl shadow-xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800">
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: "today", label: "Today" },
              { id: "7d", label: "Last 7 Days" },
              { id: "30d", label: "Last 30 Days" },
              { id: "this_month", label: "This Month" },
              { id: "last_month", label: "Last Month" },
              { id: "ytd", label: "Year to Date" },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => handleApplyPreset(p.id)}
                className={`px-3.5 py-1.5 rounded-xl text-[11px] font-black uppercase tracking-wider transition-all cursor-pointer ${
                  activePreset === p.id
                    ? "bg-brand-gold text-slate-900 shadow-sm"
                    : "bg-slate-800 text-slate-400 hover:text-white hover:bg-slate-700"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              Date Basis:
            </span>
            <div className="inline-flex bg-slate-800 p-1 rounded-xl border border-slate-700">
              {[
                { id: "createdAt", label: "Order Created" },
                { id: "shippedAt", label: "Shipped / Picked" },
              ].map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setDateBasis(b.id)}
                  className={`px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all cursor-pointer ${
                    dateBasis === b.id
                      ? "bg-white text-slate-900"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div>
            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-1.5 mb-1.5">
              <Calendar size={12} className="text-brand-gold" /> Start Date
            </label>
            <input
              type="date"
              value={startDate}
              max={endDate}
              onChange={(e) => {
                setActivePreset("custom");
                setStartDate(e.target.value);
              }}
              className="w-full px-3.5 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-xs font-bold text-white outline-none focus:border-brand-gold"
            />
          </div>

          <div>
            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-1.5 mb-1.5">
              <Calendar size={12} className="text-brand-gold" /> End Date
            </label>
            <input
              type="date"
              value={endDate}
              min={startDate}
              onChange={(e) => {
                setActivePreset("custom");
                setEndDate(e.target.value);
              }}
              className="w-full px-3.5 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-xs font-bold text-white outline-none focus:border-brand-gold"
            />
          </div>

          <div>
            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-1.5 mb-1.5">
              <Filter size={12} className="text-brand-gold" /> Order Status
            </label>
            <select
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
              className="w-full px-3.5 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-xs font-bold text-white outline-none focus:border-brand-gold cursor-pointer"
            >
              <option value="All">All Available Statuses</option>
              {availableStatuses.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-1.5 mb-1.5">
              <Layers size={12} className="text-brand-gold" /> Order Source
            </label>
            <select
              value={selectedSource}
              onChange={(e) => setSelectedSource(e.target.value)}
              className="w-full px-3.5 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-xs font-bold text-white outline-none focus:border-brand-gold cursor-pointer"
            >
              <option value="All">All Sources</option>
              <option value="COBRA">COBRA</option>
              <option value="NETSUITE">NetSuite</option>
              <option value="WOOCOMMERCE">WooCommerce</option>
            </select>
          </div>
        </div>

        {hasActiveFilters && (
          <div className="flex items-center justify-end pt-1">
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-rose-400 hover:text-rose-300 cursor-pointer"
            >
              <X size={12} /> Reset Filters
            </button>
          </div>
        )}
      </div>

      {/* KPI Row (5 Cards — Pieces Highlighted Next to Hero) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        {/* KPI 1: Processed Without Error */}
        <div className="bg-slate-900 text-white rounded-3xl p-5 shadow-lg border border-slate-800 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              Orders Processed
            </span>
            <ShieldCheck size={16} className="text-emerald-400" />
          </div>
          <div className="my-2">
            <p className="text-3xl font-black text-brand-gold tabular-nums">
              {analytics.errorFreeProcessedCount.toLocaleString()}
            </p>
            <div className="flex items-center gap-2 mt-1">
              <span
                className={`inline-flex items-center gap-0.5 text-[10px] font-black px-2 py-0.5 rounded-md ${
                  analytics.errorFreeDelta.positive
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "bg-rose-500/20 text-rose-300"
                }`}
              >
                {analytics.errorFreeDelta.positive ? (
                  <TrendingUp size={10} />
                ) : (
                  <TrendingDown size={10} />
                )}
                {analytics.errorFreeDelta.label}
              </span>
              <span className="text-[10px] text-slate-400 font-semibold">
                vs prev ({analytics.prevErrorFreeCount})
              </span>
            </div>
          </div>
          <p className="text-[11px] font-semibold text-slate-400 border-t border-slate-800 pt-2">
            {analytics.errorFreeRate.toFixed(1)}% clean ·{" "}
            {analytics.errorOrdersCount} exceptions
          </p>
        </div>

        {/* KPI 2: Pieces Fulfilled (Primary Metric Focus) */}
        <div className="bg-amber-50/90 backdrop-blur-xl border border-amber-200/90 rounded-3xl p-5 shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-black uppercase tracking-widest text-amber-800">
              Pieces Fulfilled
            </span>
            <Boxes size={16} className="text-brand-gold" />
          </div>
          <div className="my-2">
            <p className="text-3xl font-black text-slate-900 tabular-nums">
              {analytics.totalUnitsPicked.toLocaleString()}
            </p>
            <div className="flex items-center gap-2 mt-1">
              <span
                className={`inline-flex items-center gap-0.5 text-[10px] font-black ${
                  analytics.piecesDelta.positive
                    ? "text-emerald-700"
                    : "text-rose-600"
                }`}
              >
                {analytics.piecesDelta.positive ? (
                  <TrendingUp size={10} />
                ) : (
                  <TrendingDown size={10} />
                )}
                {analytics.piecesDelta.label}
              </span>
              <span className="text-[10px] text-slate-500 font-semibold">
                {analytics.avgPiecesPerOrder.toFixed(1)} pcs/order
              </span>
            </div>
          </div>
          <p className="text-[11px] font-semibold text-slate-600 border-t border-amber-200/70 pt-2">
            {analytics.avgPiecesPerDay.toFixed(1)}/day · Fee{" "}
            <strong className="font-mono text-slate-900">
              {formatCurrency(analytics.feeTotals.pieceSurcharge.amount)}
            </strong>
          </p>
        </div>

        {/* KPI 3: Total Billable */}
        <div className="bg-white/75 backdrop-blur-xl border border-white/80 rounded-3xl p-5 shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              Total Billable
            </span>
            <DollarSign size={16} className="text-emerald-600" />
          </div>
          <div className="my-2">
            <p className="text-2xl font-black text-slate-900 tabular-nums">
              {formatCompactCurrency(analytics.totalBillableRevenue)}
            </p>
            <span
              className={`inline-flex items-center gap-0.5 text-[10px] font-black mt-1 ${
                analytics.revenueDelta.positive
                  ? "text-emerald-600"
                  : "text-rose-600"
              }`}
            >
              {analytics.revenueDelta.label} vs prev period
            </span>
          </div>
          <p className="text-[11px] font-semibold text-slate-500 border-t border-slate-100 pt-2 truncate">
            Proc {formatCompactCurrency(analytics.totalProcessingRevenue)} ·
            Ship {formatCompactCurrency(analytics.totalShippingRevenue)}
          </p>
        </div>

        {/* KPI 4: Receiving */}
        <div className="bg-white/75 backdrop-blur-xl border border-white/80 rounded-3xl p-5 shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              Receiving Activity
            </span>
            <Box size={16} className="text-blue-500" />
          </div>
          <div className="my-2">
            <p className="text-2xl font-black text-slate-900 tabular-nums">
              {analytics.receivingLogsCount.toLocaleString()}{" "}
              <span className="text-xs font-bold text-slate-400">logs</span>
            </p>
            <p className="text-[11px] font-bold text-emerald-600 mt-1 tabular-nums">
              {formatCurrency(analytics.totalReceivingRevenue)} billed
            </p>
          </div>
          <p className="text-[11px] font-semibold text-slate-500 border-t border-slate-100 pt-2">
            {analytics.totalReceivingUnits.toLocaleString()} units ·{" "}
            {analytics.totalReceivingPallets.toLocaleString()} pallets
          </p>
        </div>

        {/* KPI 5: Inventory */}
        <div className="bg-white/75 backdrop-blur-xl border border-white/80 rounded-3xl p-5 shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              Inventory Value
            </span>
            <Package size={16} className="text-amber-500" />
          </div>
          <div className="my-2">
            <p className="text-2xl font-black text-slate-900 tabular-nums">
              {formatCompactCurrency(analytics.totalInventoryValue)}
            </p>
            <p className="text-[11px] font-bold text-slate-500 mt-1">
              {analytics.totalUnitsOnHand.toLocaleString()} units (
              {analytics.totalSkuCount} SKUs)
            </p>
          </div>
          <p className="text-[11px] font-semibold text-amber-600 border-t border-slate-100 pt-2 flex items-center gap-1">
            <AlertTriangle size={11} />
            {analytics.lowStockCount} low · {analytics.outOfStockCount} out of
            stock
          </p>
        </div>
      </div>

      {/* Primary Interactive Chart with Metric Switcher (Defaults to Pieces) */}
      <div className="bg-white/75 backdrop-blur-xl border border-white/80 rounded-3xl p-6 shadow-xs space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-200/70 pb-4">
          <div>
            <h2 className="text-base font-black text-slate-900 tracking-tight">
              {chartMetric === "orders"
                ? "Orders Processed Without Error Over Time"
                : `${activeMetricMeta.label} Volume Over Time`}
            </h2>
            <p className="text-xs font-semibold text-slate-500">
              {analytics.periodDays} days grouped by{" "}
              <span className="font-black text-slate-700 capitalize">
                {analytics.granularity}
              </span>{" "}
              ({startDate} to {endDate})
            </p>
          </div>

          {/* Compact Metric Switcher Pills */}
          <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 border border-slate-200/80 rounded-xl w-fit">
            {CHART_METRICS.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setChartMetric(m.id)}
                className={`px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all cursor-pointer ${
                  chartMetric === m.id
                    ? "bg-slate-900 text-brand-gold shadow-xs"
                    : "text-slate-500 hover:text-slate-900"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {analytics.timeline.length > 0 && analytics.totalOrdersCount > 0 ? (
          <div>
            <div className="h-7 flex items-center text-xs mb-2">
              {hoveredBucket ? (
                <div className="inline-flex flex-wrap items-center gap-3 px-3 py-1 rounded-lg bg-slate-900 text-white text-[11px] font-bold">
                  <span className="text-brand-gold font-black">
                    {hoveredBucket.label}
                  </span>
                  <span>
                    Pieces: {hoveredBucket.pieces.toLocaleString()}
                  </span>
                  <span className="text-slate-300">
                    Orders: {hoveredBucket.errorFree} clean /{" "}
                    {hoveredBucket.total} total
                  </span>
                  <span className="text-sky-300">
                    Boxes: {hoveredBucket.packages} · Cartons:{" "}
                    {hoveredBucket.cartons} · Pallets: {hoveredBucket.pallets}
                  </span>
                  <span className="text-emerald-400">
                    Rev: {formatCurrency(hoveredBucket.revenue)}
                  </span>
                </div>
              ) : (
                <span className="text-[11px] font-semibold text-slate-400">
                  Hover any bar to inspect pieces, orders, boxes, cartons,
                  pallets, and revenue.
                </span>
              )}
            </div>

            <div className="overflow-x-auto pb-2 custom-scrollbar">
              <div
                className="flex items-end gap-1.5 sm:gap-2 h-56 pt-4 px-2 border-b border-slate-200"
                style={{
                  minWidth: `${Math.max(560, analytics.timeline.length * 26)}px`,
                }}
              >
                {analytics.timeline.map((bucket) => {
                  const isHovered = hoveredBucket?.key === bucket.key;

                  if (chartMetric === "orders") {
                    const cleanPct =
                      (bucket.errorFree / analytics.maxBucketTotal) * 100;
                    const openPct =
                      (bucket.open / analytics.maxBucketTotal) * 100;
                    const errPct =
                      (bucket.withError / analytics.maxBucketTotal) * 100;

                    return (
                      <div
                        key={bucket.key}
                        onMouseEnter={() => setHoveredBucket(bucket)}
                        onMouseLeave={() => setHoveredBucket(null)}
                        className="flex-1 flex flex-col items-center justify-end h-full cursor-pointer"
                      >
                        {bucket.total > 0 && (
                          <span
                            className={`text-[9px] font-black mb-1 tabular-nums ${
                              isHovered ? "text-slate-900" : "text-slate-400"
                            }`}
                          >
                            {bucket.errorFree}
                          </span>
                        )}
                        <div className="w-full max-w-[34px] flex flex-col-reverse justify-start h-[82%] bg-slate-100/70 rounded-t-lg overflow-hidden">
                          {bucket.errorFree > 0 && (
                            <div
                              className={`w-full transition-all duration-300 ${
                                isHovered ? "bg-brand-gold" : "bg-slate-900"
                              }`}
                              style={{ height: `${Math.max(4, cleanPct)}%` }}
                            />
                          )}
                          {bucket.open > 0 && (
                            <div
                              className="w-full bg-amber-300 transition-all duration-300"
                              style={{ height: `${Math.max(4, openPct)}%` }}
                            />
                          )}
                          {bucket.withError > 0 && (
                            <div
                              className="w-full bg-rose-400 transition-all duration-300"
                              style={{ height: `${Math.max(4, errPct)}%` }}
                            />
                          )}
                        </div>
                      </div>
                    );
                  }

                  const val = Number(bucket[chartMetric]) || 0;
                  const heightPct = (val / maxMetricValue) * 100;

                  return (
                    <div
                      key={bucket.key}
                      onMouseEnter={() => setHoveredBucket(bucket)}
                      onMouseLeave={() => setHoveredBucket(null)}
                      className="flex-1 flex flex-col items-center justify-end h-full cursor-pointer"
                    >
                      {val > 0 && (
                        <span
                          className={`text-[9px] font-black mb-1 tabular-nums ${
                            isHovered ? "text-slate-900" : "text-slate-400"
                          }`}
                        >
                          {chartMetric === "weightLbs"
                            ? Math.round(val)
                            : val.toLocaleString()}
                        </span>
                      )}
                      <div className="w-full max-w-[34px] flex flex-col-reverse justify-start h-[82%] bg-slate-100/70 rounded-t-lg overflow-hidden">
                        {val > 0 && (
                          <div
                            className={`w-full transition-all duration-300 rounded-t-md ${
                              isHovered
                                ? "bg-slate-900"
                                : chartMetric === "pieces"
                                  ? "bg-brand-gold"
                                  : "bg-indigo-500"
                            }`}
                            style={{ height: `${Math.max(4, heightPct)}%` }}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div
                className="flex gap-1.5 sm:gap-2 px-2 pt-2"
                style={{
                  minWidth: `${Math.max(560, analytics.timeline.length * 26)}px`,
                }}
              >
                {analytics.timeline.map((bucket, idx) => {
                  const step =
                    analytics.timeline.length > 20
                      ? Math.ceil(analytics.timeline.length / 12)
                      : 1;
                  const showLabel =
                    idx % step === 0 || idx === analytics.timeline.length - 1;
                  return (
                    <div
                      key={`lbl-${bucket.key}`}
                      className="flex-1 text-center text-[9px] font-bold text-slate-400 truncate"
                    >
                      {showLabel ? bucket.label : ""}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          <div className="py-16 text-center text-slate-400">
            <BarChart3 size={40} className="mx-auto mb-3 opacity-30" />
            <p className="text-sm font-black uppercase tracking-widest text-slate-500">
              No Orders in Selected Period
            </p>
          </div>
        )}
      </div>

      {/* Compact Order Matrices & Processing Fees Table */}
      <ProcessingFeeBreakdownCard
        feeBreakdown={analytics.feeBreakdown}
        totalProcessingRevenue={analytics.totalProcessingRevenue}
      />

      {/* Status Breakdown & Sources */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white/75 backdrop-blur-xl border border-white/80 rounded-3xl p-6 shadow-xs space-y-4">
          <h3 className="text-xs font-black uppercase tracking-widest text-slate-800 flex items-center gap-2 pb-3 border-b border-slate-100">
            <Truck size={15} className="text-brand-gold" />
            Order Status Breakdown
          </h3>
          {analytics.statusRows.length > 0 ? (
            <div className="space-y-3">
              {analytics.statusRows.map((row) => (
                <div key={row.status} className="space-y-1">
                  <div className="flex items-center justify-between text-xs font-bold">
                    <span className="text-slate-800">{row.status}</span>
                    <span className="text-slate-600 font-mono tabular-nums">
                      {row.count.toLocaleString()}{" "}
                      <span className="text-slate-400">
                        ({row.pct.toFixed(1)}%)
                      </span>
                    </span>
                  </div>
                  <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${getStatusColor(row.status)}`}
                      style={{ width: `${Math.max(2, row.pct)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs font-bold text-slate-400 italic py-6 text-center">
              No status activity for this range.
            </p>
          )}
        </div>

        <div className="bg-white/75 backdrop-blur-xl border border-white/80 rounded-3xl p-6 shadow-xs space-y-5">
          <h3 className="text-xs font-black uppercase tracking-widest text-slate-800 flex items-center gap-2 pb-3 border-b border-slate-100">
            <Layers size={15} className="text-brand-gold" />
            Order Sources &amp; Revenue Mix
          </h3>
          <div className="grid grid-cols-3 gap-3">
            {[
              {
                key: "COBRA",
                label: "COBRA",
                accent: "text-slate-900 bg-slate-100 border-slate-200",
              },
              {
                key: "NETSUITE",
                label: "NetSuite",
                accent: "text-purple-700 bg-purple-50 border-purple-200",
              },
              {
                key: "WOOCOMMERCE",
                label: "WooCommerce",
                accent: "text-sky-700 bg-sky-50 border-sky-200",
              },
            ].map((src) => {
              const count = analytics.sourceCounts[src.key] || 0;
              const pct =
                analytics.totalOrdersCount > 0
                  ? (count / analytics.totalOrdersCount) * 100
                  : 0;
              return (
                <div
                  key={src.key}
                  className={`rounded-2xl p-4 border ${src.accent}`}
                >
                  <p className="text-[10px] font-black uppercase tracking-widest opacity-75">
                    {src.label}
                  </p>
                  <p className="text-2xl font-black mt-1 tabular-nums">
                    {count.toLocaleString()}
                  </p>
                  <p className="text-[10px] font-bold opacity-70 mt-0.5">
                    {pct.toFixed(1)}% of orders
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Customer Performance Summary Table */}
      <div className="bg-white/75 backdrop-blur-xl border border-white/80 rounded-3xl p-6 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
          <div>
            <h3 className="text-sm font-black uppercase tracking-widest text-slate-900 flex items-center gap-2">
              <Users size={16} className="text-brand-gold" />
              Customer Performance Summary
            </h3>
            <p className="text-[11px] font-semibold text-slate-500 mt-0.5">
              Sorted by Pieces volume. Click any customer row to open their
              dedicated analytics page.
            </p>
          </div>
          <span className="text-[10px] font-black uppercase tracking-widest px-3 py-1 rounded-lg bg-slate-100 text-slate-600">
            {analytics.customerRows.length} Accounts
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs whitespace-nowrap">
            <thead>
              <tr className="border-b-2 border-slate-200 text-[10px] font-black uppercase tracking-widest text-slate-400">
                <th className="py-3 px-4">Customer</th>
                <th className="py-3 px-4 text-right">Pieces</th>
                <th className="py-3 px-4 text-right">Total Orders</th>
                <th className="py-3 px-4 text-right">Orders Processed</th>
                <th className="py-3 px-4 text-right">Processing</th>
                <th className="py-3 px-4 text-right">Shipping</th>
                <th className="py-3 px-4 text-right">Receiving</th>
                <th className="py-3 px-4 text-right">Total Billable</th>
                <th className="py-3 px-4 text-right">Page</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-bold text-slate-700">
              {analytics.customerRows.length > 0 ? (
                analytics.customerRows.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => {
                      if (row.id !== "unassigned") {
                        navigate(`/analytics/customer/${row.id}`);
                      }
                    }}
                    className="hover:bg-amber-50/50 transition-colors cursor-pointer group"
                  >
                    <td className="py-3.5 px-4 font-black text-slate-900 group-hover:text-brand-gold transition-colors">
                      {row.name}
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums">
                      <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-900 border border-amber-200 font-mono font-black">
                        {row.totalPieces.toLocaleString()}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums">
                      {row.totalOrders.toLocaleString()}
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums">
                      <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 font-black">
                        {row.errorFreeProcessed.toLocaleString()}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                      {formatCurrency(row.processingRevenue)}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                      {formatCurrency(row.shippingRevenue)}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                      {formatCurrency(row.receivingRevenue)}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono font-black text-slate-900 tabular-nums">
                      {formatCurrency(row.totalBillable)}
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      {row.id !== "unassigned" && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-slate-500 group-hover:text-slate-900">
                          Open <ArrowUpRight size={12} />
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td
                    colSpan={9}
                    className="py-12 text-center text-slate-400 font-bold uppercase tracking-widest text-[11px]"
                  >
                    No customer activity found for the selected filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
