import React, { useEffect, useMemo, useRef, useCallback } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { motion, AnimatePresence } from 'framer-motion';
import {
  CloudUpload,
  X,
  MapPin,
  Truck,
  PackageCheck,
  MessageSquare,
  Loader2,
  Plus,
  Trash2,
  Scale,
  Maximize,
  RefreshCw,
  AlertCircle,
} from 'lucide-react';
import { fetchCarrierPackages } from '../../store/slices/carrierSlice';
import { fetchInventory } from '../../store/slices/inventorySlice';

const roundDim = (val) => Number((Number(val) || 0).toFixed(2));

const parsePositiveNum = (...candidates) => {
  for (const val of candidates) {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0) return num;
  }
  return 0;
};

// Matches inventory by SKU / corporateSku / productCode / itemCode, preferring the order's customer
const findMatchingInventoryItem = (inventoryData, sku, customerId = null) => {
  if (!sku || !Array.isArray(inventoryData) || inventoryData.length === 0) return null;
  const normalized = String(sku).trim().toLowerCase();

  const matchesSku = (inv) =>
    [inv?.sku, inv?.corporateSku, inv?.productCode, inv?.itemCode].some(
      (code) => String(code || '').trim().toLowerCase() === normalized,
    );

  if (customerId) {
    const exactCustomerMatch = inventoryData.find(
      (inv) =>
        matchesSku(inv) &&
        String(inv?.customer?._id || inv?.customer || '') === String(customerId),
    );
    if (exactCustomerMatch) return exactCustomerMatch;
  }

  return inventoryData.find(matchesSku) || null;
};

// Reads dimensions whether stored flat (inv.length) or nested (inv.dimensions.length, etc.)
const extractItemDimensions = (inv, lineItem) => {
  const length = parsePositiveNum(
    inv?.length,
    inv?.dimensions?.length,
    inv?.packageDimensions?.length,
    inv?.shippingDimensions?.length,
    inv?.itemLength,
    lineItem?.length,
    lineItem?.dimensions?.length,
  );
  const width = parsePositiveNum(
    inv?.width,
    inv?.dimensions?.width,
    inv?.packageDimensions?.width,
    inv?.shippingDimensions?.width,
    inv?.itemWidth,
    lineItem?.width,
    lineItem?.dimensions?.width,
  );
  const height = parsePositiveNum(
    inv?.height,
    inv?.dimensions?.height,
    inv?.packageDimensions?.height,
    inv?.shippingDimensions?.height,
    inv?.itemHeight,
    lineItem?.height,
    lineItem?.dimensions?.height,
  );

  return {
    length: roundDim(length),
    width: roundDim(width),
    height: roundDim(height),
    hasDimensions: length > 0 && width > 0 && height > 0,
  };
};

export default function CreateShipmentModal({
  isOpen,
  onClose,
  onSubmit,
  isCreatingShipment,
  address,
  shipping,
  packages,
  notes,
  onAddPackage,
  onUpdatePackage,
  onRemovePackage,
  onWeightChange,
  cartoonsCount,
  setCartoonsCount,
  items: itemsProp,
  inventoryData: inventoryDataProp,
}) {
  const dispatch = useDispatch();
  const hasAutoSyncedRef = useRef(false);

  // Carrier & package types from Redux
  const { items: carriersData = [], packageTypes, packageStatus } = useSelector(
    (state) => state.carriers || {},
  );

  // Order & inventory fallback from Redux so this modal works standalone without extra prop wiring
  const currentOrder = useSelector((state) => state.orders?.currentOrder || null);
  const { items: reduxInventory = [], status: inventoryStatus } = useSelector(
    (state) => state.inventory || {},
  );

  const inventoryData = useMemo(
    () =>
      Array.isArray(inventoryDataProp) && inventoryDataProp.length > 0
        ? inventoryDataProp
        : reduxInventory,
    [inventoryDataProp, reduxInventory],
  );

  const orderItems = useMemo(() => {
    if (Array.isArray(itemsProp) && itemsProp.length > 0) return itemsProp;
    if (Array.isArray(currentOrder?.items)) return currentOrder.items;
    return [];
  }, [itemsProp, currentOrder?.items]);

  const orderCustomerId =
    currentOrder?.customer?._id || currentOrder?.customer || null;

  // Fetch inventory if not loaded yet when the modal opens
  useEffect(() => {
    if (isOpen && inventoryData.length === 0 && inventoryStatus === 'idle') {
      dispatch(fetchInventory());
    }
  }, [isOpen, inventoryData.length, inventoryStatus, dispatch]);

  // Trigger package types fetch when modal opens and a carrier is selected
  useEffect(() => {
    if (isOpen && shipping?.carrierId) {
      const activeCarrier = carriersData.find(
        (c) => String(c._id) === String(shipping.carrierId),
      );
      if (activeCarrier?.shipStationId) {
        dispatch(fetchCarrierPackages(activeCarrier.shipStationId));
      }
    }
  }, [isOpen, shipping?.carrierId, carriersData, dispatch]);

  // Resolve per-line-item and aggregate dimensions from inventory
  const inventoryDimSummary = useMemo(() => {
    let maxLength = 0;
    let maxWidth = 0;
    let stackedHeight = 0;
    let matchedCount = 0;

    const lineItems = orderItems.map((item, idx) => {
      const qty = Math.max(1, Number(item.qty ?? item.quantity ?? 1));
      const matchedInv = findMatchingInventoryItem(
        inventoryData,
        item.sku,
        orderCustomerId,
      );
      const dims = extractItemDimensions(matchedInv, item);

      if (dims.length > maxLength) maxLength = dims.length;
      if (dims.width > maxWidth) maxWidth = dims.width;
      if (dims.height > 0) stackedHeight += dims.height * qty;
      if (dims.hasDimensions) matchedCount += 1;

      return {
        key: item.id || item._id || `${item.sku || 'item'}_${idx}`,
        sku: item.sku || 'N/A',
        name: item.name || 'Item',
        qty,
        ...dims,
      };
    });

    const length = roundDim(maxLength);
    const width = roundDim(maxWidth);
    const height = roundDim(stackedHeight);

    return {
      lineItems,
      length,
      width,
      height,
      matchedCount,
      hasAnyDimension: length > 0 || width > 0 || height > 0,
      hasFullDimensions: length > 0 && width > 0 && height > 0,
    };
  }, [orderItems, inventoryData, orderCustomerId]);

  // Apply inventory dimensions to packages (distributes stacked height across multi-box shipments)
  const applyInventoryDimensions = useCallback(() => {
    if (!inventoryDimSummary.hasAnyDimension || !packages?.length) return;

    const boxCount = packages.length;
    const perBoxHeight =
      inventoryDimSummary.height > 0
        ? roundDim(inventoryDimSummary.height / boxCount)
        : 0;

    packages.forEach((pkg) => {
      if (inventoryDimSummary.length > 0) {
        onUpdatePackage(pkg.id, 'length', inventoryDimSummary.length);
      }
      if (inventoryDimSummary.width > 0) {
        onUpdatePackage(pkg.id, 'width', inventoryDimSummary.width);
      }
      if (perBoxHeight > 0) {
        onUpdatePackage(pkg.id, 'height', perBoxHeight);
      }
    });
  }, [inventoryDimSummary, packages, onUpdatePackage]);

  // Reset auto-sync guard whenever the modal closes
  useEffect(() => {
    if (!isOpen) {
      hasAutoSyncedRef.current = false;
    }
  }, [isOpen]);

  // Auto-populate Box 1 from inventory when modal opens if dimensions are empty or default 10x10x10
  useEffect(() => {
    if (
      !isOpen ||
      hasAutoSyncedRef.current ||
      !inventoryDimSummary.hasAnyDimension ||
      !packages?.length
    ) {
      return;
    }

    const firstPkg = packages[0];
    const curL = Number(firstPkg?.length) || 0;
    const curW = Number(firstPkg?.width) || 0;
    const curH = Number(firstPkg?.height) || 0;

    const hasMissingDim = curL <= 0 || curW <= 0 || curH <= 0;
    const isDefaultPlaceholder = curL === 10 && curW === 10 && curH === 10;
    const hasExistingShipStationShipment = Boolean(
      currentOrder?.shipstationDetails?.orderId &&
        String(currentOrder?.shipstationDetails?.orderStatus || '').toLowerCase() !==
          'cancelled',
    );

    if (
      packages.length === 1 &&
      (hasMissingDim || (!hasExistingShipStationShipment && isDefaultPlaceholder))
    ) {
      if (inventoryDimSummary.length > 0) {
        onUpdatePackage(firstPkg.id, 'length', inventoryDimSummary.length);
      }
      if (inventoryDimSummary.width > 0) {
        onUpdatePackage(firstPkg.id, 'width', inventoryDimSummary.width);
      }
      if (inventoryDimSummary.height > 0) {
        onUpdatePackage(firstPkg.id, 'height', inventoryDimSummary.height);
      }
    }

    hasAutoSyncedRef.current = true;
  }, [
    isOpen,
    inventoryDimSummary,
    packages,
    currentOrder?.shipstationDetails?.orderId,
    currentOrder?.shipstationDetails?.orderStatus,
    onUpdatePackage,
  ]);

  // --- Bulletproof Array Extraction to prevent .map() crashes ---
  const safePackageTypes = useMemo(() => {
    let list = [];
    if (Array.isArray(packageTypes)) list = packageTypes;
    else if (Array.isArray(packageTypes?.packages)) list = packageTypes.packages;
    else if (Array.isArray(packageTypes?.data)) list = packageTypes.data;

    const hasDefaultPackage = list.some(
      (pt) => (pt.packageCode || pt.package_code || pt.code) === 'package',
    );

    return hasDefaultPackage
      ? list
      : [{ packageCode: 'package', name: 'Package (Custom Box)' }, ...list];
  }, [packageTypes]);

  // --- Aggregate Summary Calculations ---
  const totalOunces = packages.reduce(
    (sum, pkg) => sum + (Number(pkg.weightInOunces) || 0),
    0,
  );
  const summaryLbs = Math.floor(totalOunces / 16);
  const summaryOz = Number((totalOunces % 16).toFixed(1));

  // Approximate stacking calculation for final dimensions
  const finalLength = roundDim(
    Math.max(0, ...packages.map((p) => Number(p.length) || 0)),
  );
  const finalWidth = roundDim(
    Math.max(0, ...packages.map((p) => Number(p.width) || 0)),
  );
  const finalHeight = roundDim(
    packages.reduce((sum, p) => sum + (Number(p.height) || 0), 0),
  );

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
            onClick={() => !isCreatingShipment && onClose()}
          />

          {/* Modal Content */}
          <motion.div
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.95, opacity: 0 }}
            className="relative w-full max-w-2xl bg-white/95 backdrop-blur-xl border border-white/50 p-6 rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
          >
            {/* Modal Header */}
            <div className="flex justify-between items-center mb-4 shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-blue-100 text-blue-600 rounded-full flex items-center justify-center border border-blue-200">
                  <CloudUpload size={20} />
                </div>
                <div>
                  <h2 className="text-lg font-black text-slate-900 tracking-tight">
                    Create ShipStation Shipment
                  </h2>
                  <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">
                    Review Payload Information
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onClose()}
                disabled={isCreatingShipment}
                className="text-slate-400 hover:bg-slate-100 p-2 rounded-full transition-colors disabled:opacity-50"
              >
                <X size={16} />
              </button>
            </div>

            {/* Modal Scrollable Body */}
            <div className="flex-1 overflow-y-auto custom-scrollbar pr-2 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200">
                  <h4 className="text-[10px] font-black uppercase text-slate-400 mb-2 flex items-center gap-1.5">
                    <MapPin size={12} /> Destination
                  </h4>
                  <p className="text-xs font-bold text-slate-700">
                    {address.name || 'No Name Provided'}
                  </p>
                  <p className="text-xs text-slate-600">
                    {address.street || 'No Street Provided'} {address.line2}
                  </p>
                  <p className="text-xs text-slate-600">
                    {address.city}, {address.state} {address.zip} {address.country}
                  </p>
                </div>
                <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200">
                  <h4 className="text-[10px] font-black uppercase text-slate-400 mb-2 flex items-center gap-1.5">
                    <Truck size={12} /> Carrier &amp; Service
                  </h4>
                  <p className="text-xs font-bold text-slate-700">
                    {shipping.carrierType || 'Not Selected'}
                  </p>
                  <p className="text-xs text-slate-600">
                    {shipping.serviceCode || 'Not Selected'}
                  </p>
                  <p className="text-[10px] font-bold text-slate-400 mt-2">
                    Zone: Auto-calculated
                  </p>
                </div>
              </div>

              {/* Multi-Package Configuration */}
              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                  <h4 className="text-[10px] font-black uppercase text-slate-400 flex items-center gap-1.5">
                    <PackageCheck size={12} /> Package Configuration
                  </h4>

                  {inventoryDimSummary.hasAnyDimension && (
                    <button
                      type="button"
                      onClick={applyInventoryDimensions}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 text-[10px] font-black uppercase tracking-wider transition-colors cursor-pointer"
                      title="Re-apply dimensions calculated from inventory line items"
                    >
                      <RefreshCw size={11} /> Sync from Inventory
                    </button>
                  )}
                </div>

                {/* SUMMARY BOX: Total Weight & Final Dimensions */}
                <div className="grid grid-cols-2 gap-3 mb-3">
                  <div className="bg-blue-50/50 p-3 rounded-xl border border-blue-100 flex items-center gap-3">
                    <div className="p-2 bg-blue-100 text-blue-500 rounded-lg">
                      <Scale size={16} />
                    </div>
                    <div>
                      <p className="text-[9px] font-black uppercase text-blue-400 mb-0.5 tracking-wider">
                        Total Weight
                      </p>
                      <p className="text-sm font-bold text-blue-700">
                        {summaryLbs}{' '}
                        <span className="text-[10px] text-blue-500 font-medium">
                          lb
                        </span>{' '}
                        {summaryOz}{' '}
                        <span className="text-[10px] text-blue-500 font-medium">
                          oz
                        </span>
                      </p>
                    </div>
                  </div>
                  <div className="bg-emerald-50/50 p-3 rounded-xl border border-emerald-100 flex items-center gap-3">
                    <div className="p-2 bg-emerald-100 text-emerald-500 rounded-lg">
                      <Maximize size={16} />
                    </div>
                    <div>
                      <p className="text-[9px] font-black uppercase text-emerald-400 mb-0.5 tracking-wider">
                        Est. Final Dimensions
                      </p>
                      <p className="text-sm font-bold text-emerald-700">
                        {finalLength} × {finalWidth} × {finalHeight}{' '}
                        <span className="text-[10px] text-emerald-500 font-medium">
                          in
                        </span>
                      </p>
                    </div>
                  </div>
                </div>

                {/* Inventory Line Item Dimensions Breakdown */}
                {inventoryDimSummary.lineItems.length > 0 && (
                  <div className="mb-4 bg-white p-3 rounded-xl border border-slate-200/80">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[9px] font-black uppercase tracking-wider text-slate-400">
                        Inventory Line Item Dimensions
                      </span>
                      {inventoryStatus === 'loading' ? (
                        <span className="inline-flex items-center gap-1 text-[9px] font-bold text-blue-500">
                          <Loader2 size={10} className="animate-spin" /> Loading inventory...
                        </span>
                      ) : inventoryDimSummary.hasAnyDimension ? (
                        <span className="text-[9px] font-black text-emerald-600">
                          Est. {inventoryDimSummary.length} × {inventoryDimSummary.width} ×{' '}
                          {inventoryDimSummary.height} in
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[9px] font-bold text-amber-600">
                          <AlertCircle size={10} /> No inventory dimensions found
                        </span>
                      )}
                    </div>
                    <div className="space-y-1 max-h-24 overflow-y-auto custom-scrollbar pr-1">
                      {inventoryDimSummary.lineItems.map((li) => (
                        <div
                          key={li.key}
                          className="flex items-center justify-between gap-2 text-[11px] text-slate-600"
                        >
                          <span className="truncate font-semibold">
                            <span className="font-mono text-[10px] font-bold text-slate-800">
                              {li.sku}
                            </span>{' '}
                            <span className="text-slate-400">×{li.qty}</span>
                          </span>
                          {li.hasDimensions ? (
                            <span className="font-mono text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200/70 px-1.5 py-0.5 rounded shrink-0">
                              {li.length} × {li.width} × {li.height} in
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold text-amber-600 bg-amber-50 border border-amber-200/70 px-1.5 py-0.5 rounded shrink-0">
                              Not set in Inventory
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Cartoons Input */}
                <div className="mb-5">
                  <label className="text-[9px] font-black uppercase text-slate-400 mb-1.5 block">
                    Cartoons
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={cartoonsCount}
                    onChange={(e) => setCartoonsCount(e.target.value)}
                    className="w-full bg-white p-2.5 rounded-lg text-xs font-bold border border-slate-200 outline-none focus:border-blue-500 shadow-sm transition-all"
                    placeholder="Total Cartoons"
                  />
                </div>

                <div className="space-y-4">
                  {packages.map((pkg, i) => {
                    const lbs = Math.floor((Number(pkg.weightInOunces) || 0) / 16);
                    const oz = roundDim((Number(pkg.weightInOunces) || 0) % 16);

                    return (
                      <div
                        key={pkg.id}
                        className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm relative group"
                      >
                        {packages.length > 1 && (
                          <button
                            type="button"
                            onClick={() => onRemovePackage(pkg.id)}
                            className="absolute top-3 right-3 text-slate-300 hover:text-red-500 transition-colors"
                            title="Remove Box"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}

                        <p className="text-[10px] font-black uppercase tracking-widest text-blue-600 border-b border-slate-100 pb-2 mb-3">
                          Box {i + 1}
                        </p>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          {/* Package Type Dropdown */}
                          <div className="col-span-1 md:col-span-2">
                            <label className="text-[9px] uppercase font-bold text-slate-400 mb-1.5 flex justify-between items-center">
                              <span>Package Type</span>
                              {packageStatus === 'loading' && (
                                <Loader2
                                  size={10}
                                  className="animate-spin text-blue-400"
                                />
                              )}
                            </label>
                            <select
                              value={pkg.packageCode || 'package'}
                              onChange={(e) =>
                                onUpdatePackage(
                                  pkg.id,
                                  'packageCode',
                                  e.target.value,
                                )
                              }
                              className="w-full bg-slate-50 p-2.5 rounded-lg text-xs font-bold border border-slate-200 outline-none focus:border-blue-500 transition-colors shadow-inner cursor-pointer"
                            >
                              {safePackageTypes.map((pt) => {
                                const code =
                                  pt.packageCode || pt.package_code || pt.code;
                                return (
                                  <option key={code} value={code}>
                                    {pt.name}
                                  </option>
                                );
                              })}
                            </select>
                          </div>

                          {/* Split Weight Input */}
                          <div>
                            <label className="text-[9px] uppercase font-bold text-slate-400 mb-1.5 block">
                              Weight
                            </label>
                            <div className="flex gap-2">
                              <div className="flex-1 flex items-center bg-slate-50 border border-slate-200 rounded-lg focus-within:border-blue-500 transition-colors shadow-inner">
                                <input
                                  type="number"
                                  min="0"
                                  value={
                                    lbs === 0 && oz === 0 && !pkg.weightInOunces
                                      ? ''
                                      : lbs
                                  }
                                  onChange={(e) =>
                                    onWeightChange(
                                      pkg.id,
                                      pkg.weightInOunces,
                                      'lbs',
                                      e.target.value,
                                    )
                                  }
                                  className="w-full bg-transparent p-2 text-xs font-bold text-center outline-none"
                                  placeholder="0"
                                />
                                <span className="text-[10px] font-black text-slate-400 pr-3">
                                  lb
                                </span>
                              </div>
                              <div className="flex-1 flex items-center bg-slate-50 border border-slate-200 rounded-lg focus-within:border-blue-500 transition-colors shadow-inner">
                                <input
                                  type="number"
                                  min="0"
                                  max="15.99"
                                  step="0.1"
                                  value={
                                    oz === 0 && lbs === 0 && !pkg.weightInOunces
                                      ? ''
                                      : oz
                                  }
                                  onChange={(e) =>
                                    onWeightChange(
                                      pkg.id,
                                      pkg.weightInOunces,
                                      'oz',
                                      e.target.value,
                                    )
                                  }
                                  className="w-full bg-transparent p-2 text-xs font-bold text-center outline-none"
                                  placeholder="0"
                                />
                                <span className="text-[10px] font-black text-slate-400 pr-3">
                                  oz
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* Split Dimensions Input */}
                          <div>
                            <label className="text-[9px] uppercase font-bold text-slate-400 mb-1.5 block">
                              Dimensions (L x W x H)
                            </label>
                            <div className="flex items-center gap-1.5">
                              <input
                                type="number"
                                min="0"
                                step="0.1"
                                placeholder="L"
                                value={pkg.length !== undefined ? pkg.length : ''}
                                onChange={(e) =>
                                  onUpdatePackage(
                                    pkg.id,
                                    'length',
                                    e.target.value,
                                  )
                                }
                                className="w-full bg-slate-50 p-2 rounded-lg text-xs font-bold text-center border border-slate-200 outline-none focus:border-blue-500 transition-colors shadow-inner"
                              />
                              <span className="text-slate-300 text-xs font-black">
                                ×
                              </span>
                              <input
                                type="number"
                                min="0"
                                step="0.1"
                                placeholder="W"
                                value={pkg.width !== undefined ? pkg.width : ''}
                                onChange={(e) =>
                                  onUpdatePackage(
                                    pkg.id,
                                    'width',
                                    e.target.value,
                                  )
                                }
                                className="w-full bg-slate-50 p-2 rounded-lg text-xs font-bold text-center border border-slate-200 outline-none focus:border-blue-500 transition-colors shadow-inner"
                              />
                              <span className="text-slate-300 text-xs font-black">
                                ×
                              </span>
                              <input
                                type="number"
                                min="0"
                                step="0.1"
                                placeholder="H"
                                value={pkg.height !== undefined ? pkg.height : ''}
                                onChange={(e) =>
                                  onUpdatePackage(
                                    pkg.id,
                                    'height',
                                    e.target.value,
                                  )
                                }
                                className="w-full bg-slate-50 p-2 rounded-lg text-xs font-bold text-center border border-slate-200 outline-none focus:border-blue-500 transition-colors shadow-inner"
                              />
                              <span className="text-[10px] font-black text-slate-400 pl-1">
                                in
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}

                  <button
                    type="button"
                    onClick={onAddPackage}
                    className="w-full py-2.5 flex items-center justify-center gap-1.5 bg-white border border-dashed border-slate-300 hover:border-blue-400 hover:bg-blue-50 text-slate-500 hover:text-blue-600 text-[10px] font-black uppercase tracking-widest rounded-xl transition-all mt-2"
                  >
                    <Plus size={14} /> Add Another Box
                  </button>
                </div>
              </div>

              <div className="bg-amber-50/50 p-4 rounded-2xl border border-amber-100">
                <h4 className="text-[10px] font-black uppercase text-amber-600 mb-2 flex items-center gap-1.5">
                  <MessageSquare size={12} /> Notes Payload
                </h4>
                <p className="text-xs text-amber-800 italic">
                  "{notes || 'No internal notes provided'}"
                </p>
              </div>
            </div>

            {/* Modal Footer Actions */}
            <div className="flex gap-3 pt-4 border-t border-slate-100 shrink-0 mt-2">
              <button
                type="button"
                onClick={() => onClose()}
                disabled={isCreatingShipment}
                className="flex-1 px-4 py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-black uppercase tracking-wider transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => onSubmit()}
                disabled={isCreatingShipment}
                className="flex-[2] flex justify-center items-center gap-2 px-4 py-3 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-black uppercase tracking-wider shadow-lg shadow-blue-500/30 transition-all disabled:opacity-70"
              >
                {isCreatingShipment ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <>
                    <CloudUpload size={16} /> Push to ShipStation
                  </>
                )}
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}