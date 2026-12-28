import React, { useState } from 'react';
import { Calculator, Layers } from 'lucide-react';
import { formatCurrency } from './analyticsUtils';

export default function ProcessingFeeBreakdownCard({
  feeBreakdown = [],
  totalProcessingRevenue = 0,
}) {
  const [hideZeroRows, setHideZeroRows] = useState(false);

  const visibleRows = hideZeroRows
    ? feeBreakdown.filter(
        (f) => f.key === 'pieceSurcharge' || f.amount > 0 || f.volume > 0,
      )
    : feeBreakdown;

  return (
    <div className="bg-white/75 backdrop-blur-xl border border-white/80 rounded-3xl p-6 shadow-xs space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200/70">
        <div>
          <h2 className="text-base font-black text-slate-900 tracking-tight flex items-center gap-2">
            <Calculator size={18} className="text-brand-gold" />
            Order Matrices &amp; Processing Fees
          </h2>
          <p className="text-xs font-semibold text-slate-500 mt-0.5">
            Compact summary of Pieces, Packages, Cartons, Weight, Pallets, and billed surcharges.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setHideZeroRows((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-widest border transition-all cursor-pointer ${
              hideZeroRows
                ? 'bg-slate-900 text-brand-gold border-slate-900'
                : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <Layers size={11} />
            {hideZeroRows ? 'Showing Active Only' : 'Hide Zero Rows'}
          </button>

          <div className="bg-slate-900 text-white px-4 py-1.5 rounded-xl flex items-center gap-2.5">
            <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              Total Fees
            </span>
            <span className="text-sm font-mono font-black text-brand-gold tabular-nums">
              {formatCurrency(totalProcessingRevenue)}
            </span>
          </div>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs whitespace-nowrap">
          <thead>
            <tr className="border-b-2 border-slate-200 text-[10px] font-black uppercase tracking-widest text-slate-400">
              <th className="py-2.5 px-3">Matrix / Surcharge</th>
              <th className="py-2.5 px-3 text-right">Total Volume</th>
              <th className="py-2.5 px-3 text-right">Avg / Order</th>
              <th className="py-2.5 px-3 text-right">Orders Billed</th>
              <th className="py-2.5 px-3 text-right">Billed Amount</th>
              <th className="py-2.5 px-3 text-right w-28">Fee Share</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-bold text-slate-700">
            {visibleRows.map((row) => {
              const isPieceRow = row.key === 'pieceSurcharge';
              const isZero = !row.amount && !row.volume;

              return (
                <tr
                  key={row.key}
                  className={
                    isPieceRow
                      ? 'bg-amber-50/70 hover:bg-amber-50'
                      : isZero
                        ? 'opacity-45 hover:opacity-75'
                        : 'hover:bg-slate-50/80'
                  }
                >
                  <td className="py-3 px-3">
                    <div className="flex items-center gap-2">
                      <span
                        className={`font-black ${
                          isPieceRow ? 'text-slate-900' : 'text-slate-800'
                        }`}
                      >
                        {row.label}
                      </span>
                      <span className="text-[10px] font-medium text-slate-400 hidden sm:inline">
                        ({row.feeLabel})
                      </span>
                    </div>
                  </td>

                  <td className="py-3 px-3 text-right font-mono font-black text-slate-900 tabular-nums">
                    {Number(row.volume || 0).toLocaleString(undefined, {
                      maximumFractionDigits: 1,
                    })}{' '}
                    <span className="font-sans text-[10px] font-bold text-slate-400">
                      {row.unit}
                    </span>
                  </td>

                  <td className="py-3 px-3 text-right font-mono text-slate-600 tabular-nums">
                    {Number(row.avgPerOrder || 0).toFixed(1)}
                  </td>

                  <td className="py-3 px-3 text-right tabular-nums text-slate-600">
                    {row.orderCount.toLocaleString()}
                  </td>

                  <td className="py-3 px-3 text-right font-mono font-black text-slate-900 tabular-nums">
                    {formatCurrency(row.amount)}
                  </td>

                  <td className="py-3 px-3 text-right">
                    <div className="flex items-center justify-end gap-2">
                      <div className="w-14 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            isPieceRow
                              ? 'bg-slate-900'
                              : row.key === 'suppliedPalletFeeRate'
                                ? 'bg-indigo-500'
                                : 'bg-brand-gold'
                          }`}
                          style={{
                            width: `${
                              row.amount > 0 ? Math.max(4, row.sharePct) : 0
                            }%`,
                          }}
                        />
                      </div>
                      <span className="text-[10px] font-mono text-slate-500 w-9 tabular-nums">
                        {row.sharePct.toFixed(0)}%
                      </span>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}