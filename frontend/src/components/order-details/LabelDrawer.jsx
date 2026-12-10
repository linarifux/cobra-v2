import React from 'react';
import {
  PackageCheck,
  X,
  MapPin,
  Loader2,
  CheckCircle2,
  Printer,
  Trash2,
  Truck,
  Scale,
  Ruler,
  Info,
} from 'lucide-react';

const formatPkgLabel = (code) =>
  String(code || 'package')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

export default function LabelDrawer({
  fulfillOpen,
  setFulfillOpen,
  fulfillmentData,
  setFulfillmentData,
  warehouses,
  isLoadingWarehouses,
  isLabelPurchased,
  isShipmentCreated,
  handleGenerateLabel,
  isGeneratingLabel,
  handleCancelShipment,
  isCancellingShipment,
  handlePrintPurchasedLabel,
  isDownloadingLabel,
  handleVoidLabel,
  isVoidingLabel,
  shipping = {},
  packages = [],
  totalWeightOz = 0,
}) {
  const effectiveWeightOz =
    Number(totalWeightOz) > 0
      ? Number(totalWeightOz)
      : packages.reduce((sum, p) => sum + (Number(p.weightInOunces) || 0), 0);
  const lbs = Math.floor(effectiveWeightOz / 16);
  const oz = Number((effectiveWeightOz % 16).toFixed(2));
  const primaryPkg = packages?.[0] || {};
  const dimsText =
    Number(primaryPkg.length) > 0 &&
    Number(primaryPkg.width) > 0 &&
    Number(primaryPkg.height) > 0
      ? `${primaryPkg.length} × ${primaryPkg.width} × ${primaryPkg.height} in`
      : 'Not set';

  const methodTitle = shipping.serviceName
    ? shipping.serviceName
    : [
        String(shipping.carrierType || '').toUpperCase(),
        shipping.serviceCode || '',
      ]
        .filter(Boolean)
        .join(' — ') || 'Not Selected';

  const accountSubtitle =
    shipping.accountName ||
    (shipping.shipStationId ? `Account ID: ${shipping.shipStationId}` : '');

  const confirmationLabel = String(fulfillmentData.confirmation || 'none')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

  return (
    <div
      className={`fixed inset-0 z-50 flex justify-end transition-opacity duration-300 ${
        fulfillOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'
      }`}
    >
      <div
        className="absolute inset-0 bg-black/20 backdrop-blur-sm"
        onClick={() => setFulfillOpen(false)}
      />
      <div
        className={`relative w-full max-w-[400px] bg-white/95 backdrop-blur-2xl border-l border-white/50 p-6 shadow-2xl h-full overflow-y-auto transition-transform duration-300 ease-in-out flex flex-col ${
          fulfillOpen ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        <div className="flex justify-between items-center mb-6 shrink-0 border-b border-slate-200 pb-4">
          <div className="flex items-center gap-3">
            <h2 className="font-black uppercase tracking-wider text-sm text-slate-800 flex items-center gap-2">
              <PackageCheck size={18} className="text-brand-gold" /> Generate Shipping Label
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setFulfillOpen(false)}
            className="text-slate-500 hover:text-slate-900 bg-slate-100 p-1.5 rounded-full transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        <div className="space-y-4 flex-1">
          {/* Selected Method & Quoted Cost Summary */}
          <div className="bg-slate-900 text-white p-4 rounded-2xl shadow-md space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[9px] uppercase font-black tracking-widest text-slate-400 flex items-center gap-1.5">
                  <Truck size={11} className="text-brand-gold" /> Selected Shipping Method
                </p>
                <p className="text-sm font-black text-white mt-1 truncate" title={methodTitle}>
                  {methodTitle}
                </p>
                {accountSubtitle && (
                  <p className="text-[11px] font-semibold text-slate-300 truncate mt-0.5">
                    {accountSubtitle}
                  </p>
                )}
              </div>
              {Number(shipping.shippingCost) > 0 && (
                <div className="text-right shrink-0 bg-white/10 px-2.5 py-1.5 rounded-xl border border-white/10">
                  <p className="text-[8px] font-black uppercase tracking-widest text-slate-300">
                    {isLabelPurchased ? 'Paid' : 'Quoted'}
                  </p>
                  <p className="text-sm font-black text-brand-gold tabular-nums">
                    ${Number(shipping.shippingCost).toFixed(2)}
                  </p>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 pt-2.5 border-t border-white/10 text-[11px]">
              <div className="flex items-center gap-1.5 text-slate-300">
                <Scale size={12} className="text-brand-gold shrink-0" />
                <span className="font-bold">
                  {lbs} lb {oz} oz ({packages.length || 1}{' '}
                  {packages.length === 1 ? 'box' : 'boxes'})
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-slate-300 justify-end">
                <Ruler size={12} className="text-brand-gold shrink-0" />
                <span className="font-mono font-bold">{dimsText}</span>
              </div>
              <div className="col-span-2 flex items-center justify-between text-[10px] text-slate-400 pt-1">
                <span>Package: {formatPkgLabel(primaryPkg.packageCode)}</span>
                <span>Confirmation: {confirmationLabel}</span>
              </div>
            </div>
          </div>

          {/* Origin Warehouse & Residential */}
          <div className="bg-slate-50/80 p-4 rounded-xl border border-slate-200/60 shadow-sm">
            <label className="text-[10px] uppercase font-bold text-slate-500 mb-2 flex items-center gap-1.5">
              <MapPin size={12} /> Origin Warehouse
            </label>
            {isLoadingWarehouses ? (
              <div className="flex items-center gap-2 text-xs font-bold text-slate-400 p-2 border border-slate-100 rounded-lg bg-white/50">
                <Loader2 size={14} className="animate-spin text-brand-gold" /> Loading locations...
              </div>
            ) : (
              <select
                value={fulfillmentData.shipFromId}
                onChange={(e) =>
                  setFulfillmentData((p) => ({ ...p, shipFromId: e.target.value }))
                }
                disabled={isLabelPurchased}
                className="w-full bg-white p-2.5 rounded-lg text-xs font-bold outline-none border border-slate-200 focus:border-brand-gold shadow-sm transition-all disabled:opacity-60"
              >
                <option value="" disabled>
                  Select a shipping origin...
                </option>
                {warehouses?.map((wh) => (
                  <option key={wh.warehouse_id} value={wh.warehouse_id}>
                    {wh.name}
                  </option>
                ))}
              </select>
            )}

            <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer select-none mt-3">
              <input
                type="checkbox"
                checked={Boolean(fulfillmentData.isResidential)}
                disabled={isLabelPurchased}
                onChange={(e) =>
                  setFulfillmentData((p) => ({
                    ...p,
                    isResidential: e.target.checked,
                  }))
                }
                className="accent-brand-gold w-3.5 h-3.5 rounded-sm"
              />{' '}
              Residential Destination
            </label>

            {!isLabelPurchased && (
              <p className="mt-3 text-[10px] font-medium text-slate-500 flex items-start gap-1.5 bg-white/80 p-2 rounded-lg border border-slate-200/70">
                <Info size={12} className="text-brand-gold shrink-0 mt-0.5" />
                <span>
                  Changing Origin Warehouse or Residential Destination here can alter the carrier's final billed rate.
                </span>
              </p>
            )}
          </div>
        </div>

        <div className="mt-4 pt-4 border-t border-slate-200 shrink-0 bg-white/95">
          <div className="space-y-3">
            {!isLabelPurchased ? (
              <>
                <button
                  type="button"
                  onClick={handleGenerateLabel}
                  disabled={isGeneratingLabel || !fulfillmentData.shipFromId}
                  className="w-full flex justify-center items-center gap-2 text-white py-3.5 rounded-xl text-xs font-black shadow-md transition-all bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isGeneratingLabel ? (
                    <Loader2 size={16} className="animate-spin" />
                  ) : (
                    <CheckCircle2 size={16} />
                  )}
                  Purchase Label
                </button>
                {isShipmentCreated && (
                  <button
                    type="button"
                    onClick={handleCancelShipment}
                    disabled={isCancellingShipment}
                    className="w-full flex justify-center items-center gap-2 text-red-600 bg-red-50 py-3.5 rounded-xl text-xs font-black shadow-sm border border-red-200 transition-all hover:bg-red-100 disabled:opacity-50"
                  >
                    {isCancellingShipment ? (
                      <Loader2 size={16} className="animate-spin" />
                    ) : (
                      <X size={16} />
                    )}
                    Cancel Shipment
                  </button>
                )}
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handlePrintPurchasedLabel}
                  disabled={isDownloadingLabel}
                  className="w-full flex justify-center items-center gap-2 text-white py-3.5 rounded-xl text-xs font-black shadow-md transition-all bg-slate-800 hover:bg-slate-700 disabled:opacity-50"
                >
                  {isDownloadingLabel ? (
                    <Loader2 size={16} className="animate-spin" />
                  ) : (
                    <Printer size={16} />
                  )}
                  Download Purchased Label
                </button>
                <button
                  type="button"
                  onClick={handleVoidLabel}
                  disabled={isVoidingLabel}
                  className="w-full flex justify-center items-center gap-2 text-white bg-red-600 py-3.5 rounded-xl text-xs font-black shadow-md transition-all hover:bg-red-500 disabled:opacity-50"
                >
                  {isVoidingLabel ? (
                    <Loader2 size={16} className="animate-spin" />
                  ) : (
                    <Trash2 size={16} />
                  )}
                  Void Label
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}