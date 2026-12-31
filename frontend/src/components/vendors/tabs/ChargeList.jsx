import React from 'react';
import { Eye, EyeOff } from 'lucide-react';

export default function ChargeList({
  charges,
  setCharges,
  title,
  showVisibilityControls = false,
  allowedFields = [],
  onToggleField,
  onSelectAllFields,
  onClearAllFields,
}) {
  const handleValueChange = (id, newValue) => {
    setCharges(
      charges.map((c) => (c.id === id ? { ...c, value: newValue } : c)),
    );
  };

  const allowedSet = new Set(allowedFields);
  const visibleCount = charges.filter((c) => allowedSet.has(c.id)).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-xs font-black uppercase text-slate-400">{title}</h3>

        {showVisibilityControls && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-black uppercase tracking-widest px-2.5 py-1 rounded-lg bg-slate-100 text-slate-600">
              Order Portal: {visibleCount} / {charges.length} Visible
            </span>
            <button
              type="button"
              onClick={onSelectAllFields}
              className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[10px] font-black uppercase tracking-wider transition-colors cursor-pointer"
            >
              Show All
            </button>
            <button
              type="button"
              onClick={onClearAllFields}
              className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 border border-slate-200 text-[10px] font-black uppercase tracking-wider transition-colors cursor-pointer"
            >
              Hide All
            </button>
          </div>
        )}
      </div>

      {/* Fixed Field Direct Input List */}
      <div className="space-y-2">
        {charges.map((charge) => {
          const isWeight = charge.id === 'baseWeightAllowance';
          const isPercentage = charge.id === 'shippingSurcharge';
          const showCurrency = !isWeight && !isPercentage;
          const isVisibleInPortal = allowedSet.has(charge.id);
          const previewFinal = (
            100 +
            (100 * (Number(charge.value) || 0)) / 100
          ).toFixed(2);

          return (
            <div
              key={charge.id}
              className="group flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 p-4 bg-white/50 rounded-xl border border-white/50 shadow-sm transition-all hover:bg-white/80"
            >
              <div className="min-w-0">
                <p className="font-bold text-sm text-slate-800">{charge.name}</p>
                {isPercentage && (
                  <p className="text-[11px] font-medium text-slate-500 mt-0.5">
                    Added to original ShipStation shipping cost.{' '}
                    <span className="font-bold text-slate-700">
                      $100.00 → ${previewFinal}
                    </span>
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-3 sm:pl-4 shrink-0">
                {showVisibilityControls && (
                  <button
                    type="button"
                    onClick={() => onToggleField?.(charge.id)}
                    title={
                      isVisibleInPortal
                        ? 'Visible on Order Portal (click to hide)'
                        : 'Hidden on Order Portal (click to show)'
                    }
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider border transition-all cursor-pointer ${
                      isVisibleInPortal
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                        : 'bg-slate-100/80 text-slate-400 border-slate-200 hover:text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {isVisibleInPortal ? (
                      <>
                        <Eye size={13} />
                        <span>Portal Visible</span>
                      </>
                    ) : (
                      <>
                        <EyeOff size={13} />
                        <span>Hidden</span>
                      </>
                    )}
                  </button>
                )}

                <div className="flex items-center gap-2">
                  <div className="relative">
                    {showCurrency && (
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold">
                        $
                      </span>
                    )}
                    <input
                      type="number"
                      step="any"
                      min={isPercentage ? '0' : undefined}
                      className={`w-28 bg-white p-2 ${
                        showCurrency
                          ? 'pl-7 pr-3'
                          : isPercentage
                            ? 'pl-3 pr-7 text-right'
                            : 'px-3'
                      } rounded-lg text-sm font-bold text-slate-900 border border-slate-200 outline-none focus:ring-2 focus:ring-brand-gold/20 transition-all`}
                      value={charge.value}
                      onChange={(e) =>
                        handleValueChange(charge.id, e.target.value)
                      }
                      placeholder={isPercentage ? '0' : '0.00'}
                    />
                    {isPercentage && (
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold">
                        %
                      </span>
                    )}
                  </div>
                  {isWeight && (
                    <span className="text-xs font-bold text-slate-500 ml-1">
                      lbs
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
