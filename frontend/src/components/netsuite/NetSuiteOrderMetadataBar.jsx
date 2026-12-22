import React, { useState } from "react";
import {
  Hash,
  Globe,
  Briefcase,
  Building2,
  Copy,
  Check,
  Database,
} from "lucide-react";
import { toast } from "sonner";

export default function NetSuiteOrderMetadataBar({
  netSuiteId,
  legacyNumber,
  orderSource,
  customerName,
  divisionName,
  recordType,
  fulfillmentsCount,
}) {
  const [copiedId, setCopiedId] = useState(false);

  const recordTypeLabel =
    recordType === "transferOrder" || recordType === "transferorder"
      ? "Transfer Order"
      : recordType === "salesOrder" || recordType === "salesorder"
        ? "Sales Order"
        : null;

  const handleCopyNetSuiteId = async () => {
    const val = String(netSuiteId || legacyNumber || "").trim();
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      setCopiedId(true);
      toast.success(`Copied NetSuite ID: ${val}`);
      setTimeout(() => setCopiedId(false), 1600);
    } catch {
      toast.error("Failed to copy NetSuite ID.");
    }
  };

  return (
    <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
      <div className="bg-white/40 backdrop-blur-2xl border border-white/60 px-4 py-3 rounded-2xl shadow-[0_4px_20px_-4px_rgba(0,0,0,0.05)]">
        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
          <Hash size={11} className="text-indigo-500" /> NetSuite Order #
        </p>
        <p className="text-xs font-mono font-black text-indigo-600 mt-1 truncate">
          {legacyNumber || "N/A"}
        </p>
      </div>

      <div className="bg-white/40 backdrop-blur-2xl border border-white/60 px-4 py-3 rounded-2xl shadow-[0_4px_20px_-4px_rgba(0,0,0,0.05)]">
        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
          <Database size={11} className="text-purple-500" /> NetSuite ID
        </p>
        {netSuiteId ? (
          <button
            type="button"
            onClick={handleCopyNetSuiteId}
            title="Click to copy NetSuite Internal ID"
            className="mt-1 inline-flex items-center gap-1.5 text-xs font-mono font-black text-slate-800 hover:text-indigo-600 transition-colors cursor-pointer max-w-full"
          >
            <span className="truncate">{netSuiteId}</span>
            {copiedId ? (
              <Check size={11} className="text-emerald-600 shrink-0" />
            ) : (
              <Copy size={11} className="text-slate-400 shrink-0" />
            )}
          </button>
        ) : (
          <p className="text-xs font-mono font-bold text-slate-400 mt-1">N/A</p>
        )}
      </div>

      <div className="bg-white/40 backdrop-blur-2xl border border-white/60 px-4 py-3 rounded-2xl shadow-[0_4px_20px_-4px_rgba(0,0,0,0.05)]">
        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
          <Globe size={11} className="text-purple-500" /> Order Source
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <span className="inline-block text-[10px] font-black uppercase tracking-widest bg-purple-50 text-purple-600 border border-purple-200 px-2 py-0.5 rounded-md">
            {orderSource || "NETSUITE"}
          </span>
          {recordTypeLabel && (
            <span className="inline-block text-[9px] font-black uppercase tracking-wider bg-indigo-50 text-indigo-700 border border-indigo-200 px-1.5 py-0.5 rounded-md">
              {recordTypeLabel}
            </span>
          )}
          {typeof fulfillmentsCount === "number" && fulfillmentsCount > 0 && (
            <span className="inline-block text-[9px] font-black uppercase tracking-wider bg-emerald-50 text-emerald-700 border border-emerald-200 px-1.5 py-0.5 rounded-md">
              {fulfillmentsCount} Fulfilled
            </span>
          )}
        </div>
      </div>

      <div className="bg-white/40 backdrop-blur-2xl border border-white/60 px-4 py-3 rounded-2xl shadow-[0_4px_20px_-4px_rgba(0,0,0,0.05)]">
        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
          <Briefcase size={11} className="text-brand-gold" /> Customer
        </p>
        <p className="text-xs font-black text-slate-800 mt-1 truncate">
          {customerName || "N/A"}
        </p>
      </div>

      <div className="bg-white/40 backdrop-blur-2xl border border-white/60 px-4 py-3 rounded-2xl shadow-[0_4px_20px_-4px_rgba(0,0,0,0.05)]">
        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
          <Building2 size={11} className="text-brand-gold" /> Division
        </p>
        <p className="text-xs font-black text-slate-800 mt-1 truncate">
          {divisionName || "N/A"}
        </p>
      </div>
    </div>
  );
}