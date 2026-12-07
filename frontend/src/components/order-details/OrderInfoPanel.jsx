import React, { useState } from 'react';
import {
  Briefcase,
  AlertTriangle,
  Globe,
  User,
  Clock,
  ShoppingBag,
  Copy,
  Check,
} from 'lucide-react';
import { toast } from 'sonner';

export default function OrderInfoPanel({
  currentOrder,
  isRushOrder,
  isInternational,
  orderCreatorName,
  creationDate,
}) {
  const [copiedWoo, setCopiedWoo] = useState(false);

  const isWooCommerce = currentOrder?.orderSource === 'WOOCOMMERCE';
  const wooOrderNumber =
    currentOrder?.legacyNumber ||
    currentOrder?.shipstationDetails?.orderKey ||
    currentOrder?.shipstationDetails?.externalShipmentId ||
    '';

  const handleCopyWooNumber = async () => {
    if (!wooOrderNumber) return;
    try {
      await navigator.clipboard.writeText(String(wooOrderNumber));
      setCopiedWoo(true);
      toast.success(`Copied ShipStation / Woo Order # ${wooOrderNumber}`);
      setTimeout(() => setCopiedWoo(false), 1800);
    } catch {
      toast.error('Failed to copy order number.');
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 bg-white/40 border border-white/60 p-5 rounded-3xl shadow-[0_4px_20px_-4px_rgba(0,0,0,0.05)] backdrop-blur-xl">
      <div>
        <span className="text-xs font-bold text-slate-400 uppercase tracking-widest block mb-0.5">
          Order Reference
        </span>
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-xl font-black text-slate-900 tracking-tight">
            {currentOrder.orderNumber}
          </span>

          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-slate-100 border border-slate-200 text-slate-600 rounded-lg text-[10px] font-black tracking-widest shadow-sm transition-all duration-300">
            {currentOrder.orderType || 'WEBORD'}
          </span>

          {isWooCommerce && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-sky-50 border border-sky-200 text-sky-700 rounded-lg text-[10px] font-black uppercase tracking-widest shadow-sm">
              <ShoppingBag size={11} /> WOOCOMMERCE
            </span>
          )}

          {isWooCommerce && wooOrderNumber && (
            <button
              type="button"
              onClick={handleCopyWooNumber}
              title="Click to copy ShipStation / WooCommerce Order #"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 rounded-lg text-[10px] font-mono font-black tracking-wider shadow-sm transition-all cursor-pointer"
            >
              <span className="font-sans uppercase text-indigo-500">
                Woo / ShipStation #:
              </span>
              <span>{wooOrderNumber}</span>
              {copiedWoo ? (
                <Check size={11} className="text-emerald-600" />
              ) : (
                <Copy size={11} className="text-indigo-400" />
              )}
            </button>
          )}

          {currentOrder.chargeCode && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-amber-100 border border-amber-200 text-amber-800 rounded-lg text-[10px] font-black tracking-widest shadow-sm transition-all duration-300">
              <Briefcase size={12} /> {currentOrder.chargeCode}
            </span>
          )}
          {isRushOrder && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-red-100 border border-red-200 text-red-800 rounded-lg text-[10px] font-black tracking-widest shadow-sm transition-all duration-300">
              <AlertTriangle size={12} /> RUSH
            </span>
          )}
          {isInternational && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-blue-100 border border-blue-200 text-blue-800 rounded-lg text-[10px] font-black tracking-widest shadow-sm transition-all duration-300">
              <Globe size={12} /> INTL
            </span>
          )}
        </div>
        {orderCreatorName && (
          <p className="text-[10px] font-bold text-slate-500 mt-1 flex items-center gap-1.5">
            <User size={12} className="text-brand-gold" /> Order Placed by{' '}
            {orderCreatorName}
          </p>
        )}
      </div>
      <span className="px-3 py-1.5 text-[10px] uppercase font-black tracking-widest bg-slate-900 text-white rounded-lg shadow-md flex items-center gap-1.5">
        <Clock size={12} /> {creationDate}
      </span>
    </div>
  );
}