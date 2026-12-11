import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  X,
  GitFork,
  Plus,
  Minus,
  Trash2,
  Package,
  AlertTriangle,
  Hourglass,
  Loader2,
  ArrowRight,
  Info,
} from 'lucide-react';

const BACKORDER_SKUS = new Set(['TD-1200']);

const createSplitBucket = (index) => ({
  id: `split_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 7)}`,
  label: `New Shipment #${index + 1}`,
  quantities: {}, // skuLower -> integer qty moved into this bucket
});

export default function SplitShipmentModal({
  isOpen,
  onClose,
  onSubmit,
  isSplitting = false,
  orderNumber = '',
  orderSource = 'COBRA',
  orderItems = [],
  liveShipStationShipment = null,
  isShipmentCreated = false,
}) {
  const [splitBuckets, setSplitBuckets] = useState([createSplitBucket(0)]);

  // Normalize order items and resolve unique ShipStation item_id when available
  const normalizedItems = useMemo(() => {
    const ssItems = Array.isArray(liveShipStationShipment?.items)
      ? liveShipStationShipment.items
      : [];

    const ssBySku = new Map();
    ssItems.forEach((si) => {
      const key = String(si?.sku || '').trim().toLowerCase();
      if (!key) return;
      if (!ssBySku.has(key)) ssBySku.set(key, []);
      ssBySku.get(key).push(si);
    });

    const grouped = new Map();
    (Array.isArray(orderItems) ? orderItems : []).forEach((item) => {
      const sku = String(item?.sku || '').trim();
      const key = sku.toLowerCase();
      const qty = Math.max(0, Number(item?.quantity ?? item?.qty ?? 0));
      if (!key || qty <= 0) return;

      if (!grouped.has(key)) {
        const ssMatches = ssBySku.get(key) || [];
        // Attach item_id directly only when 1:1 matched; multi-row SKUs are resolved by SKU server-side
        const uniqueItemId =
          ssMatches.length === 1
            ? String(ssMatches[0].item_id || ssMatches[0].itemId || '')
            : '';

        grouped.set(key, {
          key,
          sku,
          name: item?.name || 'Item',
          totalQty: qty,
          unitPrice: Number(item?.unitPrice ?? item?.price ?? 0),
          weight: Number(item?.weight || 0),
          itemId: uniqueItemId,
          isBackorderSku:
            String(orderSource || '').toUpperCase() === 'WOOCOMMERCE' &&
            BACKORDER_SKUS.has(sku.toUpperCase()),
        });
      } else {
        grouped.get(key).totalQty += qty;
      }
    });

    return Array.from(grouped.values());
  }, [orderItems, liveShipStationShipment, orderSource]);

  const totalOrderUnits = useMemo(
    () => normalizedItems.reduce((sum, i) => sum + i.totalQty, 0),
    [normalizedItems],
  );

  // Check if the quick "Split TD-1200 Backorder" shortcut applies
  const backorderShortcutInfo = useMemo(() => {
    const backorderItems = normalizedItems.filter((i) => i.isBackorderSku);
    const backorderUnits = backorderItems.reduce((sum, i) => sum + i.totalQty, 0);
    const nonBackorderUnits = totalOrderUnits - backorderUnits;
    return {
      available: backorderItems.length > 0 && nonBackorderUnits >= 1,
      backorderItems,
      backorderUnits,
      nonBackorderUnits,
    };
  }, [normalizedItems, totalOrderUnits]);

  // Reset buckets when modal opens
  useEffect(() => {
    if (!isOpen) return;
    setSplitBuckets([createSplitBucket(0)]);
  }, [isOpen]);

  // Lock body scroll & Escape key
  useEffect(() => {
    if (!isOpen) return undefined;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape' && !isSplitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = 'unset';
      window.removeEventListener('keydown', onKey);
    };
  }, [isOpen, isSplitting, onClose]);

  // Compute remaining units per item and overall totals
  const { remainingByKey, totalMovedUnits, remainingOrderUnits, bucketSummaries } =
    useMemo(() => {
      const movedByKey = {};
      let movedTotal = 0;

      const summaries = splitBuckets.map((bucket) => {
        let bucketUnits = 0;
        let bucketLineCount = 0;
        Object.entries(bucket.quantities).forEach(([key, q]) => {
          const val = Math.max(0, parseInt(q, 10) || 0);
          if (val > 0) {
            movedByKey[key] = (movedByKey[key] || 0) + val;
            movedTotal += val;
            bucketUnits += val;
            bucketLineCount += 1;
          }
        });
        return {
          id: bucket.id,
          units: bucketUnits,
          lineCount: bucketLineCount,
        };
      });

      const remainingMap = {};
      normalizedItems.forEach((item) => {
        remainingMap[item.key] = Math.max(
          0,
          item.totalQty - (movedByKey[item.key] || 0),
        );
      });

      return {
        remainingByKey: remainingMap,
        totalMovedUnits: movedTotal,
        remainingOrderUnits: Math.max(0, totalOrderUnits - movedTotal),
        bucketSummaries: summaries,
      };
    }, [splitBuckets, normalizedItems, totalOrderUnits]);

  const setBucketItemQty = (bucketId, itemKey, nextQtyRaw) => {
    const item = normalizedItems.find((i) => i.key === itemKey);
    if (!item) return;

    const usedInOtherBuckets = splitBuckets.reduce((sum, b) => {
      if (b.id === bucketId) return sum;
      return sum + (parseInt(b.quantities[itemKey], 10) || 0);
    }, 0);

    const maxForThisBucket = Math.max(0, item.totalQty - usedInOtherBuckets);
    const parsed = Math.max(0, parseInt(nextQtyRaw, 10) || 0);
    const clamped = Math.min(parsed, maxForThisBucket);

    setSplitBuckets((prev) =>
      prev.map((bucket) =>
        bucket.id === bucketId
          ? {
              ...bucket,
              quantities: {
                ...bucket.quantities,
                [itemKey]: clamped,
              },
            }
          : bucket,
      ),
    );
  };

  const handleAddBucket = () => {
    setSplitBuckets((prev) => [...prev, createSplitBucket(prev.length)]);
  };

  const handleRemoveBucket = (bucketId) => {
    setSplitBuckets((prev) => {
      if (prev.length <= 1) return prev;
      return prev
        .filter((b) => b.id !== bucketId)
        .map((b, idx) => ({ ...b, label: `New Shipment #${idx + 1}` }));
    });
  };

  const handleSplitBackorderShortcut = () => {
    if (!backorderShortcutInfo.available) return;
    const quantities = {};
    backorderShortcutInfo.backorderItems.forEach((item) => {
      quantities[item.key] = item.totalQty;
    });
    setSplitBuckets([
      {
        ...createSplitBucket(0),
        label: 'New Shipment #1 (Backorder)',
        quantities,
      },
    ]);
  };

  const hasEmptyBucket = bucketSummaries.some((s) => s.units === 0);
  const nonEmptyBucketsCount = bucketSummaries.filter((s) => s.units > 0).length;

  const validationError = useMemo(() => {
    if (totalOrderUnits < 2) {
      return 'At least 2 total item units are required to split a shipment.';
    }
    if (totalMovedUnits < 1) {
      return 'Select at least 1 item unit to move into a new shipment.';
    }
    if (remainingOrderUnits < 1) {
      return 'At least 1 item unit must remain on the original shipment.';
    }
    return null;
  }, [totalOrderUnits, totalMovedUnits, remainingOrderUnits]);

  const handleConfirmSplit = () => {
    if (validationError || isSplitting) return;

    const itemByKey = new Map(normalizedItems.map((i) => [i.key, i]));

    const shipmentsPayload = splitBuckets
      .map((bucket) => {
        const items = Object.entries(bucket.quantities)
          .map(([key, qty]) => {
            const count = parseInt(qty, 10) || 0;
            if (count < 1) return null;
            const meta = itemByKey.get(key);
            if (!meta) return null;
            return {
              sku: meta.sku,
              ...(meta.itemId ? { item_id: meta.itemId } : {}),
              quantity: count,
            };
          })
          .filter(Boolean);

        return items.length > 0 ? { items } : null;
      })
      .filter(Boolean);

    if (shipmentsPayload.length === 0) return;
    onSubmit(shipmentsPayload);
  };

  const modalContent = (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-5">
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 bg-slate-900/55 backdrop-blur-sm"
            onClick={() => !isSplitting && onClose()}
          />

          {/* Modal Container */}
          <motion.div
            initial={{ scale: 0.96, opacity: 0, y: 10 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.96, opacity: 0, y: 10 }}
            transition={{ duration: 0.2 }}
            className="relative w-full max-w-3xl max-h-[88vh] bg-white rounded-3xl shadow-2xl border border-slate-200/80 flex flex-col overflow-hidden"
          >
            {/* Header */}
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0 bg-white">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-slate-900 text-brand-gold flex items-center justify-center shrink-0 shadow-sm">
                  <GitFork size={18} />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-base sm:text-lg font-black text-slate-900 tracking-tight">
                      Split Shipment
                    </h2>
                    {orderNumber && (
                      <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200">
                        {orderNumber}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] font-semibold text-slate-500 mt-0.5">
                    Move items into one or more new shipments. Unselected quantities stay on the original order.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                disabled={isSplitting}
                className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors disabled:opacity-40 cursor-pointer"
                title="Close (Esc)"
              >
                <X size={18} />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto custom-scrollbar p-5 sm:p-6 space-y-5 bg-slate-50/50">
              {/* Info & Quick Backorder Shortcut Bar */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white border border-slate-200/80 rounded-2xl p-3.5 shadow-2xs">
                <div className="flex items-start gap-2.5 text-xs text-slate-600">
                  <Info size={15} className="text-brand-gold shrink-0 mt-0.5" />
                  <p className="leading-relaxed">
                    {isShipmentCreated ? (
                      <>
                        Splits both the linked <strong>ShipStation shipment</strong> and this{' '}
                        <strong>COBRA order</strong> into separate shippable orders.
                      </>
                    ) : (
                      <>
                        Splits this <strong>COBRA order</strong> into separate orders before pushing to ShipStation.
                      </>
                    )}
                  </p>
                </div>

                {backorderShortcutInfo.available && (
                  <button
                    type="button"
                    disabled={isSplitting}
                    onClick={handleSplitBackorderShortcut}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-orange-50 hover:bg-orange-100 text-orange-700 border border-orange-200 text-[10px] font-black uppercase tracking-wider transition-all shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <Hourglass size={12} />
                    Split TD-1200 Backorder ({backorderShortcutInfo.backorderUnits})
                  </button>
                )}
              </div>

              {/* Remaining on Original Order Summary */}
              <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-2xs">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <div className="flex items-center gap-2">
                    <Package size={14} className="text-slate-500" />
                    <h3 className="text-xs font-black uppercase tracking-wider text-slate-700">
                      Remaining on Original ({orderNumber || 'Original'})
                    </h3>
                  </div>
                  <span
                    className={`text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-md border ${
                      remainingOrderUnits >= 1
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : 'bg-rose-50 text-rose-700 border-rose-200'
                    }`}
                  >
                    {remainingOrderUnits} / {totalOrderUnits} units staying
                  </span>
                </div>

                <div className="flex flex-wrap gap-2">
                  {normalizedItems.map((item) => {
                    const rem = remainingByKey[item.key] ?? item.totalQty;
                    return (
                      <div
                        key={item.key}
                        className={`inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl border text-xs transition-all ${
                          rem > 0
                            ? 'bg-slate-50 border-slate-200 text-slate-800'
                            : 'bg-slate-50/40 border-dashed border-slate-200 text-slate-400 line-through'
                        }`}
                      >
                        <span className="font-mono font-bold text-[11px]">{item.sku}</span>
                        {item.isBackorderSku && (
                          <span className="text-[8px] font-black uppercase px-1.5 py-0.2 rounded bg-orange-100 text-orange-700 no-underline">
                            Backorder
                          </span>
                        )}
                        <span className="font-black text-[11px] text-slate-900">
                          ×{rem}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* New Split Shipment Buckets */}
              <div className="space-y-4">
                {splitBuckets.map((bucket, bucketIdx) => {
                  const summary = bucketSummaries[bucketIdx] || { units: 0, lineCount: 0 };

                  return (
                    <div
                      key={bucket.id}
                      className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs"
                    >
                      <div className="px-4 py-3 bg-slate-900 text-white flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <GitFork size={14} className="text-brand-gold shrink-0" />
                          <span className="text-xs font-black uppercase tracking-wider truncate">
                            {bucket.label}
                          </span>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-white/10 text-brand-gold">
                            {summary.units} {summary.units === 1 ? 'unit' : 'units'}
                          </span>
                        </div>
                        {splitBuckets.length > 1 && (
                          <button
                            type="button"
                            disabled={isSplitting}
                            onClick={() => handleRemoveBucket(bucket.id)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-40"
                            title="Remove split shipment"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>

                      <div className="divide-y divide-slate-100">
                        {normalizedItems.map((item) => {
                          const assignedQty = parseInt(bucket.quantities[item.key], 10) || 0;
                          const remOnOriginal = remainingByKey[item.key] ?? 0;
                          const maxPossible = assignedQty + remOnOriginal;

                          return (
                            <div
                              key={`${bucket.id}-${item.key}`}
                              className="px-4 py-3 flex items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-xs font-black text-slate-900">
                                    {item.sku}
                                  </span>
                                  {item.isBackorderSku && (
                                    <span className="text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-orange-50 text-orange-700 border border-orange-200">
                                      Backorder SKU
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] font-medium text-slate-500 truncate mt-0.5">
                                  {item.name}
                                </p>
                                <p className="text-[10px] font-bold text-slate-400 mt-0.5">
                                  Total: {item.totalQty} • Available to move: {maxPossible}
                                </p>
                              </div>

                              {/* Quantity Stepper */}
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  disabled={isSplitting || assignedQty <= 0}
                                  onClick={() =>
                                    setBucketItemQty(bucket.id, item.key, assignedQty - 1)
                                  }
                                  className="w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 flex items-center justify-center transition-colors disabled:opacity-35 cursor-pointer"
                                  aria-label={`Decrease quantity for ${item.sku}`}
                                >
                                  <Minus size={13} />
                                </button>

                                <input
                                  type="number"
                                  min="0"
                                  max={maxPossible}
                                  disabled={isSplitting}
                                  value={assignedQty}
                                  onChange={(e) =>
                                    setBucketItemQty(bucket.id, item.key, e.target.value)
                                  }
                                  className={`w-14 h-8 text-center rounded-lg border text-xs font-black outline-none transition-all ${
                                    assignedQty > 0
                                      ? 'border-emerald-500 bg-emerald-50/40 text-emerald-800'
                                      : 'border-slate-200 bg-white text-slate-700'
                                  }`}
                                />

                                <button
                                  type="button"
                                  disabled={isSplitting || assignedQty >= maxPossible}
                                  onClick={() =>
                                    setBucketItemQty(bucket.id, item.key, assignedQty + 1)
                                  }
                                  className="w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 flex items-center justify-center transition-colors disabled:opacity-35 cursor-pointer"
                                  aria-label={`Increase quantity for ${item.sku}`}
                                >
                                  <Plus size={13} />
                                </button>

                                {maxPossible > 0 && assignedQty < maxPossible && (
                                  <button
                                    type="button"
                                    disabled={isSplitting}
                                    onClick={() =>
                                      setBucketItemQty(bucket.id, item.key, maxPossible)
                                    }
                                    className="ml-1 px-2 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-wider bg-slate-100 hover:bg-slate-200 text-slate-600 transition-colors cursor-pointer disabled:opacity-40"
                                    title="Move all remaining units of this item"
                                  >
                                    All
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}

                <button
                  type="button"
                  disabled={isSplitting || remainingOrderUnits <= 1}
                  onClick={handleAddBucket}
                  className="w-full py-2.5 px-4 rounded-xl border-2 border-dashed border-slate-300 hover:border-slate-400 hover:bg-white text-slate-600 text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 transition-all disabled:opacity-40 cursor-pointer"
                >
                  <Plus size={14} /> Add Another Split Shipment
                </button>
              </div>

              {/* Validation / Empty Bucket Warning */}
              {validationError && totalMovedUnits > 0 && (
                <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold flex items-center gap-2.5">
                  <AlertTriangle size={15} className="text-rose-600 shrink-0" />
                  <span>{validationError}</span>
                </div>
              )}

              {!validationError && hasEmptyBucket && splitBuckets.length > 1 && (
                <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold flex items-center gap-2">
                  <Info size={14} className="text-amber-600 shrink-0" />
                  <span>Empty split shipments will be ignored when submitting.</span>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-6 py-4 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="text-xs font-semibold text-slate-500">
                {totalMovedUnits > 0 && !validationError ? (
                  <span>
                    Moving{' '}
                    <strong className="text-slate-900">
                      {totalMovedUnits} {totalMovedUnits === 1 ? 'unit' : 'units'}
                    </strong>{' '}
                    into{' '}
                    <strong className="text-slate-900">
                      {nonEmptyBucketsCount} new{' '}
                      {nonEmptyBucketsCount === 1 ? 'shipment' : 'shipments'}
                    </strong>
                    , keeping{' '}
                    <strong className="text-emerald-700">
                      {remainingOrderUnits}
                    </strong>{' '}
                    on original.
                  </span>
                ) : (
                  <span>Choose item quantities above to create split shipments.</span>
                )}
              </div>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={isSplitting}
                  onClick={onClose}
                  className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-black uppercase tracking-wider transition-colors disabled:opacity-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={Boolean(validationError) || isSplitting}
                  onClick={handleConfirmSplit}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-brand-gold text-xs font-black uppercase tracking-wider shadow-md transition-all active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  {isSplitting ? (
                    <>
                      <Loader2 size={14} className="animate-spin" /> Splitting...
                    </>
                  ) : (
                    <>
                      <GitFork size={14} /> Confirm Split <ArrowRight size={13} />
                    </>
                  )}
                </button>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );

  return typeof document !== 'undefined'
    ? createPortal(modalContent, document.body)
    : modalContent;
}