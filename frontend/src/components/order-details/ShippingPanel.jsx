import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';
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
  Clock,
  DollarSign,
  Ruler,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';

import {
  fetchRateShoppers,
  fetchRatesWithShipmentId,
  clearShipmentRates,
} from '../../store/slices/rateSlice';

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
}) {
  const dispatch = useDispatch();

  // Track Live Rate Shopper Statuses
  const { shipmentRates = [], shipmentRatesStatus } = useSelector((state) => state.rates || {});

  // Tap into the global Redux status to know when DB configurations are loading
  const { status: carrierStatus } = useSelector((state) => state.carriers || {});
  const { status: freightStatus } = useSelector((state) => state.freightProviders || {});

  const [editingLogistics, setEditingLogistics] = useState(false);
  const [isMetricsModalOpen, setIsMetricsModalOpen] = useState(false);
  const [isRatesModalOpen, setIsRatesModalOpen] = useState(false);

  const [isFetchingRates, setIsFetchingRates] = useState(false);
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

  // Resolve current <select> option value even if carrierId was not previously persisted on the order
  const resolvedCarrierSelection = useMemo(() => {
    const sCarrierId = String(shipping.carrierId || '');
    const sCarrierType = String(shipping.carrierType || '');
    const sServiceCode = String(shipping.serviceCode || '');

    if (!sCarrierType && !sServiceCode) return '||';

    const exactParcel = activeCarriers.find(
      (c) =>
        String(c._id) === sCarrierId &&
        (c.enabledServices || []).some((s) => s.isActive && s.serviceCode === sServiceCode)
    );
    if (exactParcel) {
      return `${exactParcel._id}|${exactParcel.carrierType}|${sServiceCode}`;
    }

    const matchedParcel =
      activeCarriers.find(
        (c) =>
          String(c.carrierType || '').toLowerCase() === sCarrierType.toLowerCase() &&
          (c.enabledServices || []).some((s) => s.isActive && s.serviceCode === sServiceCode)
      ) ||
      activeCarriers.find((c) =>
        (c.enabledServices || []).some((s) => s.isActive && s.serviceCode === sServiceCode)
      );
    if (matchedParcel) {
      return `${matchedParcel._id}|${matchedParcel.carrierType}|${sServiceCode}`;
    }

    const matchedFreight = activeFreightProviders.find(
      (fp) =>
        String(fp._id) === sCarrierId ||
        `LTL_${fp.providerCode}` === sServiceCode ||
        String(fp.providerCode || '').toLowerCase() === sCarrierType.toLowerCase()
    );
    if (matchedFreight) {
      return `${matchedFreight._id}|${matchedFreight.providerCode}|LTL_${matchedFreight.providerCode}`;
    }

    return `${sCarrierId}|${sCarrierType}|${sServiceCode}`;
  }, [
    shipping.carrierId,
    shipping.carrierType,
    shipping.serviceCode,
    activeCarriers,
    activeFreightProviders,
  ]);

  // Friendly display label for read-only view
  const displayMethodLabel = useMemo(() => {
    const [selId, selType, selService] = resolvedCarrierSelection.split('|');

    const parcelCarrier =
      activeCarriers.find((c) => String(c._id) === selId) ||
      activeCarriers.find(
        (c) => String(c.carrierType || '').toLowerCase() === String(shipping.carrierType || '').toLowerCase()
      );

    if (parcelCarrier) {
      const svc = (parcelCarrier.enabledServices || []).find(
        (s) => s.serviceCode === (selService || shipping.serviceCode)
      );
      const acctPrefix = String(parcelCarrier.accountName || '').trim().split(/\s+/)[0];
      const carrierCode = String(parcelCarrier.carrierType || shipping.carrierType || '').toUpperCase();
      const serviceLabel = svc?.serviceName || shipping.serviceCode;
      return [acctPrefix, carrierCode, serviceLabel].filter(Boolean).join(' - ');
    }

    const freightProvider = activeFreightProviders.find(
      (fp) => String(fp._id) === selId || `LTL_${fp.providerCode}` === shipping.serviceCode
    );
    if (freightProvider) {
      return `LTL: ${freightProvider.accountName || freightProvider.providerCode}`;
    }

    const rawCarrier = String(shipping.carrierType || '').trim().split(/\s+/)[0];
    if (!rawCarrier && !shipping.serviceCode) return 'No Carrier';
    return `${rawCarrier ? rawCarrier.toUpperCase() : 'No Carrier'}${shipping.serviceCode ? ` - ${shipping.serviceCode}` : ''}`;
  }, [
    resolvedCarrierSelection,
    activeCarriers,
    activeFreightProviders,
    shipping.carrierType,
    shipping.serviceCode,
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

  const [modalLbs, setModalLbs] = useState(0);
  const [modalOz, setModalOz] = useState(0);
  const [modalBoxes, setModalBoxes] = useState(0);
  const [modalCartons, setModalCartons] = useState(0);
  const [modalPallets, setModalPallets] = useState(0);
  const [modalLength, setModalLength] = useState(0);
  const [modalWidth, setModalWidth] = useState(0);
  const [modalHeight, setModalHeight] = useState(0);

  useEffect(() => {
    if (isMetricsModalOpen || isRatesModalOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = 'unset';
    }
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isMetricsModalOpen, isRatesModalOpen]);

  const handleOpenMetricsModal = () => {
    setModalLbs(displayLbs);
    setModalOz(displayOz);
    setModalBoxes(displayBoxes);
    setModalCartons(cartoonsCount || 0);
    setModalPallets(palletsCount || 0);
    setModalLength(displayLength);
    setModalWidth(displayWidth);
    setModalHeight(displayHeight);
    setIsMetricsModalOpen(true);
  };

  const handleSaveMetrics = async () => {
    setIsSavingMetrics(true);
    try {
      const newTotalOz = Number(modalLbs) * 16 + Number(modalOz);
      const newDimensions = {
        length: Math.max(0, Number(modalLength) || 0),
        width: Math.max(0, Number(modalWidth) || 0),
        height: Math.max(0, Number(modalHeight) || 0),
      };
      await handleDirectSaveMetrics(
        newTotalOz,
        Number(modalBoxes),
        Number(modalCartons),
        Number(modalPallets),
        newDimensions
      );
      setIsMetricsModalOpen(false);
    } catch (err) {
      console.error(err);
    } finally {
      setIsSavingMetrics(false);
    }
  };

  const handleBrowseRates = async () => {
    if (!shipmentId) {
      toast.error('Shipment ID Missing', {
        description: 'Cannot fetch live rates until the order is pushed to ShipStation.',
      });
      return;
    }

    setIsRatesModalOpen(true);
    setIsFetchingRates(true);

    try {
      let extractedCarrierIds = activeCarriers
        .map((c) => c.shipStationId)
        .filter(Boolean);

      try {
        const shoppers = await dispatch(fetchRateShoppers()).unwrap();
        const shopperCarrierIds = [
          ...new Set(
            (shoppers || []).flatMap(
              (s) => s.services?.map((svc) => svc.carrier_id) || []
            )
          ),
        ].filter(Boolean);

        if (shopperCarrierIds.length > 0) {
          extractedCarrierIds = [
            ...new Set([...extractedCarrierIds, ...shopperCarrierIds]),
          ];
        }
      } catch (shopperErr) {
        console.warn('Rate shoppers lookup skipped:', shopperErr);
      }

      await dispatch(
        fetchRatesWithShipmentId({
          shipmentId,
          rateOptions: { carrier_ids: extractedCarrierIds },
        })
      ).unwrap();
    } catch (err) {
      console.error('Rate fetching failed:', err);
      toast.error('Rate Fetch Error', { description: 'Failed to retrieve live rates.' });
    } finally {
      setIsFetchingRates(false);
    }
  };

  const handleSelectRate = (serviceCode) => {
    let matchedCarrierId = shipping.carrierId;
    let matchedCarrierType = shipping.carrierType;
    let matchedShipStationId = shipping.shipStationId || '';

    const parentCarrier =
      activeCarriers.find((c) =>
        (c.enabledServices || []).some((s) => s.isActive && s.serviceCode === serviceCode)
      ) ||
      activeCarriers.find((c) =>
        (c.enabledServices || []).some((s) => s.serviceCode === serviceCode)
      );

    if (parentCarrier) {
      matchedCarrierId = parentCarrier._id;
      matchedCarrierType = parentCarrier.carrierType;
      matchedShipStationId = parentCarrier.shipStationId || '';
    }

    setShipping({
      ...shipping,
      carrierId: matchedCarrierId,
      carrierType: matchedCarrierType,
      serviceCode,
      shipStationId: matchedShipStationId,
    });

    setIsRatesModalOpen(false);
    dispatch(clearShipmentRates());
  };

  // Helper to visually display manual weight adjustments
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

  const modals = (
    <>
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
              className="relative w-full max-w-md bg-white/95 backdrop-blur-2xl border border-white/50 p-6 sm:p-8 rounded-[2rem] shadow-2xl max-h-[90vh] overflow-y-auto custom-scrollbar"
            >
              <div className="flex justify-between items-center mb-6 border-b border-slate-100 pb-4">
                <div>
                  <h2 className="text-xl font-black text-slate-900 tracking-tight flex items-center gap-2">
                    <Weight size={20} className="text-brand-gold" /> Edit Metrics
                  </h2>
                  <div className="flex items-center gap-2 mt-1">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
                      Update logistics data manually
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

              <div className="grid grid-cols-2 gap-4 mb-6">
                <div className="col-span-1">
                  <label className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1.5 block">
                    Total Weight (Lbs)
                  </label>
                  <input
                    type="number"
                    min="0"
                    disabled={isSavingMetrics}
                    className="w-full bg-slate-50 border border-slate-200 p-3 rounded-xl text-sm font-bold text-slate-900 focus:border-brand-gold focus:ring-2 focus:ring-brand-gold/20 outline-none transition-all disabled:opacity-50"
                    value={modalLbs}
                    onChange={(e) => setModalLbs(e.target.value)}
                  />
                </div>

                <div className="col-span-1">
                  <label className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1.5 block">
                    Total Weight (Oz)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="15"
                    step="1"
                    disabled={isSavingMetrics}
                    className="w-full bg-slate-50 border border-slate-200 p-3 rounded-xl text-sm font-bold text-slate-900 focus:border-brand-gold focus:ring-2 focus:ring-brand-gold/20 outline-none transition-all disabled:opacity-50"
                    value={modalOz}
                    onKeyDown={(e) => {
                      if (
                        e.key === '.' ||
                        e.key === 'e' ||
                        e.key === 'E' ||
                        e.key === '+' ||
                        e.key === '-'
                      ) {
                        e.preventDefault();
                      }
                    }}
                    onChange={(e) => {
                      let val = parseInt(e.target.value, 10);
                      if (isNaN(val)) val = 0;
                      if (val > 15) val = 15;
                      if (val < 0) val = 0;
                      setModalOz(val);
                    }}
                  />
                </div>

                {/* Package Dimensions (L x W x H in inches) */}
                <div className="col-span-2 border-t border-slate-100 pt-4">
                  <label className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1.5 flex items-center gap-1.5">
                    <Ruler size={12} className="text-brand-gold" /> Package Dimensions (L × W × H in)
                  </label>
                  <div className="grid grid-cols-3 gap-2.5">
                    {[
                      { label: 'L', val: modalLength, setter: setModalLength },
                      { label: 'W', val: modalWidth, setter: setModalWidth },
                      { label: 'H', val: modalHeight, setter: setModalHeight },
                    ].map(({ label, val, setter }) => (
                      <div
                        key={label}
                        className="flex items-center bg-slate-50 border border-slate-200 rounded-xl focus-within:border-brand-gold focus-within:ring-2 focus-within:ring-brand-gold/20 overflow-hidden transition-all"
                      >
                        <span className="text-[10px] font-black text-slate-400 pl-2.5 select-none">
                          {label}
                        </span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          disabled={isSavingMetrics}
                          value={val}
                          onChange={(e) => setter(e.target.value)}
                          className="w-full min-w-0 bg-transparent px-1.5 py-2.5 text-sm font-bold text-slate-900 outline-none text-center disabled:opacity-50"
                          placeholder="0"
                        />
                        <span className="text-[10px] font-bold text-slate-400 pr-2.5 select-none">
                          in
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="col-span-2 border-t border-slate-100 pt-4">
                  <label className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1.5 block">
                    Total Boxes / Parcels
                  </label>
                  <input
                    type="number"
                    min="1"
                    disabled={isSavingMetrics}
                    className="w-full bg-slate-50 border border-slate-200 p-3 rounded-xl text-sm font-bold text-slate-900 focus:border-brand-gold focus:ring-2 focus:ring-brand-gold/20 outline-none transition-all disabled:opacity-50"
                    value={modalBoxes}
                    onChange={(e) => setModalBoxes(e.target.value)}
                  />
                </div>

                <div className="col-span-1">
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

                <div className="col-span-1">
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

      <AnimatePresence>
        {isRatesModalOpen && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm"
              onClick={() => {
                if (!isFetchingRates) {
                  setIsRatesModalOpen(false);
                  dispatch(clearShipmentRates());
                }
              }}
            />

            <motion.div
              initial={{ scale: 0.95, opacity: 0, y: 10 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 10 }}
              transition={{ type: 'spring', duration: 0.4 }}
              className="relative w-full max-w-lg bg-white/95 backdrop-blur-2xl border border-white/50 p-6 sm:p-8 rounded-[2rem] shadow-2xl flex flex-col max-h-[85vh]"
            >
              <div className="flex justify-between items-center mb-6 border-b border-slate-100 pb-4 shrink-0">
                <div>
                  <h2 className="text-xl font-black text-slate-900 tracking-tight flex items-center gap-2">
                    <Truck size={20} className="text-brand-gold" /> Available Rates
                  </h2>
                  <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mt-1">
                    Select a service to update shipping method
                  </p>
                </div>
                <button
                  onClick={() => {
                    setIsRatesModalOpen(false);
                    dispatch(clearShipmentRates());
                  }}
                  disabled={isFetchingRates}
                  className="p-2 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="overflow-y-auto pr-2 custom-scrollbar flex-1 min-h-[300px]">
                {isFetchingRates || shipmentRatesStatus === 'loading' ? (
                  <div className="flex flex-col items-center justify-center h-full space-y-3 py-10">
                    <Loader2 className="animate-spin text-brand-gold" size={32} />
                    <p className="text-xs font-black tracking-widest uppercase text-slate-400">
                      Fetching Live Rates...
                    </p>
                  </div>
                ) : shipmentRates.length > 0 ? (
                  <div className="space-y-3 pb-4">
                    {shipmentRates.map((rate, index) => (
                      <div
                        key={`${rate.serviceCode}-${index}`}
                        onClick={() => handleSelectRate(rate.serviceCode)}
                        className="group flex flex-col sm:flex-row sm:items-center justify-between p-4 rounded-xl border border-slate-200 bg-white hover:border-brand-gold hover:shadow-md cursor-pointer transition-all active:scale-[0.98]"
                      >
                        <div className="mb-2 sm:mb-0">
                          <p className="text-sm font-bold text-slate-900">{rate.serviceName}</p>
                          <div className="flex items-center gap-3 mt-1 text-[11px] font-medium text-slate-500">
                            <span className="flex items-center gap-1.5 bg-slate-50 px-2 py-1 rounded-md uppercase">
                              <Truck size={12} className="text-slate-400" />
                              {rate.carrierFriendlyName || 'Carrier'}
                            </span>
                            {rate.transitDays && (
                              <span className="flex items-center gap-1.5 bg-slate-50 px-2 py-1 rounded-md">
                                <Clock size={12} className="text-slate-400" />
                                {rate.transitDays} Days
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 text-base font-black text-brand-gold bg-brand-gold/10 px-3 py-1.5 rounded-lg shrink-0">
                          <DollarSign size={14} />
                          {Number(rate.shipmentCost).toFixed(2)}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center h-full space-y-3 py-10 text-center">
                    <AlertTriangle size={32} className="text-slate-300" />
                    <div>
                      <p className="text-sm font-bold text-slate-700">No Rates Found</p>
                      <p className="text-[10px] uppercase tracking-widest font-bold text-slate-400 mt-1">
                        Please ensure the shipping address is valid.
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </>
  );

  return (
    <>
      <div className="bg-white/40 backdrop-blur-2xl border border-white/60 p-5 rounded-3xl flex flex-col justify-between min-h-[130px] transition-all duration-300 shadow-[0_4px_20px_-4px_rgba(0,0,0,0.05)]">
        <div className="flex justify-between items-center mb-3">
          <h3 className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
            <Truck size={14} /> Shipping Method
          </h3>
          <button
            onClick={() => setEditingLogistics(!editingLogistics)}
            className="text-slate-400 hover:text-brand-gold transition-colors duration-200 shrink-0 bg-white/50 p-1.5 rounded-md border border-slate-100"
          >
            {editingLogistics ? <Check size={12} className="text-emerald-600" /> : <Edit2 size={12} />}
          </button>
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
                  const [carrierId, carrierType, serviceCode] = e.target.value.split('|');
                  const matchedParcel = activeCarriers.find((c) => String(c._id) === String(carrierId));
                  const matchedFreight = activeFreightProviders.find((fp) => String(fp._id) === String(carrierId));
                  const resolvedShipStationId =
                    matchedParcel?.shipStationId || matchedFreight?.shipStationAccountId || '';

                  setShipping({
                    ...shipping,
                    carrierId,
                    carrierType,
                    serviceCode,
                    shipStationId: resolvedShipStationId,
                  });
                }}
              >
                <option value="||">Select Carrier Service...</option>

                {/* Map Active Standard Parcel Carriers (Sorted by orderOfServices) */}
                {activeCarriers.map((carrier) => {
                  const cType = carrier.carrierType || '';
                  const cId = carrier._id || '';
                  const activeServices = (carrier.enabledServices || []).filter((s) => s.isActive);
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

                {/* Map Active LTL Freight Providers */}
                {activeFreightProviders.map((fp) => {
                  const cId = fp._id;
                  const cType = fp.providerCode;
                  const serviceCode = `LTL_${fp.providerCode}`;

                  return (
                    <option key={`${cId}-${serviceCode}`} value={`${cId}|${cType}|${serviceCode}`}>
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
                onChange={(e) => setShipping({ ...shipping, trackingNumber: e.target.value })}
              />

              <button
                onClick={handleBrowseRates}
                disabled={isFetchingRates}
                className="w-full flex items-center justify-center gap-2 bg-slate-900 text-white p-2.5 rounded-xl text-xs font-black uppercase tracking-wider hover:bg-slate-800 transition-colors shadow-md active:scale-95 disabled:opacity-70 disabled:cursor-not-allowed"
              >
                {isFetchingRates ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Search size={14} />
                )}
                {isFetchingRates ? 'Fetching...' : 'Browse Rates'}
              </button>
            </div>
          )
        ) : (
          <div className="text-sm font-bold text-slate-900 min-w-0 flex flex-col justify-between h-full mt-auto">
            <div>
              <p className="truncate text-slate-800 tracking-tight" title={displayMethodLabel}>
                {displayMethodLabel}
              </p>
              <p className="text-slate-400 font-medium text-xs mt-1 border-b border-slate-100 pb-2">
                Cost: ${Number(shipping.shippingCost || 0).toFixed(2)}
              </p>
            </div>

            {orderStatus === 'Shipped' && shipping.trackingNumber ? (
              <div className="mt-2">
                <a
                  href={generateTrackingLink(shipping.carrierType, shipping.trackingNumber)}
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
                  <span className="text-[9px] font-bold text-slate-400 mr-1 ml-0.5">lb</span>
                  {displayOz}{' '}
                  <span className="text-[9px] font-bold text-slate-400 ml-0.5">oz</span>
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
              </span>
            </div>
          )}
        </div>
      </div>

      {typeof document !== 'undefined' ? createPortal(modals, document.body) : modals}
    </>
  );
}