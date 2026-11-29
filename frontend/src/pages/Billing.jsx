import React, { useState, useEffect, useMemo } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import {
  Loader2,
  FileText,
  Download,
  AlertTriangle,
  Users,
  Calendar,
  Calculator,
  FileSpreadsheet,
  Eye,
  ArrowLeft,
  Package,
  Box,
} from 'lucide-react';
import { toast } from 'sonner';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

// Redux Thunks
import { fetchOrders } from '../store/slices/orderSlice';
import { fetchReceivingLogs } from '../store/slices/receivingSlice';
import { fetchCustomers } from '../store/slices/customerSlice';
import { fetchProcessingChargesByCustomer } from '../store/slices/processingChargeSlice';
import {
  fetchReceivingChargesByCustomer,
  clearReceivingCharges,
} from '../store/slices/receivingChargeSlice';

export default function Billing() {
  const dispatch = useDispatch();

  // --- REDUX STATE ---
  const { items: orders = [], status: ordersStatus } = useSelector(
    (state) => state.orders || {},
  );
  const { items: receivingLogs = [], status: receivingStatus } = useSelector(
    (state) => state.receiving || {},
  );
  const { items: customers = [], status: customersStatus } = useSelector(
    (state) => state.customers || {},
  );
  const {
    items: processingCharges = [],
    status: processingChargesStatus,
  } = useSelector((state) => state.processingCharges || {});
  const {
    items: receivingCharges = [],
    status: receivingChargesStatus,
  } = useSelector((state) => state.receivingCharges || {});

  // --- LOCAL STATES ---
  const [exportCustomer, setExportCustomer] = useState('');
  const [exportStartDate, setExportStartDate] = useState(() => {
    const d = new Date();
    d.setDate(1); // Default to first day of current month
    return d.toISOString().split('T')[0];
  });
  const [exportEndDate, setExportEndDate] = useState(() => {
    return new Date().toISOString().split('T')[0]; // Default to today
  });
  const [isExporting, setIsExporting] = useState(false);
  const [showDetails, setShowDetails] = useState(false); // Toggle for Detailed View

  // Reset details view when filters change
  useEffect(() => {
    setShowDetails(false);
  }, [exportCustomer, exportStartDate, exportEndDate]);

  // --- STRICT FETCH DATA ON MOUNT ---
  useEffect(() => {
    if (ordersStatus === 'idle') dispatch(fetchOrders());
    if (receivingStatus === 'idle') dispatch(fetchReceivingLogs());
    if (customersStatus === 'idle') dispatch(fetchCustomers());
  }, [dispatch, ordersStatus, receivingStatus, customersStatus]);

  // --- FETCH CUSTOMER PROCESSING & RECEIVING RATE SCHEDULES ---
  useEffect(() => {
    if (!exportCustomer) {
      dispatch(clearReceivingCharges());
      return;
    }

    dispatch(fetchProcessingChargesByCustomer(exportCustomer));
    dispatch(fetchReceivingChargesByCustomer(exportCustomer));
  }, [dispatch, exportCustomer]);

  const isGlobalLoading =
    ordersStatus === 'loading' ||
    receivingStatus === 'loading' ||
    customersStatus === 'loading';

  const isChargesLoading =
    Boolean(exportCustomer) &&
    (processingChargesStatus === 'loading' ||
      receivingChargesStatus === 'loading');

  // --- HELPERS ---
  const formatCurrency = (val) =>
    new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
    }).format(Number(val) || 0);

  const formatRate = (val, suffix = '') => {
    if (val === undefined || val === null || val === '') return '-';
    const num = Number(val);
    if (Number.isNaN(num)) return '-';
    return `${formatCurrency(num)}${suffix}`;
  };

  const formatDate = (dateStr) =>
    new Date(dateStr).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });

  const isDateInRange = (dateStr, startDate, endDate) => {
    if (!dateStr) return false;
    const d = new Date(dateStr).toISOString().split('T')[0];

    const start = startDate
      ? new Date(startDate).toISOString().split('T')[0]
      : null;
    const end = endDate
      ? new Date(endDate).toISOString().split('T')[0]
      : null;

    if (start && d < start) return false;
    if (end && d > end) return false;

    return true;
  };

  // Resolve the active charge configs strictly for the currently selected customer
  const activeProcessingCharge = useMemo(() => {
    if (!exportCustomer) return null;
    const list = Array.isArray(processingCharges)
      ? processingCharges
      : processingCharges
        ? [processingCharges]
        : [];
    const matching = list.filter(
      (c) => String(c?.customer?._id || c?.customer) === String(exportCustomer),
    );
    return matching.find((c) => c.isActive !== false) || matching[0] || null;
  }, [processingCharges, exportCustomer]);

  const activeReceivingCharge = useMemo(() => {
    if (!exportCustomer) return null;
    const list = Array.isArray(receivingCharges)
      ? receivingCharges
      : receivingCharges
        ? [receivingCharges]
        : [];
    const matching = list.filter(
      (c) => String(c?.customer?._id || c?.customer) === String(exportCustomer),
    );
    return matching.find((c) => c.isActive !== false) || matching[0] || null;
  }, [receivingCharges, exportCustomer]);

  const reportCustomersList = useMemo(() => {
    const map = new Map();
    orders.forEach(
      (o) =>
        o.customer &&
        map.set(o.customer._id || o.customer, o.customer.customerName || 'Unknown'),
    );
    receivingLogs.forEach(
      (r) =>
        r.customer &&
        map.set(r.customer._id || r.customer, r.customer.customerName || 'Unknown'),
    );
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [orders, receivingLogs]);

  // --- REAL-TIME BILLING AGGREGATION ---
  const billingSummary = useMemo(() => {
    if (!exportCustomer || !exportStartDate || !exportEndDate) return null;

    const filteredOrders = orders.filter(
      (o) =>
        String(o.customer?._id || o.customer) === String(exportCustomer) &&
        isDateInRange(o.createdAt, exportStartDate, exportEndDate),
    );
    const filteredReceiving = receivingLogs.filter(
      (r) =>
        String(r.customer?._id || r.customer) === String(exportCustomer) &&
        isDateInRange(r.dateReceived, exportStartDate, exportEndDate),
    );

    let orderProcessingBase = 0;
    let orderProcessingLineItems = 0;
    let orderProcessingWeight = 0;
    let orderProcessingPieces = 0;
    let orderProcessingCartons = 0;
    let orderProcessingPackages = 0;
    let orderProcessingPallets = 0;
    let orderProcessingRush = 0;
    let orderProcessingIntl = 0;
    let orderShippingCosts = 0;

    let totalProcessedOrdersCount = filteredOrders.length;
    let totalCartonsUsed = 0;
    let totalPackagesUsed = 0;
    let totalPalletsUsed = 0;

    let intlShipmentsCount = 0;
    let rushShipmentsCount = 0;
    let shipmentsWithCostCount = 0;

    filteredOrders.forEach((o) => {
      const fees = o.processingFees || {};

      orderProcessingBase += Number(fees.baseFee) || 0;
      orderProcessingLineItems += Number(fees.lineItemSurcharge) || 0;
      orderProcessingWeight += Number(fees.weightSurcharge) || 0;
      orderProcessingPieces += Number(fees.pieceSurcharge) || 0;

      orderProcessingCartons += Number(fees.cartonSurcharge) || 0;
      orderProcessingPackages += Number(fees.packageSurcharge) || 0;
      orderProcessingPallets += Number(fees.palletFee) || 0;

      orderProcessingRush += Number(fees.rushFee) || 0;
      orderProcessingIntl += Number(fees.internationalFee) || 0;

      const shippingCost = Number(o.shippingDetails?.shippingCost) || 0;
      orderShippingCosts += shippingCost;

      totalCartonsUsed += Number(o.shippingDetails?.cartoons) || 0;
      totalPackagesUsed += Number(o.shippingDetails?.totalBoxes) || 0;
      totalPalletsUsed += Number(o.shippingDetails?.pallets) || 0;

      if (o.isRushOrder) rushShipmentsCount++;
      if (o.isInternational) intlShipmentsCount++;
      if (shippingCost > 0) shipmentsWithCostCount++;
    });

    const grandProcessingTotal =
      orderProcessingBase +
      orderProcessingLineItems +
      orderProcessingWeight +
      orderProcessingPieces +
      orderProcessingCartons +
      orderProcessingPackages +
      orderProcessingPallets +
      orderProcessingRush +
      orderProcessingIntl;

    let receivingTotal = 0;
    let receivingPalletsReceived = 0;
    let receivingPalletsSupplied = 0;
    let receivingCartons = 0;
    let receivingUnits = 0;
    let totalReceivingOrdersCount = filteredReceiving.length;

    filteredReceiving.forEach((r) => {
      receivingTotal += Number(r.totalCharge) || 0;
      receivingPalletsReceived += Number(r.palletsReceived) || 0;
      receivingPalletsSupplied += Number(r.suppliedPallets) || 0;
      receivingCartons += Number(r.numberOfCartons) || 0;
      receivingUnits += Number(r.quantity) || 0;
    });

    const grandTotal =
      grandProcessingTotal + orderShippingCosts + receivingTotal;

    return {
      hasData: filteredOrders.length > 0 || filteredReceiving.length > 0,
      filteredOrders,
      filteredReceiving,
      orderProcessingBase,
      orderProcessingLineItems,
      orderProcessingWeight,
      orderProcessingPieces,
      orderProcessingCartons,
      orderProcessingPackages,
      orderProcessingPallets,
      orderProcessingRush,
      orderProcessingIntl,
      orderShippingCosts,
      grandProcessingTotal,
      totalProcessedOrdersCount,
      totalCartonsUsed,
      totalPackagesUsed,
      totalPalletsUsed,
      intlShipmentsCount,
      rushShipmentsCount,
      shipmentsWithCostCount,
      totalReceivingOrdersCount,
      receivingTotal,
      receivingPalletsReceived,
      receivingPalletsSupplied,
      receivingCartons,
      receivingUnits,
      grandTotal,
    };
  }, [orders, receivingLogs, exportCustomer, exportStartDate, exportEndDate]);

  // --- UNIFIED INVOICE SUMMARY ROWS (SHARED BY UI PREVIEW & PDF EXPORT) ---
  const summaryRows = useMemo(() => {
    if (!billingSummary) return [];

    const pc = activeProcessingCharge;
    const rc = activeReceivingCharge;

    // Format tiered base fee (<=10 lbs / 11-20 lbs) cleanly
    const formatOrderBaseRate = () => {
      if (!pc) return '-';
      const upTo10 = pc.baseFeeUpTo10lbs ?? pc.baseProcessingFee;
      const from11To20 = pc.baseFee11To20lbs;

      if (
        upTo10 !== undefined &&
        from11To20 !== undefined &&
        Number(upTo10) !== Number(from11To20)
      ) {
        return `${formatCurrency(upTo10)} / ${formatCurrency(from11To20)}`;
      }
      if (upTo10 !== undefined) return formatCurrency(upTo10);
      if (from11To20 !== undefined) return formatCurrency(from11To20);
      return '-';
    };

    const suppliedPalletRate =
      rc?.suppliedPalletFeeRate ?? rc?.providedPalletFeeRate;

    const rows = [
      {
        activity: 'Order Base Fees:',
        quantity: billingSummary.totalProcessedOrdersCount.toLocaleString(),
        rate: formatOrderBaseRate(),
        rateTitle:
          pc?.baseFeeUpTo10lbs !== undefined && pc?.baseFee11To20lbs !== undefined
            ? `Up to 10 lbs: ${formatCurrency(pc.baseFeeUpTo10lbs)} | 11–20 lbs: ${formatCurrency(pc.baseFee11To20lbs)}`
            : undefined,
        amount: formatCurrency(billingSummary.orderProcessingBase),
      },
      {
        activity: 'Line Item Surcharges:',
        quantity: '-',
        rate: formatRate(pc?.lineItemSurcharge),
        amount: formatCurrency(billingSummary.orderProcessingLineItems),
      },
      {
        activity: 'Weight Surcharges:',
        quantity: '-',
        rate: formatRate(pc?.weightSurcharge, '/lb'),
        amount: formatCurrency(billingSummary.orderProcessingWeight),
      },
      {
        activity: 'Piece Pick Surcharges:',
        quantity: '-',
        rate: formatRate(pc?.pieceSurcharge),
        amount: formatCurrency(billingSummary.orderProcessingPieces),
      },
      {
        activity: 'Cartons:',
        quantity: billingSummary.totalCartonsUsed.toLocaleString(),
        rate: formatRate(pc?.cartonSurcharge),
        amount: formatCurrency(billingSummary.orderProcessingCartons),
      },
      {
        activity: 'Packages:',
        quantity: billingSummary.totalPackagesUsed.toLocaleString(),
        rate: formatRate(pc?.packageSurcharge),
        amount: formatCurrency(billingSummary.orderProcessingPackages),
      },
      {
        activity: 'Pallet Processing:',
        quantity: billingSummary.totalPalletsUsed.toLocaleString(),
        rate: formatRate(pc?.palletProcessingFee),
        amount: formatCurrency(billingSummary.orderProcessingPallets),
      },
      {
        activity: 'International Shipments:',
        quantity: billingSummary.intlShipmentsCount.toLocaleString(),
        rate: formatRate(pc?.internationalSurcharge),
        amount: formatCurrency(billingSummary.orderProcessingIntl),
      },
      {
        activity: 'Rush Orders:',
        quantity: billingSummary.rushShipmentsCount.toLocaleString(),
        rate: formatRate(pc?.rushSurcharge),
        amount: formatCurrency(billingSummary.orderProcessingRush),
      },
      {
        activity: 'Total Processing Fees:',
        quantity: '-',
        rate: '-',
        amount: formatCurrency(billingSummary.grandProcessingTotal),
        isSubtotal: true,
      },
      {
        activity: 'Shipping Costs:',
        quantity: billingSummary.shipmentsWithCostCount.toLocaleString(),
        rate: '-',
        amount: formatCurrency(billingSummary.orderShippingCosts),
      },
      {
        activity: 'Receiving Orders:',
        quantity: billingSummary.totalReceivingOrdersCount.toLocaleString(),
        rate: formatRate(rc?.baseRatePerLineItem),
        amount: '-',
        isReceiving: true,
      },
      {
        activity: 'Receiving Units:',
        quantity: billingSummary.receivingUnits.toLocaleString(),
        rate: '-',
        amount: '-',
        isReceiving: true,
      },
      {
        activity: 'Receiving Cartons:',
        quantity: billingSummary.receivingCartons.toLocaleString(),
        rate: '-',
        amount: '-',
        isReceiving: true,
      },
      ...(rc?.overageRatePerPound !== undefined
        ? [
            {
              activity: 'Receiving Weight Overage:',
              quantity:
                rc?.baseWeightAllowance !== undefined
                  ? `> ${Number(rc.baseWeightAllowance).toLocaleString()} lbs`
                  : '-',
              rate: formatRate(rc.overageRatePerPound, '/lb'),
              amount: '-',
              isReceiving: true,
            },
          ]
        : []),
      {
        activity: 'Pallets Received:',
        quantity: billingSummary.receivingPalletsReceived.toLocaleString(),
        rate: formatRate(rc?.palletProcessingFeeRate),
        amount: '-',
        isReceiving: true,
      },
      {
        activity: 'Pallets Supplied:',
        quantity: billingSummary.receivingPalletsSupplied.toLocaleString(),
        rate: formatRate(suppliedPalletRate),
        amount: '-',
        isReceiving: true,
      },
      {
        activity: 'Receiving Total Charges:',
        quantity: '-',
        rate: '-',
        amount: formatCurrency(billingSummary.receivingTotal),
        isReceiving: true,
        isReceivingTotal: true,
      },
    ];

    return rows;
  }, [billingSummary, activeProcessingCharge, activeReceivingCharge]);

  // --- INVOICE GENERATOR ---
  const handleGenerateInvoice = async () => {
    if (!exportCustomer)
      return toast.error('Please select a customer to generate an invoice.');
    if (!exportStartDate || !exportEndDate)
      return toast.error('Please provide both a start and end date.');
    if (new Date(exportStartDate) > new Date(exportEndDate))
      return toast.error('Start date cannot be after end date.');
    if (!billingSummary || !billingSummary.hasData)
      return toast.warning(
        'No operational data found for this customer in the selected date range.',
      );

    setIsExporting(true);

    try {
      const selectedCustData = customers.find(
        (c) => String(c._id) === String(exportCustomer),
      );
      const customerName = selectedCustData
        ? selectedCustData.customerName
        : 'Client';

      const doc = new jsPDF();

      // Header
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(18);
      doc.text(customerName.toUpperCase(), 14, 20);

      doc.setFontSize(10);
      doc.setFont('helvetica', 'normal');
      doc.text(`Invoice Period: ${exportStartDate} to ${exportEndDate}`, 14, 26);

      doc.setFont('helvetica', 'bold');
      doc.text(
        `Activity Recap - ${customerName} Monthly Inventory`,
        14,
        35,
      );

      const tableData = summaryRows.map((row) => [
        row.activity,
        row.quantity,
        row.rate,
        row.amount,
      ]);

      autoTable(doc, {
        startY: 40,
        head: [['Activity', 'Quantity', 'Rate', 'Amount']],
        body: tableData,
        theme: 'plain',
        headStyles: {
          fontStyle: 'bold',
          textColor: [0, 0, 0],
          borderBottomWidth: 0.5,
          borderBottomColor: [0, 0, 0],
        },
        styles: { fontSize: 9, cellPadding: 3, textColor: [40, 40, 40] },
        columnStyles: {
          0: { cellWidth: 74, fontStyle: 'bold' },
          1: { cellWidth: 30 },
          2: { cellWidth: 44, halign: 'right' },
          3: { cellWidth: 34, halign: 'right' },
        },
        didParseCell: function (data) {
          // Right-align Rate & Amount header cells to match values below
          if (data.section === 'head' && (data.column.index === 2 || data.column.index === 3)) {
            data.cell.styles.halign = 'right';
          }
          // Bold subtotal rows in PDF
          if (data.section === 'body') {
            const rowMeta = summaryRows[data.row.index];
            if (rowMeta?.isSubtotal || rowMeta?.isReceivingTotal) {
              data.cell.styles.fontStyle = 'bold';
              data.cell.styles.textColor = [0, 0, 0];
            }
          }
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

      // Total Row
      const finalY = doc.lastAutoTable.finalY + 10;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.text('Total:', 14, finalY);
      doc.text(formatCurrency(billingSummary.grandTotal), 196, finalY, {
        align: 'right',
      });

      doc.save(
        `Invoice_${customerName.replace(/\s+/g, '_')}_${exportStartDate}_to_${exportEndDate}.pdf`,
      );
      toast.success(`Invoice generated for ${customerName}`);
    } catch (e) {
      console.error(e);
      toast.error('Failed to generate PDF invoice.');
    } finally {
      setIsExporting(false);
    }
  };

  // --- RENDER GUARDS ---
  if (isGlobalLoading) {
    return (
      <div className="h-full flex flex-col justify-center items-center min-h-[60vh] gap-4">
        <Loader2 className="animate-spin text-brand-gold" size={36} />
        <p className="text-sm font-black text-slate-700 uppercase tracking-widest">
          Scanning Ledgers...
        </p>
      </div>
    );
  }

  return (
    <div className="h-full max-w-[1200px] mx-auto p-4 sm:p-6 space-y-8 animate-fade-in relative pb-24">
      {/* Header */}
      <div className="flex flex-col gap-2">
        <h1 className="text-3xl font-black text-slate-900 tracking-tight">
          Financial Invoicing
        </h1>
        <p className="text-sm font-bold text-slate-500">
          Generate structured PDF bills by aggregating operational processing
          and receiving actions.
        </p>
      </div>

      {/* Invoice Generator Controls */}
      <div className="bg-slate-900 border border-slate-800 p-8 rounded-3xl shadow-xl animate-slide-in-right">
        <div className="flex items-center gap-4 mb-8 pb-6 border-b border-slate-700/50">
          <div className="p-4 bg-brand-gold/10 text-brand-gold rounded-2xl shadow-inner">
            <FileText size={32} />
          </div>
          <div>
            <h4 className="text-xl font-black text-white">
              Master Invoice Generator
            </h4>
            <p className="text-xs font-medium text-slate-400 mt-1">
              Cross-references all outbound fulfillment and inbound receiving
              logs to compute the final bill.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-8 mb-10">
          <div className="space-y-3 md:col-span-1">
            <label className="text-xs font-black text-slate-400 uppercase tracking-widest flex items-center gap-2">
              <Users size={14} /> Select Client Account
            </label>
            <div className="relative">
              <select
                value={exportCustomer}
                onChange={(e) => setExportCustomer(e.target.value)}
                className="w-full px-4 py-3 bg-slate-800 border border-slate-700 rounded-xl text-sm font-bold text-white outline-none focus:border-brand-gold shadow-sm appearance-none cursor-pointer hover:bg-slate-700 transition-colors"
              >
                <option value="">-- Choose a Customer --</option>
                {reportCustomersList.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-3">
            <label className="text-xs font-black text-slate-400 uppercase tracking-widest flex items-center gap-2">
              <Calendar size={14} /> Start Date
            </label>
            <input
              type="date"
              value={exportStartDate}
              onChange={(e) => setExportStartDate(e.target.value)}
              className="w-full px-4 py-3 bg-slate-800 border border-slate-700 rounded-xl text-sm font-bold text-white outline-none focus:border-brand-gold shadow-sm cursor-pointer hover:bg-slate-700 transition-colors"
            />
          </div>

          <div className="space-y-3">
            <label className="text-xs font-black text-slate-400 uppercase tracking-widest flex items-center gap-2">
              <Calendar size={14} /> End Date
            </label>
            <input
              type="date"
              value={exportEndDate}
              onChange={(e) => setExportEndDate(e.target.value)}
              className="w-full px-4 py-3 bg-slate-800 border border-slate-700 rounded-xl text-sm font-bold text-white outline-none focus:border-brand-gold shadow-sm cursor-pointer hover:bg-slate-700 transition-colors"
            />
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-between gap-6 pt-6 border-t border-slate-700/50">
          <div className="flex items-start gap-3 text-slate-400">
            <AlertTriangle
              size={20}
              className="text-brand-gold shrink-0 mt-0.5"
            />
            <p className="text-xs font-medium leading-relaxed max-w-md">
              Generating an invoice will compile real-time operational data from
              the database. Ensure all receiving and processing logs for the
              selected timeframe are finalized.
            </p>
          </div>

          <button
            onClick={handleGenerateInvoice}
            disabled={
              isExporting ||
              isChargesLoading ||
              !exportCustomer ||
              !billingSummary?.hasData
            }
            className="w-full sm:w-auto flex items-center justify-center gap-3 bg-brand-gold hover:bg-brand-gold-hover text-slate-900 px-8 py-4 rounded-xl text-sm font-black transition-all shadow-lg hover:shadow-brand-gold/20 hover:-translate-y-0.5 disabled:opacity-50 disabled:hover:translate-y-0 disabled:hover:shadow-none"
          >
            {isExporting || isChargesLoading ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : (
              <Download className="w-5 h-5" />
            )}
            {isChargesLoading
              ? 'Loading Rate Schedule...'
              : isExporting
                ? 'Aggregating Logs...'
                : 'Generate & Download PDF'}
          </button>
        </div>
      </div>

      {/* Live Billing Summary or Detailed Ledger (On-Screen Rendering) */}
      {exportCustomer ? (
        billingSummary?.hasData ? (
          <div className="bg-white/60 backdrop-blur-xl border border-white/80 p-6 sm:p-8 rounded-3xl shadow-sm animate-slide-in-up transition-all duration-500">
            {/* Context Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 border-b border-slate-200 pb-4">
              <div className="flex items-center gap-3">
                <FileSpreadsheet className="text-brand-gold" size={24} />
                <h3 className="text-lg font-black text-slate-900 tracking-tight">
                  {showDetails
                    ? 'Detailed Invoice Ledger'
                    : 'Invoice Preview Recap'}
                </h3>
                {isChargesLoading && (
                  <span className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-slate-500 bg-slate-100 px-2.5 py-1 rounded-full">
                    <Loader2 size={12} className="animate-spin text-brand-gold" />
                    Syncing Rates
                  </span>
                )}
              </div>
              <button
                onClick={() => setShowDetails(!showDetails)}
                className="flex items-center gap-2 px-4 py-2 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 shadow-sm transition-all hover:border-brand-gold/50"
              >
                {showDetails ? (
                  <>
                    <ArrowLeft size={14} /> Back to Summary
                  </>
                ) : (
                  <>
                    <Eye size={14} className="text-brand-gold" /> View Detailed
                    Ledger
                  </>
                )}
              </button>
            </div>

            {/* View Switching Logic */}
            {!showDetails ? (
              /* --- 1. SUMMARY VIEW --- */
              <div className="animate-fade-in">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b-2 border-slate-300">
                        <th className="py-3 px-4 text-xs font-black uppercase tracking-widest text-slate-500 w-[40%]">
                          Activity
                        </th>
                        <th className="py-3 px-4 text-xs font-black uppercase tracking-widest text-slate-500 w-[20%]">
                          Quantity
                        </th>
                        <th className="py-3 px-4 text-xs font-black uppercase tracking-widest text-slate-500 w-[20%] text-right">
                          Rate
                        </th>
                        <th className="py-3 px-4 text-xs font-black uppercase tracking-widest text-slate-500 w-[20%] text-right">
                          Amount
                        </th>
                      </tr>
                    </thead>
                    <tbody className="text-sm font-bold text-slate-700">
                      {summaryRows.map((row) => {
                        const rowClass = row.isSubtotal
                          ? 'border-b-2 border-slate-300 hover:bg-slate-50/50 bg-slate-50/80'
                          : row.isReceiving
                            ? 'border-b border-slate-100 hover:bg-slate-50/50 bg-slate-100'
                            : 'border-b border-slate-100 hover:bg-slate-50/50';

                        return (
                          <tr key={row.activity} className={rowClass}>
                            <td
                              className={`py-4 px-4 text-slate-900 ${
                                row.isSubtotal || row.isReceivingTotal
                                  ? 'font-black'
                                  : ''
                              }`}
                            >
                              {row.activity}
                            </td>
                            <td
                              className={`py-4 px-4 ${
                                row.quantity === '-' ? 'text-slate-400' : ''
                              }`}
                            >
                              {row.quantity}
                            </td>
                            <td
                              title={row.rateTitle}
                              className={`py-4 px-4 text-right font-mono text-xs ${
                                row.rate === '-'
                                  ? 'text-slate-400'
                                  : 'text-slate-600'
                              }`}
                            >
                              {row.rate}
                            </td>
                            <td
                              className={`py-4 px-4 text-right ${
                                row.isSubtotal
                                  ? 'font-black text-brand-gold'
                                  : row.amount === '-'
                                    ? 'text-slate-400'
                                    : row.isReceivingTotal
                                      ? 'font-black text-slate-900'
                                      : ''
                              }`}
                            >
                              {row.amount}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="flex justify-end pt-6 mt-2">
                  <div className="bg-slate-900 text-white rounded-2xl px-6 py-4 flex items-center gap-6 shadow-xl">
                    <span className="text-xs font-black uppercase tracking-widest text-slate-400">
                      Calculated Total
                    </span>
                    <span className="text-2xl font-black text-brand-gold">
                      {formatCurrency(billingSummary.grandTotal)}
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              /* --- 2. DETAILED VIEW --- */
              <div className="animate-fade-in space-y-10">
                {/* Orders Breakdown */}
                <div>
                  <h4 className="text-sm font-black text-slate-900 mb-4 flex items-center gap-2">
                    <Package size={16} className="text-blue-500" />
                    Order Processing Breakdown
                    <span className="text-xs font-bold text-slate-500 ml-2">
                      ({billingSummary.filteredOrders.length} Orders)
                    </span>
                  </h4>
                  {billingSummary.filteredOrders.length > 0 ? (
                    <div className="overflow-x-auto border border-slate-200 rounded-2xl">
                      <table className="w-full text-left border-collapse whitespace-nowrap">
                        <thead className="bg-slate-50">
                          <tr className="border-b border-slate-200">
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500">
                              Order #
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500">
                              Date
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500 text-right">
                              Base
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500 text-right">
                              Line Itm
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500 text-right">
                              Weight
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500 text-right">
                              Pieces
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500 text-right">
                              Cartons
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500 text-right">
                              Pkgs
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500 text-right">
                              PPF
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500 text-right">
                              Rush
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500 text-right">
                              Intl
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500 text-right">
                              Shipping
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-800 text-right bg-slate-100">
                              Row Total
                            </th>
                          </tr>
                        </thead>
                        <tbody className="text-xs font-bold text-slate-700">
                          {billingSummary.filteredOrders.map((o) => {
                            const fees = o.processingFees || {};
                            const base = Number(fees.baseFee) || 0;
                            const line = Number(fees.lineItemSurcharge) || 0;
                            const weight = Number(fees.weightSurcharge) || 0;
                            const pieces = Number(fees.pieceSurcharge) || 0;
                            const cartons = Number(fees.cartonSurcharge) || 0;
                            const packages = Number(fees.packageSurcharge) || 0;
                            const pallets = Number(fees.palletFee) || 0;
                            const rush = Number(fees.rushFee) || 0;
                            const intl = Number(fees.internationalFee) || 0;
                            const shipping =
                              Number(o.shippingDetails?.shippingCost) || 0;

                            const total =
                              base +
                              line +
                              weight +
                              pieces +
                              cartons +
                              packages +
                              pallets +
                              rush +
                              intl +
                              shipping;

                            return (
                              <tr
                                key={o._id}
                                className="border-b border-slate-100 hover:bg-slate-50"
                              >
                                <td className="py-3 px-4 font-mono text-blue-600">
                                  {o.orderNumber}
                                </td>
                                <td className="py-3 px-4 text-slate-500">
                                  {formatDate(o.createdAt)}
                                </td>
                                <td className="py-3 px-4 text-right">
                                  {formatCurrency(base)}
                                </td>
                                <td className="py-3 px-4 text-right">
                                  {formatCurrency(line)}
                                </td>
                                <td className="py-3 px-4 text-right">
                                  {formatCurrency(weight)}
                                </td>
                                <td className="py-3 px-4 text-right">
                                  {formatCurrency(pieces)}
                                </td>
                                <td className="py-3 px-4 text-right">
                                  {formatCurrency(cartons)}
                                </td>
                                <td className="py-3 px-4 text-right">
                                  {formatCurrency(packages)}
                                </td>
                                <td className="py-3 px-4 text-right">
                                  {formatCurrency(pallets)}
                                </td>
                                <td className="py-3 px-4 text-right">
                                  {formatCurrency(rush)}
                                </td>
                                <td className="py-3 px-4 text-right">
                                  {formatCurrency(intl)}
                                </td>
                                <td className="py-3 px-4 text-right">
                                  {formatCurrency(shipping)}
                                </td>
                                <td className="py-3 px-4 text-right text-slate-900 bg-slate-50/50">
                                  {formatCurrency(total)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                        <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-black text-slate-800 text-xs">
                          <tr>
                            <td
                              colSpan="2"
                              className="py-3 px-4 text-right uppercase tracking-widest text-[10px] text-slate-500"
                            >
                              Totals
                            </td>
                            <td className="py-3 px-4 text-right">
                              {formatCurrency(
                                billingSummary.orderProcessingBase,
                              )}
                            </td>
                            <td className="py-3 px-4 text-right">
                              {formatCurrency(
                                billingSummary.orderProcessingLineItems,
                              )}
                            </td>
                            <td className="py-3 px-4 text-right">
                              {formatCurrency(
                                billingSummary.orderProcessingWeight,
                              )}
                            </td>
                            <td className="py-3 px-4 text-right">
                              {formatCurrency(
                                billingSummary.orderProcessingPieces,
                              )}
                            </td>
                            <td className="py-3 px-4 text-right">
                              {formatCurrency(
                                billingSummary.orderProcessingCartons,
                              )}
                            </td>
                            <td className="py-3 px-4 text-right">
                              {formatCurrency(
                                billingSummary.orderProcessingPackages,
                              )}
                            </td>
                            <td className="py-3 px-4 text-right">
                              {formatCurrency(
                                billingSummary.orderProcessingPallets,
                              )}
                            </td>
                            <td className="py-3 px-4 text-right">
                              {formatCurrency(
                                billingSummary.orderProcessingRush,
                              )}
                            </td>
                            <td className="py-3 px-4 text-right">
                              {formatCurrency(
                                billingSummary.orderProcessingIntl,
                              )}
                            </td>
                            <td className="py-3 px-4 text-right">
                              {formatCurrency(
                                billingSummary.orderShippingCosts,
                              )}
                            </td>
                            <td className="py-3 px-4 text-right text-brand-gold">
                              {formatCurrency(
                                billingSummary.grandProcessingTotal +
                                  billingSummary.orderShippingCosts,
                              )}
                            </td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  ) : (
                    <p className="text-xs font-bold text-slate-400 italic pl-2">
                      No orders processed in this timeframe.
                    </p>
                  )}
                </div>

                {/* Receiving Breakdown */}
                <div>
                  <h4 className="text-sm font-black text-slate-900 mb-4 flex items-center gap-2">
                    <Box size={16} className="text-emerald-500" />
                    Receiving Breakdown
                    <span className="text-xs font-bold text-slate-500 ml-2">
                      ({billingSummary.filteredReceiving.length} RCV Logs)
                    </span>
                  </h4>
                  {billingSummary.filteredReceiving.length > 0 ? (
                    <div className="overflow-x-auto border border-slate-200 rounded-2xl">
                      <table className="w-full text-left border-collapse whitespace-nowrap">
                        <thead className="bg-slate-50">
                          <tr className="border-b border-slate-200">
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500">
                              RCV #
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500">
                              Date
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500">
                              Item Name
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500 text-center">
                              Units
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500 text-center">
                              Cartons
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500 text-center">
                              Pallets Rcvd
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-500 text-center">
                              Pallets Supp
                            </th>
                            <th className="py-3 px-4 text-[10px] font-black uppercase tracking-widest text-slate-800 text-right bg-slate-100">
                              Charge
                            </th>
                          </tr>
                        </thead>
                        <tbody className="text-xs font-bold text-slate-700">
                          {billingSummary.filteredReceiving.map((r) => {
                            const palletsReceived =
                              Number(r.palletsReceived) || 0;
                            const palletsSupplied =
                              Number(r.suppliedPallets) || 0;
                            const charge = Number(r.totalCharge) || 0;
                            const itemName =
                              r.inventoryItem?.itemName ||
                              r.inventoryItem?.description ||
                              r.description ||
                              'Unknown Item';

                            return (
                              <tr
                                key={r._id}
                                className="border-b border-slate-100 hover:bg-slate-50"
                              >
                                <td className="py-3 px-4 font-mono text-emerald-600">
                                  {r.receivingId}
                                </td>
                                <td className="py-3 px-4 text-slate-500">
                                  {formatDate(r.dateReceived)}
                                </td>
                                <td className="py-3 px-4 truncate max-w-[200px]">
                                  {itemName}
                                </td>
                                <td className="py-3 px-4 text-center">
                                  {r.quantity || 0}
                                </td>
                                <td className="py-3 px-4 text-center">
                                  {r.numberOfCartons || 0}
                                </td>
                                <td className="py-3 px-4 text-center">
                                  {palletsReceived}
                                </td>
                                <td className="py-3 px-4 text-center">
                                  {palletsSupplied}
                                </td>
                                <td className="py-3 px-4 text-right text-slate-900 bg-slate-50/50">
                                  {formatCurrency(charge)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                        <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-black text-slate-800 text-xs">
                          <tr>
                            <td
                              colSpan="3"
                              className="py-3 px-4 text-right uppercase tracking-widest text-[10px] text-slate-500"
                            >
                              Totals
                            </td>
                            <td className="py-3 px-4 text-center">
                              {billingSummary.receivingUnits.toLocaleString()}
                            </td>
                            <td className="py-3 px-4 text-center">
                              {billingSummary.receivingCartons.toLocaleString()}
                            </td>
                            <td className="py-3 px-4 text-center">
                              {billingSummary.receivingPalletsReceived.toLocaleString()}
                            </td>
                            <td className="py-3 px-4 text-center">
                              {billingSummary.receivingPalletsSupplied.toLocaleString()}
                            </td>
                            <td className="py-3 px-4 text-right text-brand-gold">
                              {formatCurrency(billingSummary.receivingTotal)}
                            </td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  ) : (
                    <p className="text-xs font-bold text-slate-400 italic pl-2">
                      No receiving receipts in this timeframe.
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="bg-white/40 backdrop-blur-xl border border-white/60 p-12 rounded-3xl shadow-sm text-center animate-fade-in flex flex-col items-center">
            <Calculator size={48} className="text-slate-300 mb-4" />
            <h3 className="text-lg font-black text-slate-800">No Data Found</h3>
            <p className="text-sm font-bold text-slate-500 mt-2 max-w-sm mx-auto">
              There are no logged orders or receiving receipts for this customer
              in the selected date range.
            </p>
          </div>
        )
      ) : (
        <div className="bg-transparent border-2 border-dashed border-slate-300 p-12 rounded-3xl text-center flex flex-col items-center opacity-60">
          <FileText size={48} className="text-slate-300 mb-4" />
          <p className="text-sm font-bold text-slate-500 uppercase tracking-widest">
            Select a customer above to view the invoice preview
          </p>
        </div>
      )}
    </div>
  );
}