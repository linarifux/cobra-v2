import React from 'react';
import {
  ArrowLeft,
  Trash2,
  Ban,
  Printer,
  Save,
  CloudUpload,
  CheckCircle2,
  Loader2,
  RefreshCw,
  GitFork,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';

export default function OrderHeaderActions({
  orderStatus,
  isSaving,
  isSyncingShipStation = false,
  canSyncShipStationOnSave = false,
  isDeleting,
  isCancellingOrder,
  isGeneratingDocs,
  isShipmentCreated,
  isLabelPurchased,
  isShipStationCancelled = false,
  isCheckingShipStation = false,
  isSyncingNetSuite = false,
  canSplitOrder = false,
  onOpenSplitModal,
  handleDeleteOrder,
  handleCancelOrder,
  handlePrintDocsAndPick,
  handleSaveOrder,
  setCreateShipmentModalOpen,
  setFulfillOpen,
}) {
  const navigate = useNavigate();

  // Allow creating/recreating a shipment when status is Picked and either no shipment exists
  // or the existing shipment was cancelled in ShipStation.
  const canCreateOrRecreateShipment =
    orderStatus === 'Picked' && (!isShipmentCreated || isShipStationCancelled);

  const canOpenLabelDrawer =
    isShipmentCreated && !isShipStationCancelled && !isSyncingNetSuite;

  const isBusy = isSaving || isSyncingShipStation;

  return (
    <div className="flex items-center justify-between bg-white/30 p-3 rounded-2xl border border-white/50 backdrop-blur-xl transition-all duration-300 gap-4 shadow-sm">
      <button
        type="button"
        onClick={() => navigate(-1)}
        className="flex items-center gap-2 text-slate-500 hover:text-slate-900 transition-colors duration-200 shrink-0 cursor-pointer"
      >
        <ArrowLeft size={16} />{' '}
        <span className="text-[10px] font-black uppercase tracking-widest hidden sm:inline">
          Back to Orders
        </span>
      </button>

      <div className="flex gap-2 shrink-0 flex-wrap justify-end">
        <button
          type="button"
          onClick={handleDeleteOrder}
          disabled={isBusy || isDeleting || isCancellingOrder}
          className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-50 text-slate-500 border border-slate-200 rounded-xl text-[11px] font-black shadow-sm hover:bg-slate-100 hover:text-slate-700 transition-all duration-200 disabled:opacity-70 cursor-pointer"
        >
          {isDeleting ? (
            <Loader2 size={13} className="animate-spin" />
          ) : (
            <Trash2 size={13} />
          )}{' '}
          Delete
        </button>

        {orderStatus !== 'Cancelled' && (
          <button
            type="button"
            onClick={handleCancelOrder}
            disabled={isBusy || isDeleting || isCancellingOrder}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-red-50 text-red-600 border border-red-200 rounded-xl text-[11px] font-black shadow-sm hover:bg-red-100 transition-all duration-200 disabled:opacity-70 cursor-pointer"
          >
            {isCancellingOrder ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Ban size={13} />
            )}{' '}
            Cancel Order
          </button>
        )}

        {canSplitOrder && (
          <button
            type="button"
            onClick={() => onOpenSplitModal?.()}
            disabled={isBusy || isDeleting || isCancellingOrder || isCheckingShipStation}
            title="Split items from this shipment into one or more separate orders"
            className="flex items-center gap-1.5 px-3.5 py-1.5 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-xl text-[11px] font-black shadow-sm hover:bg-indigo-100 transition-all duration-200 disabled:opacity-60 cursor-pointer"
          >
            <GitFork size={13} /> Split Shipment
          </button>
        )}

        <div className="w-px h-6 bg-slate-300/60 mx-1"></div>

        <button
          type="button"
          onClick={handlePrintDocsAndPick}
          disabled={isGeneratingDocs || isBusy}
          className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-[11px] font-black shadow-lg transition-all duration-200 bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-70 cursor-pointer"
        >
          {isGeneratingDocs ? (
            <Loader2 size={13} className="animate-spin" />
          ) : (
            <Printer size={13} />
          )}{' '}
          Print & Pick
        </button>

        <button
          type="button"
          onClick={handleSaveOrder}
          disabled={isBusy || isDeleting}
          title={
            canSyncShipStationOnSave
              ? 'Save changes in COBRA and update the linked ShipStation shipment'
              : 'Save order changes in COBRA'
          }
          className="flex items-center gap-1.5 px-4 py-1.5 bg-slate-900 text-white rounded-xl text-[11px] font-black shadow-lg hover:bg-slate-800 transition-all duration-200 disabled:opacity-70 cursor-pointer"
        >
          {isBusy ? (
            <Loader2 size={13} className="animate-spin" />
          ) : (
            <Save size={13} />
          )}{' '}
          {isSyncingShipStation ? 'Syncing ShipStation...' : 'Save Changes'}
        </button>

        {orderStatus === 'Picked' && (
          <button
            type="button"
            onClick={() => setCreateShipmentModalOpen(true)}
            disabled={!canCreateOrRecreateShipment || isBusy || isCheckingShipStation}
            title={
              isShipStationCancelled
                ? 'Previous ShipStation shipment was cancelled. Click to update/recreate as pending.'
                : isShipmentCreated
                  ? 'Shipment already created in ShipStation.'
                  : 'Create shipment in ShipStation.'
            }
            className={`flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-[11px] font-black shadow-lg transition-all duration-200 ${
              !canCreateOrRecreateShipment || isBusy || isCheckingShipStation
                ? 'bg-slate-200 text-slate-400 cursor-not-allowed'
                : isShipStationCancelled
                  ? 'bg-amber-600 text-white shadow-amber-600/20 hover:scale-105 cursor-pointer'
                  : 'bg-blue-600 text-white shadow-blue-600/20 hover:scale-105 cursor-pointer'
            }`}
          >
            {isCheckingShipStation ? (
              <Loader2 size={14} className="animate-spin" />
            ) : isShipStationCancelled ? (
              <RefreshCw size={14} />
            ) : (
              <CloudUpload size={14} />
            )}
            {isShipStationCancelled ? 'Recreate Shipment' : 'Create Shipment'}
          </button>
        )}

        <button
          type="button"
          onClick={() => setFulfillOpen(true)}
          disabled={!canOpenLabelDrawer || isBusy}
          title={
            isShipStationCancelled
              ? 'Shipment is cancelled in ShipStation. Recreate the shipment first.'
              : ''
          }
          className={`flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-[11px] font-black shadow-lg transition-all duration-200 ${
            !canOpenLabelDrawer || isBusy
              ? 'bg-slate-200 text-slate-400 cursor-not-allowed'
              : 'bg-brand-gold text-white shadow-brand-gold/20 hover:scale-105 cursor-pointer'
          }`}
        >
          {isSyncingNetSuite ? (
            <>
              <Loader2 size={14} className="animate-spin" /> Syncing NetSuite...
            </>
          ) : (
            <>
              <CheckCircle2 size={14} />{' '}
              {isLabelPurchased ? 'View Label' : 'Generate Label'}
            </>
          )}
        </button>
      </div>
    </div>
  );
}