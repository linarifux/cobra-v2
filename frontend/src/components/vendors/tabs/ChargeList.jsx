import React from 'react';

export default function ChargeList({ charges, setCharges, title }) {
  const handleValueChange = (id, newValue) => {
    setCharges(charges.map((c) => (c.id === id ? { ...c, value: newValue } : c)));
  };

  return (
    <div className="space-y-4">
      <h3 className="text-xs font-black uppercase text-slate-400">{title}</h3>

      {/* Fixed Field Direct Input List */}
      <div className="space-y-2">
        {charges.map((charge) => {
          const isWeight = charge.id === 'baseWeightAllowance';
          const isPercentage = charge.id === 'shippingSurcharge';
          const showCurrency = !isWeight && !isPercentage;
          const previewFinal = (
            100 +
            (100 * (Number(charge.value) || 0)) / 100
          ).toFixed(2);

          return (
            <div
              key={charge.id}
              className="group flex justify-between items-center p-4 bg-white/50 rounded-xl border border-white/50 shadow-sm transition-all hover:bg-white/80"
            >
              <div>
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

              <div className="flex items-center gap-2 pl-4">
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
                    onChange={(e) => handleValueChange(charge.id, e.target.value)}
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
          );
        })}
      </div>
    </div>
  );
}
