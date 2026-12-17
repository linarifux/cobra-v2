import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useSelector } from 'react-redux';
import {
  Truck,
  Weight,
  AlertTriangle,
  Edit2,
  Check,
  ExternalLink,
  X,
  Search,
  Loader2,
  Ruler,
  Copy,
  Plus,
  Trash2,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';

import RateBrowserModal from './RateBrowserModal';

const normalizeSsId = (id) =>
  String(id || '')
    .trim()
    .replace(/^se-/i, '');

const generatePkgLocalId = () =>
  `pkg_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

const formatServiceCodeLabel = (code) => {
  if (!code) return '';
  return String(code)
    .replace(/[_-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .map((word) => {
      const lower = word.toLowerCase();
      if (lower === 'ups') return 'UPS';
      if (lower === 'usps') return 'USPS';
      if (lower === 'fedex') return 'FedEx';
      if (lower === 'dhl') return 'DHL';
      if (lower === 'ltl') return 'LTL';
      if (lower === '2day') return '2Day';
      if (lower === '2nd') return '2nd';
      if (lower === '3day') return '3Day';
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
};

const formatPackageLabel = (code) => {
  if (!code || code === 'package') return '';
  return String(code)
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
};

const generateTrackingLink = (carrier, trackingNumber) => {
  if (!trackingNumber) return '#';
  const c = (carrier || '').toLowerCase().replace(/\s+/g, '');
  if (c.includes('ups')) return `https://www.ups.com/track?tracknum=${trackingNumber}`;
  if (c.includes('fedex')) return `https://www.fedex.com/fedextrack/?trknbr=${trackingNumber}`;
  if (c.includes('usps')) return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${trackingNumber}`;
  if (c.includes('dhl')) return `https://www.dhl.com/global-en/home/tracking/tracking-express.html?submit=1&tracking-id=${trackingNumber}`;
  return `https://www.google.com/search?q=track+package+${trackingNumber}`;
};

export default function ShippingPanel({
  shipping,
  setShipping,
  cartoonsCount,
  setCartoonsCount,
  palletsCount,
  setPalletsCount,
  packages,
  totalItemWeightOz,
  totalBoxesCount,
  isWeightMismatched,
  orderStatus,
  carriersData = [],
  freightProvidersData = [],
  handleDirectSaveMetrics,
  manuallyAdjustedWeightOunces,
  shipmentId,
  orderId,
  orderNumber,
  address,
  warehouses = [],
  selectedShipFromId = '',
  isResidential = false,
  confirmation = 'none',
  onUpdateFulfillmentData,
  onApplyRateConfig,
  onRateApplied,
}) {
  const currentOrder = useSelector((state) => state.orders?.currentOrder || null);
  const { status: carrierStatus } = useSelector((state) => state.carriers || {});
  const { status: freightStatus } = useSelector((state) => state.freightProviders || {});
  const { carriers: ssCarriers = [] } = useSelector((state) => state.shipstation || {});

  const [editingLogistics, setEditingLogistics] = useState(false);
  const [isMetricsModalOpen, setIsMetricsModalOpen] = useState(false);
  const [isRatesModalOpen, setIsRatesModalOpen] = useState(false);
  const [isSavingMetrics, setIsSavingMetrics] = useState(false);

  // Strictly active carriers sorted by model's orderOfServices, then carrierType
  const activeCarriers = useMemo(() => {
    return [...carriersData]
      .filter((c) => c.isActive !== false)
      .sort((a, b) => {
        const orderDiff = (Number(a.orderOfServices) || 0) - (Number(b.orderOfServices) || 0);
        if (orderDiff !== 0) return orderDiff;
        return String(a.carrierType || '').localeCompare(String(b.carrierType || ''));
      });
  }, [carriersData]);

  const activeFreightProviders = useMemo(() => {
    return freightProvidersData.filter((fp) => fp.isActive !== false);
  }, [freightProvidersData]);

  // Fallback address from Redux currentOrder if prop wasn't explicitly passed
  const resolvedAddress = useMemo(() => {
    if (address && (address.zip || address.city || address.street)) return address;
    const addr = currentOrder?.shippingAddress || {};
    return {
      name: addr.recipientName || '',
      companyName: addr.companyName || '',
      email: addr.email || '',
      phone: addr.phone || '',
      street: addr.line1 || '',
      line2: addr.line2 || '',
      city: addr.city || '',
      state: addr.state || '',
      zip: addr.zip || '',
      country: addr.country || 'US',
    };
  }, [address, currentOrder?.shippingAddress]);

  const resolvedOrderId = orderId || currentOrder?._id || '';
  const resolvedOrderNumber = orderNumber || currentOrder?.orderNumber || '';

  // Resolve current <select> option value while respecting exact shipStationId (prevents Rate Browser carrier overrides)
  const { resolvedCarrierSelection, isSelectionInDropdown, matchedDivisionCarrier } = useMemo(() => {
    const sCarrierId = String(shipping.carrierId || '');
    const sCarrierType = String(shipping.carrierType || '');
    const sServiceCode = String(shipping.serviceCode || '');
    const normSsId = normalizeSsId(shipping.shipStationId);

    if (!sCarrierType && !sServiceCode) {
      return {
        resolvedCarrierSelection: '||',
        isSelectionInDropdown: true,
        matchedDivisionCarrier: null,
      };
    }

    // 1. If a specific ShipStation carrier account ID is set, only match a division carrier with that exact account ID
    if (normSsId) {
      const exactSsParcel = activeCarriers.find(
        (c) =>
          normalizeSsId(c.shipStationId) === normSsId &&
          (c.enabledServices || []).some((s) => s.isActive && s.serviceCode === sServiceCode),
      );
      if (exactSsParcel) {
        return {
          resolvedCarrierSelection: `${exactSsParcel._id}|${exactSsParcel.carrierType}|${sServiceCode}`,
          isSelectionInDropdown: true,
          matchedDivisionCarrier: exactSsParcel,
        };
      }

      const exactSsFreight = activeFreightProviders.find(
        (fp) =>
          normalizeSsId(fp.shipStationAccountId) === normSsId &&
          `LTL_${fp.providerCode}` === sServiceCode,
      );
      if (exactSsFreight) {
        return {
          resolvedCarrierSelection: `${exactSsFreight._id}|${exactSsFreight.providerCode}|LTL_${exactSsFreight.providerCode}`,
          isSelectionInDropdown: true,
          matchedDivisionCarrier: null,
        };
      }

      // Carrier/service came from Rate Browser (either another ShipStation account or a non-enabled service)
      return {
        resolvedCarrierSelection: `rateBrowser:${normSsId}|${sCarrierType}|${sServiceCode}`,
        isSelectionInDropdown: false,
        matchedDivisionCarrier:
          activeCarriers.find((c) => normalizeSsId(c.shipStationId) === normSsId) || null,
      };
    }

    // 2. Legacy fallback when shipStationId is not yet set on the order
    const exactParcel = activeCarriers.find(
      (c) =>
        String(c._id) === sCarrierId &&
        (c.enabledServices || []).some((s) => s.isActive && s.serviceCode === sServiceCode),
    );
    if (exactParcel) {
      return {
        resolvedCarrierSelection: `${exactParcel._id}|${exactParcel.carrierType}|${sServiceCode}`,
        isSelectionInDropdown: true,
        matchedDivisionCarrier: exactParcel,
      };
    }

    const matchedParcel =
      activeCarriers.find(
        (c) =>
          String(c.carrierType || '').toLowerCase() === sCarrierType.toLowerCase() &&
          (c.enabledServices || []).some((s) => s.isActive && s.serviceCode === sServiceCode),
      ) ||
      activeCarriers.find((c) =>
        (c.enabledServices || []).some((s) => s.isActive && s.serviceCode === sServiceCode),
      );
    if (matchedParcel) {
      return {
        resolvedCarrierSelection: `${matchedParcel._id}|${matchedParcel.carrierType}|${sServiceCode}`,
        isSelectionInDropdown: true,
        matchedDivisionCarrier: matchedParcel,
      };
    }

    const matchedFreight = activeFreightProviders.find(
      (fp) =>
        String(fp._id) === sCarrierId ||
        `LTL_${fp.providerCode}` === sServiceCode ||
        String(fp.providerCode || '').toLowerCase() === sCarrierType.toLowerCase(),
    );
    if (matchedFreight) {
      return {
        resolvedCarrierSelection: `${matchedFreight._id}|${matchedFreight.providerCode}|LTL_${matchedFreight.providerCode}`,
        isSelectionInDropdown: true,
        matchedDivisionCarrier: null,
      };
    }

    return {
      resolvedCarrierSelection: `${sCarrierId}|${sCarrierType}|${sServiceCode}`,
      isSelectionInDropdown: false,
      matchedDivisionCarrier: null,
    };
  }, [
    shipping.carrierId,
    shipping.carrierType,
    shipping.serviceCode,
    shipping.shipStationId,
    activeCarriers,
    activeFreightProviders,
  ]);

  // Structured display details for both read-only card and dropdown fallback option
  const displayMethod = useMemo(() => {
    const normSsId = normalizeSsId(shipping.shipStationId);

    // Optional bonus lookup against Redux ShipStation carriers list for friendly names after hard reload
    const matchedSsCarrier =
      (normSsId
        ? ssCarriers.find((c) => normalizeSsId(c.id || c.carrier_id) === normSsId)
        : null) ||
      (shipping.carrierType
        ? ssCarriers.find(
            (c) =>
              String(c.code || c.carrier_code || '').toLowerCase() ===
              String(shipping.carrierType).toLowerCase(),
          )
        : null);

    const matchedSsService = matchedSsCarrier?.services?.find(
      (s) => (s.code || s.service_code) === shipping.serviceCode,
    );

    // 1. Explicit selection from Browse Rates (always show exact chosen service + account)
    if (shipping.serviceName) {
      const subtitle =
        shipping.accountName ||
        (matchedDivisionCarrier
          ? [
              matchedDivisionCarrier.accountName,
              String(matchedDivisionCarrier.carrierType || '').toUpperCase(),
            ]
              .filter(Boolean)
              .join(' • ')
          : matchedSsCarrier?.name ||
            formatServiceCodeLabel(shipping.carrierType));

      return {
        title: shipping.serviceName,
        subtitle,
        dropdownLabel: [subtitle, shipping.serviceName].filter(Boolean).join(' - '),
        isCustomRate: !isSelectionInDropdown,
      };
    }

    // 2. Matched active division carrier
    if (matchedDivisionCarrier) {
      const svc = (matchedDivisionCarrier.enabledServices || []).find(
        (s) => s.serviceCode === shipping.serviceCode,
      );
      const acctName = String(matchedDivisionCarrier.accountName || '').trim();
      const carrierCode = String(
        matchedDivisionCarrier.carrierType || shipping.carrierType || '',
      ).toUpperCase();
      const serviceTitle =
        svc?.serviceName ||
        matchedSsService?.name ||
        formatServiceCodeLabel(shipping.serviceCode) ||
        carrierCode;
      const subtitle = [acctName, carrierCode].filter(Boolean).join(' • ');

      return {
        title: serviceTitle,
        subtitle,
        dropdownLabel: [acctName.split(/\s+/)[0], carrierCode, serviceTitle]
          .filter(Boolean)
          .join(' - '),
        isCustomRate: !isSelectionInDropdown,
      };
    }

    // 3. Matched LTL freight provider
    const freightProvider = activeFreightProviders.find(
      (fp) =>
        String(fp._id) === String(shipping.carrierId) ||
        `LTL_${fp.providerCode}` === shipping.serviceCode,
    );
    if (freightProvider) {
      const label = `LTL: ${freightProvider.accountName || freightProvider.providerCode}`;
      return {
        title: label,
        subtitle: 'LTL Freight',
        dropdownLabel: label,
        isCustomRate: false,
      };
    }

    // 4. Fallback for external / non-division carriers persisted on the order
    if (shipping.serviceCode || shipping.carrierType) {
      const title =
        matchedSsService?.name ||
        formatServiceCodeLabel(shipping.serviceCode) ||
        formatServiceCodeLabel(shipping.carrierType);
      const subtitle =
        shipping.accountName ||
        matchedSsCarrier?.name ||
        (shipping.carrierType ? formatServiceCodeLabel(shipping.carrierType) : '');

      return {
        title,
        subtitle: subtitle && subtitle.toLowerCase() !== title.toLowerCase() ? subtitle : '',
        dropdownLabel: [subtitle, title].filter(Boolean).join(' - '),
        isCustomRate: Boolean(shipping.serviceCode),
      };
    }

    return {
      title: 'No Carrier',
      subtitle: '',
      dropdownLabel: 'No Carrier',
      isCustomRate: false,
    };
  }, [
    isSelectionInDropdown,
    matchedDivisionCarrier,
    activeFreightProviders,
    ssCarriers,
    shipping.carrierId,
    shipping.carrierType,
    shipping.serviceCode,
    shipping.shipStationId,
    shipping.serviceName,
    shipping.accountName,
  ]);

  const displayBoxes = totalBoxesCount !== undefined ? totalBoxesCount : packages?.length || 0;
  const displayLbs = Math.floor((totalItemWeightOz || 0) / 16);
  const displayOz = Math.round((totalItemWeightOz || 0) % 16);
  const hasWeight = displayLbs > 0 || displayOz > 0;

  const primaryPkg = packages?.[0] || {};
  const displayLength = Number(primaryPkg.length) || 0;
  const displayWidth = Number(primaryPkg.width) || 0;
  const displayHeight = Number(primaryPkg.height) || 0;
  const hasDimensions = displayLength > 0 || displayWidth > 0 || displayHeight > 0;
  const displayPackageBadge = formatPackageLabel(
    shipping.packageType || primaryPkg.packageCode,
  );

  const [modalPackages, setModalPackages] = useState([]);
  const [modalCartons, setModalCartons] = useState(0);
  const [modalPallets, setModalPallets] = useState(0);

  const modalTotalOz = useMemo(
    () =>
      modalPackages.reduce(
        (sum, pkg) =>
          sum + Math.max(0, Number(pkg.lbs) || 0) * 16 + Math.max(0, Number(pkg.oz) || 0),
        0,
      ),
    [modalPackages],
  );
  const modalTotalLbs = Math.floor(modalTotalOz / 16);
  const modalRemOz = Math.round(modalTotalOz % 16);

  useEffect(() => {
    if (isMetricsModalOpen) {
      document.body.style.overflow = 'hidden';
    } else if (!isRatesModalOpen) {
      document.body.style.overflow = 'unset';
    }
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isMetricsModalOpen, isRatesModalOpen]);

  const handleOpenMetricsModal = () => {
    const initialPkgs =
      Array.isArray(packages) && packages.length > 0
        ? packages.map((p) => {
            const totalOz = Number(p.weightInOunces) || 0;
            return {
              id: p.id || generatePkgLocalId(),
              packageCode: p.packageCode || 'package',
              lbs: Math.floor(totalOz / 16),
              oz: Math.round(totalOz % 16),
              length: Number(p.length) || 0,
              width: Number(p.width) || 0,
              height: Number(p.height) || 0,
            };
          })
        : [
            {
              id: generatePkgLocalId(),
              packageCode: 'package',
              lbs: displayLbs,
              oz: displayOz,
              length: displayLength || 10,
              width: displayWidth || 10,
              height: displayHeight || 10,
            },
          ];

    setModalPackages(initialPkgs);
    setModalCartons(cartoonsCount || 0);
    setModalPallets(palletsCount || 0);
    setIsMetricsModalOpen(true);
  };

  const handleUpdateModalPkg = (pkgId, field, value) => {
    setModalPackages((prev) =>
      prev.map((pkg) => (pkg.id === pkgId ? { ...pkg, [field]: value } : pkg)),
    );
  };

  const handleDuplicateModalPkg = (pkg) => {
    const copy = {
      ...pkg,
      id: generatePkgLocalId(),
    };
    setModalPackages((prev) => {
      const idx = prev.findIndex((p) => p.id === pkg.id);
      if (idx === -1) return [...prev, copy];
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
  };

  const handleAddModalPkg = () => {
    const last = modalPackages[modalPackages.length - 1] || {};
    setModalPackages((prev) => [
      ...prev,
      {
        id: generatePkgLocalId(),
        packageCode: last.packageCode || 'package',
        lbs: 1,
        oz: 0,
        length: Number(last.length) || 10,
        width: Number(last.width) || 10,
        height: Number(last.height) || 10,
      },
    ]);
  };

  const handleRemoveModalPkg = (pkgId) => {
    setModalPackages((prev) =>
      prev.length <= 1 ? prev : prev.filter((pkg) => pkg.id !== pkgId),
    );
  };

  const handleSaveMetrics = async () => {
    setIsSavingMetrics(true);
    try {
      const normalizedPackages = modalPackages.map((p) => {
        const wOz = Math.max(0, Number(p.lbs) || 0) * 16 + Math.max(0, Number(p.oz) || 0);
        return {
          id: p.id || generatePkgLocalId(),
          packageCode: p.packageCode || 'package',
          weightInOunces: Number((wOz > 0 ? wOz : 16).toFixed(2)),
          length: Math.max(0, Number(p.length) || 0),
          width: Math.max(0, Number(p.width) || 0),
          height: Math.max(0, Number(p.height) || 0),
        };
      });

      const newTotalOz = normalizedPackages.reduce(
        (sum, p) => sum + p.weightInOunces,
        0,
      );
      const firstPkg = normalizedPackages[0] || { length: 0, width: 0, height: 0 };

      await handleDirectSaveMetrics(
        Number(newTotalOz.toFixed(2)),
        normalizedPackages.length,
        Number(modalCartons),
        Number(modalPallets),
        {
          length: firstPkg.length,
          width: firstPkg.width,
          height: firstPkg.height,
        },
        normalizedPackages,
      );
      setIsMetricsModalOpen(false);
    } catch (err) {
      console.error(err);
    } finally {
      setIsSavingMetrics(false);
    }
  };

  const handleApplyRateFromBrowser = (rate, configUsed) => {
    const normRateSsId = normalizeSsId(rate.carrierId);
    const matchedCarrier =
      activeCarriers.find((c) => normalizeSsId(c.shipStationId) === normRateSsId) ||
      activeCarriers.find((c) => String(c._id) === String(rate.cobraCarrierId));

    const resolvedShippingCost = Number.isFinite(Number(rate.shipmentCost))
      ? Number(rate.shipmentCost)
      : Number(shipping.shippingCost || 0);

    const nextShipping = {
      carrierId: matchedCarrier?._id || rate.cobraCarrierId || '',
      carrierType:
        matchedCarrier?.carrierType ||
        rate.cobraCarrierType ||
        rate.carrierCode ||
        shipping.carrierType,
      serviceCode: rate.serviceCode,
      shipStationId: rate.carrierId || matchedCarrier?.shipStationId || '',
      shippingCost: resolvedShippingCost,
      serviceName: rate.serviceName || formatServiceCodeLabel(rate.serviceCode),
      accountName:
        rate.accountName ||
        rate.carrierFriendlyName ||
        matchedCarrier?.accountName ||
        '',
      packageType: configUsed?.packageCode || rate.packageType || 'package',
    };

    setShipping((prev) => ({
      ...prev,
      ...nextShipping,
    }));

    if (onRateApplied) {
      onRateApplied(nextShipping);
    }

    if (onUpdateFulfillmentData && configUsed) {
      onUpdateFulfillmentData({
        isResidential: Boolean(configUsed.isResidential),
        confirmation: configUsed.confirmation || 'none',
        ...(configUsed.warehouseId ? { shipFromId: configUsed.warehouseId } : {}),
      });
    }

    if (onApplyRateConfig && configUsed) {
      onApplyRateConfig(configUsed);
    }

    toast.success(
      `Shipping method set to ${nextShipping.serviceName} ($${resolvedShippingCost.toFixed(2)})`,
    );

    // Switch back to summary view so the user immediately sees the newly selected method & cost
    setEditingLogistics(false);
    setIsRatesModalOpen(false);
  };

  const renderAdjustmentBadge = () => {
    if (!manuallyAdjustedWeightOunces) return null;
    const isPositive = manuallyAdjustedWeightOunces > 0;
    const absOz = Math.abs(manuallyAdjustedWeightOunces);
    const lbs = Math.floor(absOz / 16);
    const oz = Math.round(absOz % 16);

    let text = isPositive ? '+' : '-';
    if (lbs > 0) text += `${lbs}lb `;
    text += `${oz}oz adj.`;

    return (
      <p
        className={`text-[9px] font-bold mt-1 uppercase tracking-widest ${
          isPositive ? 'text-amber-500' : 'text-blue-500'
        }`}
      >
        {text}
      </p>
    );
  };

  const metricsModal = (
    <AnimatePresence>
      {isMetricsModalOpen && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm"
            onClick={() => {
              if (!isSavingMetrics) setIsMetricsModalOpen(false);
            }}
          />

          <motion.div
            initial={{ scale: 0.95, opacity: 0, y: 10 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.95, opacity: 0, y: 10 }}
            transition={{ type: 'spring', duration: 0.4 }}
            className="relative w-full max-w-lg bg-white/95 backdrop-blur-2xl border border-white/50 p-6 sm:p-8 rounded-[2rem] shadow-2xl max-h-[90vh] overflow-y-auto custom-scrollbar"
          >
            <div className="flex justify-between items-center mb-5 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-xl font-black text-slate-900 tracking-tight flex items-center gap-2">
                  <Weight size={20} className="text-brand-gold" /> Edit Metrics
                </h2>
                <div className="flex items-center gap-2 mt-1 flex-wrap">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
                    Total: {modalTotalLbs} lb {modalRemOz} oz · {modalPackages.length}{' '}
                    {modalPackages.length === 1 ? 'Box' : 'Boxes'}
                  </p>
                  {manuallyAdjustedWeightOunces !== 0 && (
                    <span
                      className={`text-[8px] px-1.5 py-0.5 rounded font-black uppercase tracking-widest ${
                        manuallyAdjustedWeightOunces > 0
                          ? 'bg-amber-100 text-amber-600'
                          : 'bg-blue-100 text-blue-600'
                      }`}
                    >
                      {manuallyAdjustedWeightOunces > 0 ? '+' : '-'}{' '}
                      {Math.floor(Math.abs(manuallyAdjustedWeightOunces) / 16)}lb{' '}
                      {Math.round(Math.abs(manuallyAdjustedWeightOunces) % 16)}oz adj.
                    </span>
                  )}
                </div>
              </div>
              <button
                onClick={() => setIsMetricsModalOpen(false)}
                disabled={isSavingMetrics}
                className="p-2 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-full transition-colors disabled:opacity-50"
              >
                <X size={16} />
              </button>
            </div>

            {/* Dynamic Boxes / Parcels List */}
            <div className="space-y-3 mb-5">
              <div className="flex items-center justify-between">
                <label className="text-[10px] font-black uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <Ruler size={12} className="text-brand-gold" /> Boxes / Parcels (
                  {modalPackages.length})
                </label>
                <button
                  type="button"
                  disabled={isSavingMetrics}
                  onClick={handleAddModalPkg}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-brand-gold text-[10px] font-black uppercase tracking-wider transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <Plus size={11} /> Add Box
                </button>
              </div>

              <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-1 custom-scrollbar">
                {modalPackages.map((pkg, idx) => (
                  <div
                    key={pkg.id}
                    className="p-3.5 bg-slate-50/90 border border-slate-200/80 rounded-2xl space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-black uppercase tracking-widest text-slate-700">
                        Box #{idx + 1}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isSavingMetrics}
                          onClick={() => handleDuplicateModalPkg(pkg)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white hover:bg-amber-50 border border-slate-200 hover:border-amber-300 text-slate-600 hover:text-amber-700 text-[9px] font-black uppercase tracking-wider transition-colors disabled:opacity-50 cursor-pointer"
                          title="Duplicate this box's weight and dimensions"
                        >
                          <Copy size={10} /> Duplicate
                        </button>
                        {modalPackages.length > 1 && (
                          <button
                            type="button"
                            disabled={isSavingMetrics}
                            onClick={() => handleRemoveModalPkg(pkg.id)}
                            className="p-1 rounded-lg bg-white hover:bg-rose-50 border border-slate-200 hover:border-rose-200 text-slate-400 hover:text-rose-600 transition-colors disabled:opacity-50 cursor-pointer"
                            title="Remove this box"
                          >
                            <Trash2 size={11} />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Weight (Lbs / Oz) */}
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="flex items-center bg-white border border-slate-200 rounded-xl focus-within:border-brand-gold focus-within:ring-2 focus-within:ring-brand-gold/20 overflow-hidden transition-all">
                        <input
                          type="number"
                          min="0"
                          disabled={isSavingMetrics}
                          value={pkg.lbs}
                          onChange={(e) =>
                            handleUpdateModalPkg(pkg.id, 'lbs', e.target.value)
                          }
                          className="w-full min-w-0 bg-transparent px-2.5 py-2 text-xs font-bold text-slate-900 outline-none text-center disabled:opacity-50"
                          placeholder="0"
                        />
                        <span className="text-[10px] font-black text-slate-400 pr-2.5 select-none">
                          lb
                        </span>
                      </div>

                      <div className="flex items-center bg-white border border-slate-200 rounded-xl focus-within:border-brand-gold focus-within:ring-2 focus-within:ring-brand-gold/20 overflow-hidden transition-all">
                        <input
                          type="number"
                          min="0"
                          max="15"
                          step="1"
                          disabled={isSavingMetrics}
                          value={pkg.oz}
                          onKeyDown={(e) => {
                            if (['.', 'e', 'E', '+', '-'].includes(e.key)) e.preventDefault();
                          }}
                          onChange={(e) => {
                            let val = parseInt(e.target.value, 10);
                            if (isNaN(val)) val = 0;
                            if (val > 15) val = 15;
                            if (val < 0) val = 0;
                            handleUpdateModalPkg(pkg.id, 'oz', val);
                          }}
                          className="w-full min-w-0 bg-transparent px-2.5 py-2 text-xs font-bold text-slate-900 outline-none text-center disabled:opacity-50"
                          placeholder="0"
                        />
                        <span className="text-[10px] font-black text-slate-400 pr-2.5 select-none">
                          oz
                        </span>
                      </div>
                    </div>

                    {/* Dimensions (L x W x H in) */}
                    <div className="grid grid-cols-3 gap-2">
                      {[
                        { label: 'L', field: 'length' },
                        { label: 'W', field: 'width' },
                        { label: 'H', field: 'height' },
                      ].map(({ label, field }) => (
                        <div
                          key={field}
                          className="flex items-center bg-white border border-slate-200 rounded-xl focus-within:border-brand-gold focus-within:ring-2 focus-within:ring-brand-gold/20 overflow-hidden transition-all"
                        >
                          <span className="text-[10px] font-black text-slate-400 pl-2 select-none">
                            {label}
                          </span>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            disabled={isSavingMetrics}
                            value={pkg[field]}
                            onChange={(e) =>
                              handleUpdateModalPkg(pkg.id, field, e.target.value)
                            }
                            className="w-full min-w-0 bg-transparent px-1 py-2 text-xs font-bold text-slate-900 outline-none text-center disabled:opacity-50"
                            placeholder="0"
                          />
                          <span className="text-[9px] font-bold text-slate-400 pr-2 select-none">
                            in
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Cartons & Pallets */}
            <div className="grid grid-cols-2 gap-4 mb-6 pt-4 border-t border-slate-100">
              <div>
                <label className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1.5 block">
                  Cartons
                </label>
                <input
                  type="number"
                  min="0"
                  disabled={isSavingMetrics}
                  className="w-full bg-slate-50 border border-slate-200 p-3 rounded-xl text-sm font-bold text-slate-900 focus:border-brand-gold focus:ring-2 focus:ring-brand-gold/20 outline-none transition-all disabled:opacity-50"
                  value={modalCartons}
                  onChange={(e) => setModalCartons(e.target.value)}
                />
              </div>

              <div>
                <label className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1.5 block">
                  Pallets
                </label>
                <input
                  type="number"
                  min="0"
                  disabled={isSavingMetrics}
                  className="w-full bg-slate-50 border border-slate-200 p-3 rounded-xl text-sm font-bold text-slate-900 focus:border-brand-gold focus:ring-2 focus:ring-brand-gold/20 outline-none transition-all disabled:opacity-50"
                  value={modalPallets}
                  onChange={(e) => setModalPallets(e.target.value)}
                />
              </div>
            </div>

            <div className="pt-2 flex gap-3">
              <button
                type="button"
                disabled={isSavingMetrics}
                onClick={() => setIsMetricsModalOpen(false)}
                className="flex-1 px-4 py-3.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-xs font-black uppercase tracking-wider transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSavingMetrics}
                onClick={handleSaveMetrics}
                className="flex-[2] flex justify-center items-center gap-2 px-4 py-3.5 bg-slate-900 hover:bg-slate-800 text-brand-gold rounded-xl text-xs font-black uppercase tracking-wider shadow-lg shadow-slate-900/20 transition-all active:scale-95 disabled:opacity-70 disabled:active:scale-100"
              >
                {isSavingMetrics ? (
                  <Loader2 size={16} className="animate-spin text-brand-gold" />
                ) : null}
                {isSavingMetrics ? 'Saving...' : 'Save Metrics'}
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );

  return (
    <>
      <div className="bg-white/40 backdrop-blur-2xl border border-white/60 p-5 rounded-3xl flex flex-col justify-between min-h-[130px] transition-all duration-300 shadow-[0_4px_20px_-4px_rgba(0,0,0,0.05)]">
        <div className="flex justify-between items-center mb-3">
          <h3 className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
            <Truck size={14} /> Shipping Method
          </h3>
          <div className="flex items-center gap-1.5">
            {!['Shipped', 'Delivered', 'Billed', 'Cancelled'].includes(orderStatus) && (
              <button
                type="button"
                onClick={() => setIsRatesModalOpen(true)}
                className="inline-flex items-center gap-1 text-[9px] font-black uppercase tracking-wider text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-2 py-1 rounded-md border border-emerald-200/80 transition-colors cursor-pointer"
                title="Open Rate Browser across all carriers"
              >
                <Search size={10} /> Rates
              </button>
            )}
            <button
              type="button"
              onClick={() => setEditingLogistics(!editingLogistics)}
              className="text-slate-400 hover:text-brand-gold transition-colors duration-200 shrink-0 bg-white/50 p-1.5 rounded-md border border-slate-100"
            >
              {editingLogistics ? (
                <Check size={12} className="text-emerald-600" />
              ) : (
                <Edit2 size={12} />
              )}
            </button>
          </div>
        </div>

        {editingLogistics ? (
          carrierStatus === 'loading' || freightStatus === 'loading' ? (
            <div className="flex flex-col items-center justify-center h-full mt-auto py-6 gap-2 bg-slate-50/50 border border-slate-100 rounded-xl shadow-inner">
              <Loader2 className="animate-spin text-brand-gold" size={24} />
              <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                Syncing Methods...
              </span>
            </div>
          ) : (
            <div className="space-y-3 mt-auto animate-in fade-in duration-300">
              <select
                className="w-full bg-white p-2.5 rounded-xl text-xs font-bold text-slate-800 border border-slate-200 focus:border-brand-gold outline-none shadow-sm cursor-pointer"
                value={resolvedCarrierSelection}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val.startsWith('rateBrowser:')) return;

                  const [carrierId, carrierType, serviceCode] = val.split('|');
                  const matchedParcel = activeCarriers.find(
                    (c) => String(c._id) === String(carrierId),
                  );
                  const matchedFreight = activeFreightProviders.find(
                    (fp) => String(fp._id) === String(carrierId),
                  );
                  const matchedSvc = (matchedParcel?.enabledServices || []).find(
                    (s) => s.serviceCode === serviceCode,
                  );
                  const resolvedShipStationId =
                    matchedParcel?.shipStationId ||
                    matchedFreight?.shipStationAccountId ||
                    '';

                  const nextManual = {
                    carrierId,
                    carrierType,
                    serviceCode,
                    shipStationId: resolvedShipStationId,
                    serviceName: matchedSvc?.serviceName || '',
                    accountName:
                      matchedParcel?.accountName || matchedFreight?.accountName || '',
                  };

                  setShipping((prev) => ({
                    ...prev,
                    ...nextManual,
                  }));

                  if (onRateApplied) {
                    onRateApplied(nextManual);
                  }
                }}
              >
                <option value="||">Select Carrier Service...</option>

                {!isSelectionInDropdown && shipping.serviceCode && (
                  <option value={resolvedCarrierSelection}>
                    {displayMethod.dropdownLabel} (Rate Browser)
                  </option>
                )}

                {activeCarriers.map((carrier) => {
                  const cType = carrier.carrierType || '';
                  const cId = carrier._id || '';
                  const activeServices = (carrier.enabledServices || []).filter(
                    (s) => s.isActive,
                  );
                  if (activeServices.length === 0) return null;

                  return activeServices.map((service) => (
                    <option
                      key={`${cId}-${service.serviceCode}`}
                      value={`${cId}|${cType}|${service.serviceCode}`}
                    >
                      {String(carrier.accountName || '').trim().split(/\s+/)[0]} -{' '}
                      {cType.toUpperCase()} - {service.serviceName}
                    </option>
                  ));
                })}

                {activeFreightProviders.map((fp) => {
                  const cId = fp._id;
                  const cType = fp.providerCode;
                  const serviceCode = `LTL_${fp.providerCode}`;

                  return (
                    <option
                      key={`${cId}-${serviceCode}`}
                      value={`${cId}|${cType}|${serviceCode}`}
                    >
                      LTL FREIGHT: {String(fp.accountName || '').trim().split(/\s+/)[0]} (
                      {fp.providerCode})
                    </option>
                  );
                })}
              </select>

              <input
                type="text"
                placeholder="Manual Tracking Number"
                className="w-full bg-white p-2.5 rounded-xl text-xs font-bold text-slate-800 border border-slate-200 focus:border-brand-gold outline-none shadow-sm placeholder:text-slate-400 placeholder:font-medium"
                value={shipping.trackingNumber || ''}
                onChange={(e) =>
                  setShipping({ ...shipping, trackingNumber: e.target.value })
                }
              />

              <button
                type="button"
                onClick={() => setIsRatesModalOpen(true)}
                className="w-full flex items-center justify-center gap-2 bg-slate-900 text-white p-2.5 rounded-xl text-xs font-black uppercase tracking-wider hover:bg-slate-800 transition-colors shadow-md active:scale-95 cursor-pointer"
              >
                <Search size={14} /> Browse Rates
              </button>
            </div>
          )
        ) : (
          <div className="text-sm font-bold text-slate-900 min-w-0 flex flex-col justify-between h-full mt-auto">
            <div>
              <p
                className="truncate text-slate-900 font-black tracking-tight"
                title={displayMethod.dropdownLabel}
              >
                {displayMethod.title}
              </p>
              {displayMethod.subtitle && (
                <p
                  className="truncate text-[11px] font-semibold text-slate-500 mt-0.5"
                  title={displayMethod.subtitle}
                >
                  {displayMethod.subtitle}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-1.5 mt-1.5 border-b border-slate-100 pb-2">
                <span className="text-slate-500 font-bold text-xs tabular-nums">
                  Cost: ${Number(shipping.shippingCost || 0).toFixed(2)}
                </span>
                {displayPackageBadge && (
                  <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200/80 truncate max-w-[120px]">
                    {displayPackageBadge}
                  </span>
                )}
              </div>
            </div>

            {orderStatus === 'Shipped' && shipping.trackingNumber ? (
              <div className="mt-2">
                <a
                  href={generateTrackingLink(
                    shipping.carrierType,
                    shipping.trackingNumber,
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-between w-full text-blue-600 hover:text-blue-800 text-[10px] font-mono bg-blue-50/50 hover:bg-blue-50 px-2.5 py-1.5 rounded-lg transition-colors border border-blue-100"
                >
                  <span className="truncate">{shipping.trackingNumber}</span>
                  <ExternalLink size={12} className="shrink-0 ml-2" />
                </a>
              </div>
            ) : (
              shipping.trackingNumber &&
              orderStatus !== 'Shipped' && (
                <p className="text-slate-400 text-[10px] break-all font-mono mt-2 bg-slate-50 px-2 py-1.5 rounded-lg border border-slate-100">
                  Tracking: {shipping.trackingNumber}
                </p>
              )
            )}
          </div>
        )}
      </div>

      <div className="bg-white/40 backdrop-blur-2xl border border-white/60 p-5 rounded-3xl flex flex-col justify-between min-h-[130px] transition-all duration-300 shadow-[0_4px_20px_-4px_rgba(0,0,0,0.05)]">
        <div className="flex justify-between items-center mb-3">
          <h3 className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
            <Weight size={14} /> Shipment Metrics
            {isWeightMismatched && (
              <AlertTriangle
                size={12}
                className="text-amber-500 ml-1"
                title="Item weight and package weight do not match"
              />
            )}
          </h3>
          <button
            type="button"
            onClick={handleOpenMetricsModal}
            className="text-slate-400 hover:text-brand-gold transition-colors duration-200 shrink-0 bg-white/50 p-1.5 rounded-md border border-slate-100"
          >
            <Edit2 size={12} />
          </button>
        </div>

        <div className="mt-auto space-y-2.5">
          <div
            className={`text-xs font-bold text-slate-900 grid gap-2 items-end pb-1 ${
              hasWeight
                ? 'grid-cols-5 divide-x divide-slate-200/60'
                : 'grid-cols-3 divide-x divide-slate-200/60'
            }`}
          >
            {hasWeight && (
              <div className="col-span-2">
                <p className="text-base sm:text-lg font-black text-slate-800 tracking-tight flex items-baseline">
                  {displayLbs}{' '}
                  <span className="text-[9px] font-bold text-slate-400 mr-1 ml-0.5">
                    lb
                  </span>
                  {displayOz}{' '}
                  <span className="text-[9px] font-bold text-slate-400 ml-0.5">
                    oz
                  </span>
                </p>
                <p className="text-slate-400 text-[8px] font-bold mt-0.5 uppercase tracking-wider">
                  Total Wgt
                </p>
                {renderAdjustmentBadge()}
              </div>
            )}

            <div className={`${hasWeight ? 'pl-2 sm:pl-2' : ''} flex flex-col justify-end`}>
              <p className="text-lg sm:text-xl font-black text-slate-800 tracking-tight truncate">
                {displayBoxes}
              </p>
              <p className="text-slate-400 text-[8px] font-bold mt-0.5 uppercase tracking-wider">
                Boxes
              </p>
            </div>
            <div className="pl-2 sm:pl-2 flex flex-col justify-end">
              <p className="text-lg sm:text-xl font-black text-slate-800 tracking-tight truncate">
                {cartoonsCount}
              </p>
              <p className="text-slate-400 text-[8px] font-bold mt-0.5 uppercase tracking-wider">
                Cartons
              </p>
            </div>
            <div className="pl-2 sm:pl-2 flex flex-col justify-end">
              <p className="text-lg sm:text-xl font-black text-slate-800 tracking-tight truncate">
                {palletsCount}
              </p>
              <p className="text-slate-400 text-[8px] font-bold mt-0.5 uppercase tracking-wider">
                Pallets
              </p>
            </div>
          </div>

          {hasDimensions && (
            <div className="pt-2 border-t border-slate-200/60 flex items-center justify-between text-[10px] font-bold text-slate-500">
              <span className="inline-flex items-center gap-1 uppercase tracking-wider text-slate-400 font-black text-[9px]">
                <Ruler size={11} className="text-brand-gold" /> Dims
              </span>
              <span className="font-mono font-black text-slate-700">
                {displayLength} × {displayWidth} × {displayHeight} in
                {displayBoxes > 1 && (
                  <span className="text-slate-400 font-sans ml-1">
                    (+{displayBoxes - 1} more)
                  </span>
                )}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* ShipStation-Style Rate Browser Modal */}
      <RateBrowserModal
        isOpen={isRatesModalOpen}
        onClose={() => setIsRatesModalOpen(false)}
        onApplyRate={handleApplyRateFromBrowser}
        shipmentId={shipmentId}
        orderId={resolvedOrderId}
        orderNumber={resolvedOrderNumber}
        address={resolvedAddress}
        packages={packages}
        totalWeightOz={totalItemWeightOz}
        warehouses={warehouses}
        selectedShipFromId={selectedShipFromId}
        isResidentialDefault={isResidential}
        confirmationDefault={confirmation}
        activeCarriers={activeCarriers}
        currentServiceCode={shipping.serviceCode}
        currentCarrierShipStationId={shipping.shipStationId}
      />

      {typeof document !== 'undefined'
        ? createPortal(metricsModal, document.body)
        : metricsModal}
    </>
  );
}