import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  X,
  Search,
  Loader2,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Info,
  ArrowRight,
  Package,
  PackageOpen,
  AlertCircle,
  SlidersHorizontal,
  Truck,
  ShieldCheck,
  MapPin,
  RefreshCw,
  Building2,
} from 'lucide-react';
import { toast } from 'sonner';
import api from '../../utils/api';

const FALLBACK_PACKAGE_OPTIONS = [
  { value: 'package', label: 'Package', group: 'Standard', isGeneric: true, carrierIds: [] },
  { value: 'all', label: 'All Package Types', group: 'Standard', isGeneric: true, carrierIds: [] },
  { value: 'letter', label: 'Letter', group: 'Standard', isGeneric: true, carrierIds: [] },
  { value: 'thick_envelope', label: 'Thick Envelope', group: 'Standard', isGeneric: true, carrierIds: [] },
  { value: 'flat_rate_envelope', label: 'Flat Rate Envelope', group: 'USPS', isGeneric: false, carrierIds: [] },
  { value: 'flat_rate_padded_envelope', label: 'Flat Rate Padded Envelope', group: 'USPS', isGeneric: false, carrierIds: [] },
  { value: 'small_flat_rate_box', label: 'Small Flat Rate Box', group: 'USPS', isGeneric: false, carrierIds: [] },
  { value: 'medium_flat_rate_box', label: 'Medium Flat Rate Box', group: 'USPS', isGeneric: false, carrierIds: [] },
  { value: 'large_flat_rate_box', label: 'Large Flat Rate Box', group: 'USPS', isGeneric: false, carrierIds: [] },
];

const CONFIRMATION_OPTIONS = [
  { value: 'none', label: 'No Confirmation' },
  { value: 'delivery', label: 'Delivery' },
  { value: 'signature', label: 'Signature' },
  { value: 'adult_signature', label: 'Adult Signature' },
  { value: 'direct_signature', label: 'Direct Signature' },
];

const COUNTRY_OPTIONS = [
  { code: 'US', label: 'United States' },
  { code: 'CA', label: 'Canada' },
  { code: 'MX', label: 'Mexico' },
  { code: 'GB', label: 'United Kingdom' },
  { code: 'AU', label: 'Australia' },
];

const FREIGHT_PROVIDER_NAMES = {
  WWEX: 'Worldwide Express (WWE LTL)',
  SPEEDSHIP: 'Worldwide Express (WWE LTL)',
  WORLDWIDE_EXPRESS: 'Worldwide Express (WWE LTL)',
  WWE: 'Worldwide Express (WWE LTL)',
  UNISHIPPERS: 'Unishippers LTL',
  ESTES: 'Estes Express Lines',
  FEDEX_FREIGHT: 'FedEx Freight',
  SAIA: 'Saia LTL Freight',
  XPO: 'XPO Logistics',
  OLD_DOMINION: 'Old Dominion Freight Line',
  ODFL: 'Old Dominion Freight Line',
  ABF: 'ABF Freight (ArcBest)',
  ARCBEST: 'ArcBest / ABF Freight',
  R_AND_L: 'R+L Carriers',
  RL_CARRIERS: 'R+L Carriers',
  TFORCE: 'TForce Freight',
  UPS_FREIGHT: 'TForce Freight',
  DAYTON: 'Dayton Freight',
  CENTRAL_TRANSPORT: 'Central Transport',
  PRIORITY1: 'Priority1 LTL',
  GLOBALTRANZ: 'GlobalTranz LTL',
};

// Only classify explicit LTL/freight codes as freight (keeps "UPS by Worldwide Express" as parcel)
const isFreightCodeOrName = (code = '', name = '') => {
  const c = String(code || '').trim().toLowerCase();
  const n = String(name || '').trim().toLowerCase();
  if (
    c === 'ups' ||
    c === 'ups_walleted' ||
    c === 'fedex' ||
    c === 'fedex_walleted' ||
    c === 'stamps_com' ||
    c === 'usps'
  ) {
    return false;
  }
  return (
    c === 'wwex' ||
    c === 'speedship' ||
    c === 'worldwide_express' ||
    c === 'unishippers' ||
    c.includes('freight') ||
    c.includes('ltl') ||
    n.includes('wwe ltl') ||
    n.includes('ltl') ||
    n.includes('freight')
  );
};

const formatFreightProviderLabel = (code) => {
  if (!code) return 'LTL Freight';
  const upper = String(code).trim().toUpperCase();
  if (FREIGHT_PROVIDER_NAMES[upper]) return FREIGHT_PROVIDER_NAMES[upper];
  return upper
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
};

const normalizeSsId = (val) =>
  String(val || '')
    .trim()
    .replace(/^se-/i, '')
    .toLowerCase();

const normalizeCountryCode = (val) => {
  if (!val) return 'US';
  const c = String(val).trim().toLowerCase();
  if (['us', 'usa', 'united states', 'united states of america'].includes(c)) return 'US';
  if (['ca', 'can', 'canada'].includes(c)) return 'CA';
  if (['mx', 'mex', 'mexico'].includes(c)) return 'MX';
  if (['gb', 'uk', 'united kingdom'].includes(c)) return 'GB';
  if (['au', 'aus', 'australia'].includes(c)) return 'AU';
  return String(val).trim().slice(0, 2).toUpperCase();
};

const formatPackageLabel = (pkgType) => {
  if (!pkgType) return 'Package';
  return String(pkgType)
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
};

const formatDeliveryEstimate = (rate) => {
  if (rate.estimatedDeliveryDate) {
    const dt = new Date(rate.estimatedDeliveryDate);
    if (!Number.isNaN(dt.getTime())) {
      const now = new Date();
      const tomorrow = new Date(now);
      tomorrow.setDate(now.getDate() + 1);

      const isTomorrow =
        dt.getFullYear() === tomorrow.getFullYear() &&
        dt.getMonth() === tomorrow.getMonth() &&
        dt.getDate() === tomorrow.getDate();

      const datePart = isTomorrow
        ? 'Tomorrow'
        : `${dt.toLocaleDateString('en-US', { weekday: 'short' })} ${
            dt.getMonth() + 1
          }/${dt.getDate()}`;

      const hasExplicitTime =
        String(rate.estimatedDeliveryDate).includes('T') &&
        !(dt.getUTCHours() === 0 && dt.getUTCMinutes() === 0);

      if (hasExplicitTime) {
        const timePart = dt.toLocaleTimeString('en-US', {
          hour: 'numeric',
          minute: '2-digit',
        });
        return `${datePart} by ${timePart}`;
      }
      return datePart;
    }
  }

  if (rate.transitDays !== null && rate.transitDays !== undefined && rate.transitDays > 0) {
    return `${rate.transitDays} ${Number(rate.transitDays) === 1 ? 'Day' : 'Days'}`;
  }

  if (rate.carrierDeliveryDays) {
    return String(rate.carrierDeliveryDays);
  }

  return rate.isFreight ? 'LTL Transit' : 'Standard Transit';
};

const getCarrierBrand = (carrierCode, carrierName, accountName = '', isFreight = false) => {
  const codeLower = String(carrierCode || '').trim().toLowerCase();
  const key = `${codeLower} ${carrierName || ''} ${accountName || ''}`.toLowerCase();

  // Check parcel UPS first so "UPS by Worldwide Express" renders with UPS branding
  if (
    !isFreight &&
    (codeLower === 'ups' ||
      codeLower === 'ups_walleted' ||
      (key.includes('ups') && !key.includes('ups_freight')))
  ) {
    return {
      short: 'ups',
      bg: 'bg-[#351c15]',
      text: 'text-[#ffb500]',
      border: 'border-[#5a3226]',
    };
  }
  if (
    key.includes('wwex') ||
    key.includes('speedship') ||
    key.includes('worldwide') ||
    key.includes('wwe')
  ) {
    return {
      short: 'WWE',
      bg: 'bg-[#0c4a6e]',
      text: 'text-[#38bdf8]',
      border: 'border-sky-800',
    };
  }
  if (key.includes('unishippers')) {
    return {
      short: 'UNI',
      bg: 'bg-[#1e3a8a]',
      text: 'text-[#fbbf24]',
      border: 'border-blue-900',
    };
  }
  if (key.includes('usps') || key.includes('stamps')) {
    return {
      short: 'USPS',
      bg: 'bg-[#1d4ed8]',
      text: 'text-white',
      border: 'border-blue-700',
    };
  }
  if (key.includes('fedex')) {
    return {
      short: 'FedEx',
      bg: 'bg-[#4d148c]',
      text: 'text-[#ff6600]',
      border: 'border-purple-900',
    };
  }
  if (key.includes('dhl')) {
    return {
      short: 'DHL',
      bg: 'bg-[#ffcc00]',
      text: 'text-[#d40511]',
      border: 'border-amber-400',
    };
  }
  if (isFreight) {
    return {
      short: 'LTL',
      bg: 'bg-sky-700',
      text: 'text-white',
      border: 'border-sky-800',
    };
  }
  const initials = String(carrierName || carrierCode || 'CR')
    .replace(/[^a-zA-Z]/g, '')
    .slice(0, 3)
    .toUpperCase();
  return {
    short: initials || 'CAR',
    bg: 'bg-slate-800',
    text: 'text-brand-gold',
    border: 'border-slate-700',
  };
};

const isExpressService = (rate) => {
  const text = `${rate.serviceName || ''} ${rate.serviceCode || ''}`.toLowerCase();
  return (
    text.includes('air') ||
    text.includes('overnight') ||
    text.includes('next day') ||
    text.includes('2nd day') ||
    text.includes('2day') ||
    text.includes('priority') ||
    text.includes('express') ||
    text.includes('3 day') ||
    (rate.transitDays !== null && rate.transitDays <= 2)
  );
};

function RateCard({
  rate,
  badges = [],
  isSelected,
  onSelect,
  onDoubleClick,
  configuredDimsText = '',
  configuredWeightText = '',
}) {
  const [expanded, setExpanded] = useState(false);
  const isFreight = Boolean(
    rate.isFreight ||
      rate.mode === 'freight' ||
      isFreightCodeOrName(rate.carrierCode, `${rate.carrierFriendlyName} ${rate.accountName}`),
  );
  const brand = getCarrierBrand(
    rate.carrierCode,
    rate.carrierFriendlyName,
    rate.accountName,
    isFreight,
  );
  const deliveryText = formatDeliveryEstimate(rate);

  const baseCost = Number(rate.shippingAmount || 0);
  const insuranceCost = Number(rate.insuranceAmount || 0);
  const confirmationCost = Number(rate.confirmationAmount || 0);
  const otherCost = Number(rate.otherAmount || 0);
  const totalCost = Number(rate.shipmentCost || 0);

  const hasSurcharges =
    insuranceCost > 0 || confirmationCost > 0 || otherCost > 0;

  const displayAccountName =
    rate.accountName || rate.carrierFriendlyName || 'ShipStation Account';
  const accountNickname = String(rate.accountNickname || rate.nickname || '').trim();
  const showDistinctCarrierName =
    rate.carrierFriendlyName &&
    rate.carrierFriendlyName.toLowerCase() !== displayAccountName.toLowerCase();

  return (
    <div
      onClick={() => onSelect(rate)}
      onDoubleClick={() => onDoubleClick(rate)}
      className={`group rounded-xl border transition-all cursor-pointer overflow-hidden ${
        isSelected
          ? 'border-emerald-600 ring-2 ring-emerald-500/20 bg-emerald-50/30 shadow-sm'
          : 'border-slate-200 bg-white hover:border-slate-300 hover:shadow-sm'
      }`}
    >
      {/* Top Highlight & Account Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-2.5 pb-1 border-b border-slate-100/80 bg-slate-50/50">
        <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
          {badges.map((badge) => (
            <span
              key={badge.label}
              title={badge.tooltip}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#1b224b] text-white text-[10px] font-bold tracking-wide"
            >
              {badge.label}
              <Info size={10} className="opacity-75" />
            </span>
          ))}
          <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-slate-700 truncate">
            <Building2 size={11} className="text-slate-400 shrink-0" />
            <span className="truncate">{displayAccountName}</span>
          </span>
          {rate.accountNumber && (
            <span className="text-[10px] font-mono font-bold px-1.5 py-0.2 rounded bg-white border border-slate-200 text-slate-600">
              Acct: {rate.accountNumber}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isFreight ? (
            <span className="text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded bg-sky-100 text-sky-800 border border-sky-200">
              LTL Freight
            </span>
          ) : (
            <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">
              Parcel
            </span>
          )}
          {rate.isCustomerCarrier && (
            <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200/80">
              ★ Division Account
            </span>
          )}
        </div>
      </div>

      <div className="px-4 py-3 flex items-center justify-between gap-4">
        {/* Left: Branded Carrier Tile + Service & Specs */}
        <div className="flex items-start gap-3.5 min-w-0 flex-1">
          <div
            className={`w-10 h-10 rounded-lg border ${brand.bg} ${brand.text} ${brand.border} flex items-center justify-center font-black text-[11px] tracking-tight shrink-0 shadow-2xs select-none mt-0.5`}
          >
            {brand.short}
          </div>

          <div className="min-w-0 flex-1">
            {/* Service Name + Code */}
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="text-[13px] font-extrabold text-slate-900 truncate">
                {rate.serviceName}
              </p>
              {rate.serviceCode && (
                <span className="text-[10px] font-mono font-bold px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 border border-slate-200/80">
                  {rate.serviceCode}
                </span>
              )}
              {isSelected && (
                <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-emerald-600 text-white shrink-0">
                  <Check size={10} strokeWidth={3} />
                </span>
              )}
              {rate.warningMessages?.length > 0 && (
                <span title={rate.warningMessages.join(' | ')}>
                  <AlertTriangle size={12} className="text-amber-500 shrink-0" />
                </span>
              )}
            </div>

            {/* Underlying Carrier Name & SCAC/Code */}
            <p className="text-[11px] font-semibold text-slate-500 truncate mt-0.5">
              {showDistinctCarrierName ? (
                <>
                  Carrier: <strong className="text-slate-700">{rate.carrierFriendlyName}</strong>
                </>
              ) : (
                <>
                  Provider: <strong className="text-slate-700">{rate.carrierFriendlyName || displayAccountName}</strong>
                </>
              )}
              {rate.carrierCode ? ` • Code: ${String(rate.carrierCode).toUpperCase()}` : ''}
              {rate.carrierId ? ` • ID: ${rate.carrierId}` : ''}
            </p>

            {/* Package, Weight, Dimensions & Service Badges */}
            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
              <span className="text-[10px] font-semibold text-slate-600 bg-slate-50 border border-slate-200/80 px-1.5 py-0.2 rounded">
                {isFreight && rate.isEstimatedPallet
                  ? 'Est. Pallet • 48×40×48 in • 150 lb'
                  : `${formatPackageLabel(rate.packageType)}${
                      configuredDimsText ? ` • ${configuredDimsText}` : ''
                    }${configuredWeightText ? ` • ${configuredWeightText}` : ''}`}
              </span>

              {rate.isEstimatedPallet && (
                <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.2 rounded bg-amber-50 text-amber-700 border border-amber-200">
                  Min Pallet Est.
                </span>
              )}

              {rate.isEnabledInCobra && (
                <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 border border-emerald-200/80">
                  Active Method
                </span>
              )}

              {rate.trackable && (
                <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.2 rounded bg-slate-50 text-slate-500 border border-slate-200/70 inline-flex items-center gap-0.5">
                  <MapPin size={8} /> Trackable
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Middle: Delivery Estimate & Transit */}
        <div className="text-right sm:text-center shrink-0 min-w-[125px] hidden sm:block">
          <p className="text-xs font-extrabold text-slate-800">{deliveryText}</p>
          {rate.transitDays !== null &&
            rate.transitDays !== undefined &&
            rate.estimatedDeliveryDate && (
              <p className="text-[10px] font-semibold text-slate-500 mt-0.5">
                {rate.transitDays}{' '}
                {Number(rate.transitDays) === 1 ? 'business day' : 'business days'}
              </p>
            )}
          {rate.guaranteedService && (
            <p className="text-[9px] font-black uppercase tracking-wider text-emerald-600 mt-0.5 inline-flex items-center gap-0.5">
              <ShieldCheck size={10} /> Guaranteed
            </p>
          )}
        </div>

        {/* Right: Itemized Price & Details Toggle */}
        <div className="text-right shrink-0 min-w-[96px] flex flex-col items-end">
          <p className="text-sm font-black text-slate-900 tabular-nums">
            ${totalCost.toFixed(2)}
          </p>
          <p className="text-[10px] font-bold text-slate-500 sm:hidden mt-0.5">
            {deliveryText}
          </p>
          {hasSurcharges ? (
            <p className="text-[9px] font-semibold text-slate-400 mt-0.5 tabular-nums">
              Base ${baseCost.toFixed(2)} + ${(totalCost - baseCost).toFixed(2)}
            </p>
          ) : (
            <p className="text-[9px] font-medium text-slate-400 mt-0.5">
              Base rate
            </p>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((prev) => !prev);
            }}
            className="mt-1 inline-flex items-center gap-0.5 text-[10px] font-bold text-slate-500 hover:text-slate-800 transition-colors cursor-pointer"
          >
            <span>{expanded ? 'Hide Info' : 'More Info'}</span>
            {expanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
          </button>
        </div>
      </div>

      {/* Expandable Full Service & Fee Breakdown Drawer */}
      {expanded && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="px-4 py-3 bg-slate-50/95 border-t border-slate-200/70 text-[11px] text-slate-600 space-y-2.5"
        >
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="bg-white border border-slate-200/70 rounded-lg p-2">
              <span className="text-[9px] font-black uppercase tracking-wider text-slate-400 block">
                Base Shipping
              </span>
              <span className="font-extrabold text-slate-800 tabular-nums">
                ${baseCost.toFixed(2)}
              </span>
            </div>
            <div className="bg-white border border-slate-200/70 rounded-lg p-2">
              <span className="text-[9px] font-black uppercase tracking-wider text-slate-400 block">
                Confirmation
              </span>
              <span className="font-extrabold text-slate-800 tabular-nums">
                ${confirmationCost.toFixed(2)}
              </span>
            </div>
            <div className="bg-white border border-slate-200/70 rounded-lg p-2">
              <span className="text-[9px] font-black uppercase tracking-wider text-slate-400 block">
                Insurance
              </span>
              <span className="font-extrabold text-slate-800 tabular-nums">
                ${insuranceCost.toFixed(2)}
              </span>
            </div>
            <div className="bg-white border border-slate-200/70 rounded-lg p-2">
              <span className="text-[9px] font-black uppercase tracking-wider text-slate-400 block">
                Fuel / Accessorials
              </span>
              <span className="font-extrabold text-slate-800 tabular-nums">
                ${otherCost.toFixed(2)}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 pt-1 text-[10px] text-slate-600">
            <div>
              <strong>Account Name:</strong> {displayAccountName}
            </div>
            <div>
              <strong>Account Nickname:</strong> {accountNickname || 'None'}
            </div>
            <div>
              <strong>Account Number:</strong>{' '}
              <code className="font-mono text-slate-800">{rate.accountNumber || 'Primary'}</code>
            </div>
            <div>
              <strong>Carrier / Provider:</strong> {rate.carrierFriendlyName || 'N/A'} (
              <code className="font-mono text-slate-800">{rate.carrierCode || 'N/A'}</code>)
            </div>
            <div>
              <strong>ShipStation ID:</strong>{' '}
              <code className="font-mono text-slate-800">{rate.carrierId || 'N/A'}</code>
            </div>
            <div>
              <strong>Service Code:</strong>{' '}
              <code className="font-mono text-slate-800">{rate.serviceCode || 'N/A'}</code>
            </div>
            <div>
              <strong>Rate / Quote ID:</strong>{' '}
              <code className="font-mono text-slate-800">{rate.rateId || 'N/A'}</code>
            </div>
            {rate.carrierDeliveryDays && (
              <div>
                <strong>Carrier Transit Window:</strong> {rate.carrierDeliveryDays}
              </div>
            )}
            {rate.estimatedDeliveryDate && (
              <div>
                <strong>Est. Delivery Date:</strong>{' '}
                {new Date(rate.estimatedDeliveryDate).toLocaleString('en-US')}
              </div>
            )}
          </div>

          {Array.isArray(rate.warningMessages) && rate.warningMessages.length > 0 && (
            <div className="p-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-medium">
              {rate.warningMessages.join(' • ')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function RateBrowserModal({
  isOpen,
  onClose,
  onApplyRate,
  shipmentId,
  orderId,
  orderNumber,
  address = {},
  packages = [],
  totalWeightOz = 16,
  warehouses = [],
  selectedShipFromId = '',
  isResidentialDefault = false,
  confirmationDefault = 'none',
  activeCarriers = [],
  activeFreightProviders = [],
  currentServiceCode = '',
  currentCarrierShipStationId = '',
}) {
  const [rates, setRates] = useState([]);
  const [meta, setMeta] = useState({
    totalConfiguredCarriers: 0,
    availableCarriersCount: 0,
    configuredCarriers: [],
    freightProviders: [],
    packageOptions: FALLBACK_PACKAGE_OPTIONS,
    carrierErrors: [],
  });
  const [allLiveParcelCarriers, setAllLiveParcelCarriers] = useState([]);
  const [allLiveFreightAccounts, setAllLiveFreightAccounts] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [showErrorsPanel, setShowErrorsPanel] = useState(false);
  const [showProvidersPanel, setShowProvidersPanel] = useState(false);

  // Right-side controls
  const [viewBy, setViewBy] = useState('all'); // 'all' | 'cheapest' | 'fastest' | 'by_carrier'
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedRate, setSelectedRate] = useState(null);

  // Left-side Configure Rates form state
  const [warehouseId, setWarehouseId] = useState('');
  const [country, setCountry] = useState('US');
  const [city, setCity] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [isResidential, setIsResidential] = useState(false);
  const [weightLbs, setWeightLbs] = useState(1);
  const [weightOz, setWeightOz] = useState(0);
  const [packageCode, setPackageCode] = useState('package');
  const [dimLength, setDimLength] = useState(10);
  const [dimWidth, setDimWidth] = useState(10);
  const [dimHeight, setDimHeight] = useState(10);
  const [confirmation, setConfirmation] = useState('none');
  const [carrierFilterId, setCarrierFilterId] = useState('all');
  const [serviceClass, setServiceClass] = useState('all'); // 'all' | 'customer' | 'enabled' | 'parcel' | 'freight' | 'ground' | 'express'

  const targetEndpointId = shipmentId || orderId;

  // Build exact packages array shared by BOTH /get-rates and onApplyRate (supports single & multi-box)
  const buildConfiguredPackages = useCallback(
    (formSnapshot, resolvedPkgCodeOverride = null) => {
      const totalOz = Math.max(
        1,
        Number(
          (
            (Number(formSnapshot.weightLbs) || 0) * 16 +
            (Number(formSnapshot.weightOz) || 0)
          ).toFixed(2),
        ),
      );
      const effectivePkgCode =
        resolvedPkgCodeOverride ??
        (formSnapshot.packageCode === 'all'
          ? ''
          : formSnapshot.packageCode || 'package');

      if (Array.isArray(packages) && packages.length > 1) {
        const currentTotal = packages.reduce(
          (sum, p) => sum + (Number(p.weightInOunces) || 0),
          0,
        );
        const scale = currentTotal > 0 ? totalOz / currentTotal : 1;

        return packages.map((pkg, idx) => ({
          packageCode: effectivePkgCode || pkg.packageCode || 'package',
          weightInOunces:
            currentTotal > 0
              ? Number(
                  Math.max(1, (Number(pkg.weightInOunces) || 1) * scale).toFixed(2),
                )
              : Number((totalOz / packages.length).toFixed(2)),
          length:
            idx === 0 && Number(formSnapshot.dimLength) > 0
              ? Number(formSnapshot.dimLength)
              : Number(pkg.length) || 0,
          width:
            idx === 0 && Number(formSnapshot.dimWidth) > 0
              ? Number(formSnapshot.dimWidth)
              : Number(pkg.width) || 0,
          height:
            idx === 0 && Number(formSnapshot.dimHeight) > 0
              ? Number(formSnapshot.dimHeight)
              : Number(pkg.height) || 0,
        }));
      }

      return [
        {
          packageCode: effectivePkgCode,
          weightInOunces: totalOz,
          length: Number(formSnapshot.dimLength) || 0,
          width: Number(formSnapshot.dimWidth) || 0,
          height: Number(formSnapshot.dimHeight) || 0,
        },
      ];
    },
    [packages],
  );

  // Fetch ALL live ShipStation parcel carriers + ALL freight provider accounts (including WWE LTL) alongside live rates
  const executeRateFetch = useCallback(
    async (formSnapshot) => {
      if (!targetEndpointId) {
        toast.error('Order ID is missing — cannot browse rates.');
        return;
      }

      setIsLoading(true);
      setShowErrorsPanel(false);

      const configuredPackages = buildConfiguredPackages(formSnapshot);

      const payload = {
        shipment: {
          warehouseId: formSnapshot.warehouseId || undefined,
          shipTo: {
            name: address.name || '',
            companyName: address.companyName || '',
            line1: address.street || '',
            line2: address.line2 || '',
            city: formSnapshot.city || address.city || '',
            state: address.state || '',
            postalCode: formSnapshot.postalCode || address.zip || '',
            country: formSnapshot.country || 'US',
            phone: address.phone || '',
            email: address.email || '',
          },
          isResidential: Boolean(formSnapshot.isResidential),
          packageCode: formSnapshot.packageCode || 'package',
          packages: configuredPackages,
          confirmation: formSnapshot.confirmation || 'none',
          requestFreightQuotes: Boolean(formSnapshot.requestFreightQuotes),
        },
      };

      try {
        const [ratesRes, carriersRes, freightRes] = await Promise.all([
          api.post(
            `/shipstation/shipments/${encodeURIComponent(targetEndpointId)}/get-rates`,
            payload,
          ),
          api.get('/shipstation/carriers').catch(() => ({ data: { data: [] } })),
          api
            .get('/shipstation/freight/provider-accounts')
            .catch(() =>
              api
                .get('/shipstation/freight-providers')
                .catch(() => ({ data: { data: { providers: [] } } })),
            ),
        ]);

        const data = ratesRes.data?.data || {};
        const fetchedMeta = data.meta || {};

        const liveCarriersList = Array.isArray(carriersRes?.data?.data)
          ? carriersRes.data.data
          : [];
        const liveFreightList = Array.isArray(freightRes?.data?.data?.providers)
          ? freightRes.data.data.providers
          : [];

        // Build lookup map of account nicknames by normalized carrier/account ID
        const nicknameBySsId = new Map();
        const recordNick = (rawId, nick) => {
          const key = normalizeSsId(rawId);
          const cleanNick = String(nick || '').trim();
          if (key && cleanNick && !nicknameBySsId.has(key)) {
            nicknameBySsId.set(key, cleanNick);
          }
        };

        (Array.isArray(fetchedMeta.configuredCarriers)
          ? fetchedMeta.configuredCarriers
          : []
        ).forEach((c) => recordNick(c?.shipStationId, c?.nickname || c?.accountNickname));

        (Array.isArray(fetchedMeta.freightProviders)
          ? fetchedMeta.freightProviders
          : []
        ).forEach((fp) =>
          recordNick(
            fp?.freight_provider_account_id || fp?.shipStationId || fp?.id,
            fp?.nickname || fp?.accountNickname,
          ),
        );

        liveCarriersList.forEach((sc) =>
          recordNick(sc?.id || sc?.carrier_id, sc?.nickname || sc?.name),
        );

        liveFreightList.forEach((fp) =>
          recordNick(
            fp?.freight_provider_account_id || fp?.id,
            fp?.nickname,
          ),
        );

        const enrichedRates = (Array.isArray(data.rates) ? data.rates : []).map(
          (r) => {
            const nick =
              String(
                r?.accountNickname ||
                  r?.nickname ||
                  nicknameBySsId.get(normalizeSsId(r?.carrierId)) ||
                  '',
              ).trim();
            return {
              ...r,
              accountNickname: nick,
            };
          },
        );

        setAllLiveParcelCarriers(liveCarriersList);
        setAllLiveFreightAccounts(liveFreightList);

        setRates(enrichedRates);
        setMeta({
          totalConfiguredCarriers: Number(fetchedMeta.totalConfiguredCarriers || 0),
          availableCarriersCount: Number(fetchedMeta.availableCarriersCount || 0),
          configuredCarriers: Array.isArray(fetchedMeta.configuredCarriers)
            ? fetchedMeta.configuredCarriers
            : [],
          freightProviders: Array.isArray(fetchedMeta.freightProviders)
            ? fetchedMeta.freightProviders
            : [],
          packageOptions:
            Array.isArray(fetchedMeta.packageOptions) &&
            fetchedMeta.packageOptions.length > 0
              ? fetchedMeta.packageOptions
              : FALLBACK_PACKAGE_OPTIONS,
          carrierErrors: Array.isArray(fetchedMeta.carrierErrors)
            ? fetchedMeta.carrierErrors
            : [],
        });

        // Pre-select currently active order rate if found
        if (currentServiceCode) {
          const matchedCurrent = enrichedRates.find(
            (r) =>
              r.serviceCode === currentServiceCode &&
              (!currentCarrierShipStationId ||
                normalizeSsId(r.carrierId) ===
                  normalizeSsId(currentCarrierShipStationId)),
          );
          if (matchedCurrent) setSelectedRate(matchedCurrent);
        }
      } catch (err) {
        const errMsg =
          err?.response?.data?.message ||
          err?.message ||
          'Failed to retrieve live rates.';
        toast.error('Rate Fetch Error', { description: errMsg });
        setRates([]);
      } finally {
        setIsLoading(false);
      }
    },
    [
      targetEndpointId,
      address,
      buildConfiguredPackages,
      currentServiceCode,
      currentCarrierShipStationId,
    ],
  );

  // Hydrate Configure Rates form from current order packages and auto-fetch when opened
  useEffect(() => {
    if (!isOpen) return;

    const primaryPkg = packages?.[0] || {};
    const packagesWeightSum = Array.isArray(packages)
      ? packages.reduce((sum, p) => sum + (Number(p.weightInOunces) || 0), 0)
      : 0;
    const effectiveOz =
      packagesWeightSum > 0
        ? packagesWeightSum
        : Number(totalWeightOz) > 0
          ? Number(totalWeightOz)
          : 16;

    const initialForm = {
      warehouseId:
        selectedShipFromId || warehouses?.[0]?.warehouse_id || '',
      country: normalizeCountryCode(address.country),
      city: address.city || '',
      postalCode: address.zip || '',
      isResidential: Boolean(isResidentialDefault),
      weightLbs: Math.floor(effectiveOz / 16),
      weightOz: Number((effectiveOz % 16).toFixed(2)),
      packageCode: primaryPkg.packageCode || 'package',
      dimLength: Number(primaryPkg.length) || 10,
      dimWidth: Number(primaryPkg.width) || 10,
      dimHeight: Number(primaryPkg.height) || 10,
      confirmation: confirmationDefault || 'none',
      requestFreightQuotes: false,
    };

    setWarehouseId(initialForm.warehouseId);
    setCountry(initialForm.country);
    setCity(initialForm.city);
    setPostalCode(initialForm.postalCode);
    setIsResidential(initialForm.isResidential);
    setWeightLbs(initialForm.weightLbs);
    setWeightOz(initialForm.weightOz);
    setPackageCode(initialForm.packageCode);
    setDimLength(initialForm.dimLength);
    setDimWidth(initialForm.dimWidth);
    setDimHeight(initialForm.dimHeight);
    setConfirmation(initialForm.confirmation);
    setCarrierFilterId('all');
    setServiceClass('all');
    setViewBy('all');
    setSearchQuery('');
    setSelectedRate(null);
    setShowProvidersPanel(false);

    executeRateFetch(initialForm);
  }, [isOpen]);

  // Keep Ship From synced if parent finishes resolving selectedShipFromId right after opening
  useEffect(() => {
    if (isOpen && selectedShipFromId && !warehouseId) {
      setWarehouseId(selectedShipFromId);
    }
  }, [isOpen, selectedShipFromId, warehouseId]);

  // Lock body scroll & handle Escape key
  useEffect(() => {
    if (!isOpen) return undefined;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape' && !isLoading) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = 'unset';
      window.removeEventListener('keydown', onKey);
    };
  }, [isOpen, isLoading, onClose]);

  // Merge ALL parcel carriers + ALL freight provider accounts (including WWE LTL)
  const { unifiedParcelCarriers, unifiedFreightProviders, allCarrierDropdownOptions } =
    useMemo(() => {
      const parcelMap = new Map();
      const freightMap = new Map();

      const customerParcelBySsId = new Map();
      (Array.isArray(activeCarriers) ? activeCarriers : []).forEach((c) => {
        const key = normalizeSsId(c?.shipStationId);
        if (key && !customerParcelBySsId.has(key)) {
          customerParcelBySsId.set(key, c);
        }
      });

      const customerFreightBySsId = new Map();
      (Array.isArray(activeFreightProviders) ? activeFreightProviders : []).forEach(
        (fp) => {
          const key = normalizeSsId(fp?.shipStationAccountId);
          if (key && !customerFreightBySsId.has(key)) {
            customerFreightBySsId.set(key, fp);
          }
        },
      );

      // 1. Ingest from backend meta.configuredCarriers
      (meta.configuredCarriers || []).forEach((c) => {
        const rawId = String(c?.shipStationId || '').trim();
        const key = normalizeSsId(rawId);
        if (!key) return;
        const isFreight = Boolean(
          c?.isFreight || isFreightCodeOrName(c?.carrierType, c?.accountName),
        );
        const targetMap = isFreight ? freightMap : parcelMap;
        targetMap.set(key, {
          shipStationId: rawId,
          cobraCarrierId: c?.cobraCarrierId || '',
          carrierType: c?.carrierType || '',
          accountName: c?.accountName || c?.carrierType || rawId,
          accountNickname: String(c?.nickname || c?.accountNickname || '').trim(),
          accountNumber: c?.accountNumber || '',
          isCustomerCarrier: Boolean(c?.isCustomerCarrier),
          isFreight,
          servicesCount: Array.isArray(c?.services)
            ? c.services.length
            : Array.isArray(c?.enabledServiceCodes)
              ? c.enabledServiceCodes.length
              : 0,
        });
      });

      // 2. Merge all live ShipStation parcel carriers (/shipstation/carriers)
      allLiveParcelCarriers.forEach((sc) => {
        const rawId = String(sc?.id || sc?.carrier_id || '').trim();
        const key = normalizeSsId(rawId);
        if (!key) return;
        const code = sc?.code || sc?.carrier_code || '';
        const name = sc?.name || sc?.friendly_name || code || rawId;
        const nick = String(sc?.nickname || '').trim();
        const isFreight = isFreightCodeOrName(code, name);
        const targetMap = isFreight ? freightMap : parcelMap;
        const custDoc = isFreight
          ? customerFreightBySsId.get(key)
          : customerParcelBySsId.get(key);
        const existing = targetMap.get(key);

        targetMap.set(key, {
          shipStationId: existing?.shipStationId || rawId,
          cobraCarrierId: existing?.cobraCarrierId || (custDoc ? String(custDoc._id) : ''),
          carrierType: existing?.carrierType || code,
          accountName: custDoc?.accountName || existing?.accountName || name,
          accountNickname: existing?.accountNickname || nick,
          accountNumber:
            existing?.accountNumber ||
            sc?.accountNumber ||
            sc?.account_number ||
            (isFreight ? rawId : ''),
          isCustomerCarrier: Boolean(existing?.isCustomerCarrier || custDoc),
          isFreight,
          servicesCount: Array.isArray(sc?.services)
            ? sc.services.length
            : existing?.servicesCount || 0,
        });
      });

      // 3. Merge division parcel carriers if any weren't returned by ShipStation
      customerParcelBySsId.forEach((custDoc, key) => {
        if (parcelMap.has(key) || freightMap.has(key)) return;
        const isFreight = isFreightCodeOrName(custDoc.carrierType, custDoc.accountName);
        const targetMap = isFreight ? freightMap : parcelMap;
        targetMap.set(key, {
          shipStationId: custDoc.shipStationId,
          cobraCarrierId: String(custDoc._id),
          carrierType: custDoc.carrierType || '',
          accountName: custDoc.accountName || custDoc.carrierType,
          accountNickname: String(custDoc.nickname || '').trim(),
          accountNumber: custDoc.accountNumber || '',
          isCustomerCarrier: true,
          isFreight,
          servicesCount: (custDoc.enabledServices || []).length,
        });
      });

      // 4. Merge all live ShipStation freight accounts (/shipstation/freight/provider-accounts)
      [...(meta.freightProviders || []), ...allLiveFreightAccounts].forEach(
        (fp) => {
          const rawId = String(
            fp?.freight_provider_account_id ||
              fp?.shipStationId ||
              fp?.id ||
              '',
          ).trim();
          const key = normalizeSsId(rawId);
          if (!key) return;
          const custFp = customerFreightBySsId.get(key);
          const code =
            fp?.freight_provider_code || fp?.carrierType || custFp?.providerCode || '';
          const friendly = formatFreightProviderLabel(code);
          const nick = String(fp?.nickname || '').trim();
          const existing = freightMap.get(key);
          freightMap.set(key, {
            shipStationId: existing?.shipStationId || rawId,
            cobraCarrierId: existing?.cobraCarrierId || (custFp ? String(custFp._id) : ''),
            carrierType: code,
            accountName:
              custFp?.accountName ||
              existing?.accountName ||
              nick ||
              fp?.accountName ||
              friendly,
            accountNickname: existing?.accountNickname || nick,
            providerLabel: friendly,
            accountNumber: rawId,
            isCustomerCarrier: Boolean(existing?.isCustomerCarrier || custFp),
            isFreight: true,
            servicesCount: 0,
          });
        },
      );

      // 5. Merge division-configured freight providers (including WWE LTL)
      customerFreightBySsId.forEach((custFp, key) => {
        if (freightMap.has(key)) return;
        const friendly = formatFreightProviderLabel(custFp.providerCode);
        freightMap.set(key, {
          shipStationId: custFp.shipStationAccountId,
          cobraCarrierId: String(custFp._id),
          carrierType: custFp.providerCode || '',
          accountName: custFp.accountName || friendly,
          accountNickname: String(custFp.nickname || '').trim(),
          providerLabel: friendly,
          accountNumber: custFp.shipStationAccountId || '',
          isCustomerCarrier: true,
          isFreight: true,
          servicesCount: 0,
        });
      });

      const sortByPriority = (a, b) => {
        if (a.isCustomerCarrier !== b.isCustomerCarrier) {
          return a.isCustomerCarrier ? -1 : 1;
        }
        return String(a.accountName).localeCompare(String(b.accountName));
      };

      const parcels = Array.from(parcelMap.values()).sort(sortByPriority);
      const freights = Array.from(freightMap.values()).sort(sortByPriority);

      return {
        unifiedParcelCarriers: parcels,
        unifiedFreightProviders: freights,
        allCarrierDropdownOptions: [...parcels, ...freights],
      };
    }, [
      meta.configuredCarriers,
      meta.freightProviders,
      allLiveParcelCarriers,
      allLiveFreightAccounts,
      activeCarriers,
      activeFreightProviders,
    ]);

  const handleBrowseSubmit = (e) => {
    e?.preventDefault();
    const isFreightFilter =
      carrierFilterId !== 'all' &&
      unifiedFreightProviders.some(
        (fp) => normalizeSsId(fp.shipStationId) === normalizeSsId(carrierFilterId),
      );

    executeRateFetch({
      warehouseId,
      country,
      city,
      postalCode,
      isResidential,
      weightLbs,
      weightOz,
      packageCode,
      dimLength,
      dimWidth,
      dimHeight,
      confirmation,
      requestFreightQuotes: serviceClass === 'freight' || isFreightFilter,
    });
  };

  // One-click preset to quote standard pallet dimensions & 150 lb for WWE LTL
  const handleQuoteAsPallet = () => {
    const nextSnapshot = {
      warehouseId,
      country,
      city,
      postalCode,
      isResidential,
      weightLbs: 150,
      weightOz: 0,
      packageCode: 'package',
      dimLength: 48,
      dimWidth: 40,
      dimHeight: 48,
      confirmation,
      requestFreightQuotes: true,
    };
    setWeightLbs(150);
    setWeightOz(0);
    setPackageCode('package');
    setDimLength(48);
    setDimWidth(40);
    setDimHeight(48);
    setServiceClass('freight');
    executeRateFetch(nextSnapshot);
  };

  // All package options (filtered to selected carrier when a carrier filter is active, otherwise ALL packages)
  const groupedPackageOptions = useMemo(() => {
    const rawOptions =
      Array.isArray(meta.packageOptions) && meta.packageOptions.length > 0
        ? meta.packageOptions
        : FALLBACK_PACKAGE_OPTIONS;

    const normFilter =
      carrierFilterId !== 'all' ? normalizeSsId(carrierFilterId) : '';

    const filtered = rawOptions.filter((opt) => {
      if (!normFilter || opt.isGeneric || !opt.carrierIds?.length) return true;
      return opt.carrierIds.some((cid) => normalizeSsId(cid) === normFilter);
    });

    const groups = new Map();
    filtered.forEach((opt) => {
      const grp = opt.group || 'Other';
      if (!groups.has(grp)) groups.set(grp, []);
      groups.get(grp).push(opt);
    });

    return Array.from(groups.entries()).map(([groupName, options]) => ({
      groupName,
      options,
    }));
  }, [meta.packageOptions, carrierFilterId]);

  const handlePackageChange = (nextCode) => {
    setPackageCode(nextCode);
    const matchedPkg = (meta.packageOptions || []).find(
      (opt) => opt.value === nextCode,
    );
    if (
      matchedPkg?.dimensions &&
      Number(matchedPkg.dimensions.length) > 0 &&
      Number(matchedPkg.dimensions.width) > 0 &&
      Number(matchedPkg.dimensions.height) > 0
    ) {
      setDimLength(Number(matchedPkg.dimensions.length));
      setDimWidth(Number(matchedPkg.dimensions.width));
      setDimHeight(Number(matchedPkg.dimensions.height));
    }
  };

  // Client-side filtering (search + service class + carrier filter)
  const filteredRates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    return rates.filter((rate) => {
      const isFreight = Boolean(
        rate.isFreight ||
          rate.mode === 'freight' ||
          isFreightCodeOrName(rate.carrierCode, `${rate.carrierFriendlyName} ${rate.accountName}`),
      );

      if (carrierFilterId !== 'all') {
        const normFilter = normalizeSsId(carrierFilterId);
        const normRate = normalizeSsId(rate.carrierId);
        if (normFilter !== normRate) return false;
      }

      if (serviceClass === 'customer' && !rate.isCustomerCarrier) return false;
      if (serviceClass === 'enabled' && !rate.isEnabledInCobra) return false;
      if (serviceClass === 'parcel' && isFreight) return false;
      if (serviceClass === 'freight' && !isFreight) return false;
      if (serviceClass === 'express' && !isExpressService(rate)) return false;
      if (serviceClass === 'ground' && (isFreight || isExpressService(rate)))
        return false;

      if (q) {
        const blob = [
          rate.serviceName,
          rate.serviceCode,
          rate.carrierFriendlyName,
          rate.accountName,
          rate.accountNickname,
          rate.accountNumber,
          rate.carrierId,
          rate.carrierCode,
          rate.packageType,
          isFreight ? 'freight ltl wwe wwex speedship' : 'parcel',
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!blob.includes(q)) return false;
      }

      return true;
    });
  }, [rates, searchQuery, serviceClass, carrierFilterId]);

  const freightRatesCount = useMemo(
    () =>
      rates.filter(
        (r) =>
          r.isFreight ||
          r.mode === 'freight' ||
          isFreightCodeOrName(r.carrierCode, `${r.carrierFriendlyName} ${r.accountName}`),
      ).length,
    [rates],
  );

  // Compute Best Value, Cheapest, and Fastest highlights
  const { pinnedHighlights, regularRates, groupedByCarrier } = useMemo(() => {
    if (filteredRates.length === 0) {
      return { pinnedHighlights: [], regularRates: [], groupedByCarrier: [] };
    }

    const byCost = [...filteredRates].sort((a, b) => {
      if (a.shipmentCost !== b.shipmentCost) return a.shipmentCost - b.shipmentCost;
      return (a.transitDays ?? 999) - (b.transitDays ?? 999);
    });

    const withDays = filteredRates.filter(
      (r) => r.transitDays !== null && r.transitDays > 0,
    );
    const bySpeed = [...(withDays.length > 0 ? withDays : filteredRates)].sort(
      (a, b) => {
        const dA = a.transitDays ?? 999;
        const dB = b.transitDays ?? 999;
        if (dA !== dB) return dA - dB;
        return a.shipmentCost - b.shipmentCost;
      },
    );

    const cheapestRate = byCost[0];
    const fastestRate = bySpeed[0];

    let bestValueRate =
      filteredRates.find((r) => r.rateAttributes?.includes('best_value')) || null;

    if (!bestValueRate && filteredRates.length > 1) {
      const minCost = byCost[0].shipmentCost || 1;
      const maxCost = byCost[byCost.length - 1].shipmentCost || minCost + 1;
      const minDays = bySpeed[0]?.transitDays || 1;
      const maxDays =
        Math.max(...filteredRates.map((r) => r.transitDays || minDays)) ||
        minDays + 1;

      let bestScore = Infinity;
      filteredRates.forEach((r) => {
        const normCost =
          maxCost > minCost ? (r.shipmentCost - minCost) / (maxCost - minCost) : 0;
        const normDays =
          r.transitDays && maxDays > minDays
            ? (r.transitDays - minDays) / (maxDays - minDays)
            : 0.5;
        const score = normCost * 0.65 + normDays * 0.35;
        if (score < bestScore) {
          bestScore = score;
          bestValueRate = r;
        }
      });
    }
    if (!bestValueRate) bestValueRate = cheapestRate;

    const pinnedMap = new Map();
    const addHighlight = (rate, badge) => {
      if (!rate) return;
      const key = `${rate.carrierId}|${rate.serviceCode}|${rate.packageType}|${rate.shipmentCost}`;
      if (!pinnedMap.has(key)) {
        pinnedMap.set(key, { key, rate, badges: [badge] });
      } else {
        pinnedMap.get(key).badges.push(badge);
      }
    };

    if (viewBy === 'all' && filteredRates.length >= 2) {
      addHighlight(bestValueRate, {
        label: 'Best Value',
        tooltip: 'Optimal balance of transit time and shipping cost',
      });
      addHighlight(cheapestRate, {
        label: 'Cheapest',
        tooltip: 'Lowest total shipping cost across available carriers',
      });
      addHighlight(fastestRate, {
        label: 'Fastest',
        tooltip: 'Shortest estimated transit time across available carriers',
      });
    }

    const pinned = Array.from(pinnedMap.values());
    const pinnedKeySet = new Set(pinned.map((p) => p.key));

    let ordered = viewBy === 'fastest' ? bySpeed : byCost;
    if (viewBy === 'all' && pinnedKeySet.size > 0) {
      ordered = ordered.filter(
        (r) =>
          !pinnedKeySet.has(
            `${r.carrierId}|${r.serviceCode}|${r.packageType}|${r.shipmentCost}`,
          ),
      );
    }

    const groupMap = new Map();
    byCost.forEach((r) => {
      const gKey = r.carrierId || r.carrierFriendlyName;
      if (!groupMap.has(gKey)) {
        groupMap.set(gKey, {
          id: gKey,
          name: r.accountName || r.carrierFriendlyName,
          nickname: r.accountNickname || '',
          friendlyName: r.carrierFriendlyName,
          accountNumber: r.accountNumber,
          carrierCode: r.carrierCode,
          isCustomerCarrier: r.isCustomerCarrier,
          isFreight: Boolean(
            r.isFreight ||
              r.mode === 'freight' ||
              isFreightCodeOrName(r.carrierCode, `${r.carrierFriendlyName} ${r.accountName}`),
          ),
          rates: [],
        });
      }
      groupMap.get(gKey).rates.push(r);
    });

    return {
      pinnedHighlights: pinned,
      regularRates: ordered,
      groupedByCarrier: Array.from(groupMap.values()),
    };
  }, [filteredRates, viewBy]);

  const handleConfirmApply = (rateToApply = selectedRate) => {
    if (!rateToApply) return;
    const resolvedPackageCode =
      packageCode && packageCode !== 'all'
        ? packageCode
        : rateToApply.packageType || 'package';

    const formSnapshot = {
      weightLbs,
      weightOz,
      packageCode: resolvedPackageCode,
      dimLength,
      dimWidth,
      dimHeight,
    };

    const configuredPackages = buildConfiguredPackages(
      formSnapshot,
      resolvedPackageCode,
    );

    onApplyRate(rateToApply, {
      warehouseId,
      isResidential,
      confirmation,
      city,
      postalCode,
      country,
      weightInOunces: configuredPackages.reduce(
        (sum, p) => sum + (Number(p.weightInOunces) || 0),
        0,
      ),
      dimensions: {
        length: Number(dimLength) || 0,
        width: Number(dimWidth) || 0,
        height: Number(dimHeight) || 0,
      },
      packageCode: resolvedPackageCode,
      packages: configuredPackages,
    });
  };

  const configuredDimsText =
    Number(dimLength) > 0 && Number(dimWidth) > 0 && Number(dimHeight) > 0
      ? `${dimLength}×${dimWidth}×${dimHeight} in`
      : '';
  const configuredWeightText = `${Number(weightLbs) || 0} lb ${Number(weightOz) || 0} oz`;

  const totalAccountsCount =
    unifiedParcelCarriers.length + unifiedFreightProviders.length;

  const inputClass =
    'w-full bg-white border border-slate-300/90 rounded-lg px-2.5 py-2 text-xs font-semibold text-slate-800 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/15 transition-all';
  const selectClass =
    'w-full bg-white border border-slate-300/90 rounded-lg pl-2.5 pr-7 py-2 text-xs font-semibold text-slate-800 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/15 transition-all appearance-none cursor-pointer truncate';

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
            onClick={() => !isLoading && onClose()}
          />

          {/* ShipStation-Style Split Rate Browser Container */}
          <motion.div
            initial={{ scale: 0.97, opacity: 0, y: 8 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.97, opacity: 0, y: 8 }}
            transition={{ duration: 0.2 }}
            className="relative w-full max-w-5xl h-[88vh] max-h-[840px] bg-white rounded-2xl shadow-2xl border border-slate-200/80 flex flex-col overflow-hidden"
          >
            {/* Top Modal Title Bar */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-white shrink-0 gap-3">
              <div className="flex items-center gap-3 min-w-0 flex-wrap">
                <h2 className="text-lg font-extrabold text-slate-900 tracking-tight">
                  Rate Browser
                </h2>
                {orderNumber && (
                  <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200">
                    {orderNumber}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setShowProvidersPanel((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-[10px] font-black uppercase tracking-wider transition-colors cursor-pointer"
                  title="View all connected parcel carriers and freight providers"
                >
                  <Truck size={12} className="text-slate-500" />
                  <span>
                    {unifiedParcelCarriers.length} Parcel ·{' '}
                    {unifiedFreightProviders.length} Freight
                  </span>
                  {showProvidersPanel ? (
                    <ChevronUp size={12} />
                  ) : (
                    <ChevronDown size={12} />
                  )}
                </button>
              </div>
              <button
                type="button"
                onClick={onClose}
                disabled={isLoading}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors disabled:opacity-40 cursor-pointer"
                title="Close (Esc)"
              >
                <X size={18} />
              </button>
            </div>

            {/* Expandable Connected Carriers & Freight Providers Directory */}
            {showProvidersPanel && (
              <div className="px-6 py-3.5 bg-slate-50 border-b border-slate-200 max-h-52 overflow-y-auto custom-scrollbar shrink-0">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    All Connected ShipStation Parcel Carriers &amp; Freight Providers ({totalAccountsCount})
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowProvidersPanel(false)}
                    className="text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X size={14} />
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {allCarrierDropdownOptions.map((acct) => {
                    const isSelectedFilter =
                      carrierFilterId !== 'all' &&
                      normalizeSsId(carrierFilterId) ===
                        normalizeSsId(acct.shipStationId);
                    const liveRatesCount = rates.filter(
                      (r) =>
                        normalizeSsId(r.carrierId) ===
                        normalizeSsId(acct.shipStationId),
                    ).length;

                    return (
                      <button
                        key={`${acct.isFreight ? 'fr' : 'pc'}-${acct.shipStationId}`}
                        type="button"
                        onClick={() => {
                          setCarrierFilterId(
                            isSelectedFilter ? 'all' : acct.shipStationId,
                          );
                          setShowProvidersPanel(false);
                        }}
                        className={`text-left p-2.5 rounded-xl border text-xs transition-all flex items-center justify-between gap-2 cursor-pointer ${
                          isSelectedFilter
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white hover:border-slate-300 border-slate-200 text-slate-800'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-extrabold truncate">
                              {acct.isCustomerCarrier ? '★ ' : ''}
                              {acct.accountName}
                            </span>
                            <span
                              className={`text-[8px] font-black uppercase px-1.5 py-0.2 rounded shrink-0 ${
                                acct.isFreight
                                  ? 'bg-sky-100 text-sky-800'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {acct.isFreight ? 'Freight' : 'Parcel'}
                            </span>
                          </div>
                          {acct.accountNickname && (
                            <p
                              className={`text-[10px] font-semibold truncate mt-0.5 ${
                                isSelectedFilter ? 'text-amber-300' : 'text-amber-700'
                              }`}
                            >
                              Nickname: {acct.accountNickname}
                            </p>
                          )}
                          <p
                            className={`text-[10px] font-mono truncate mt-0.5 ${
                              isSelectedFilter ? 'text-slate-300' : 'text-slate-400'
                            }`}
                          >
                            {acct.carrierType?.toUpperCase()} • {acct.shipStationId}
                          </p>
                        </div>
                        <span
                          className={`text-[10px] font-black px-2 py-0.5 rounded-md shrink-0 ${
                            liveRatesCount > 0
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/80'
                              : isSelectedFilter
                                ? 'bg-white/10 text-slate-300'
                                : 'bg-slate-100 text-slate-400'
                          }`}
                        >
                          {liveRatesCount > 0
                            ? `${liveRatesCount} rates`
                            : acct.isFreight
                              ? 'LTL'
                              : '0 rates'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Two-Column Body */}
            <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
              {/* LEFT SIDEBAR: Configure Rates */}
              <form
                onSubmit={handleBrowseSubmit}
                className="w-full md:w-[300px] lg:w-[320px] shrink-0 border-b md:border-b-0 md:border-r border-slate-200 bg-slate-50/70 flex flex-col max-h-[38vh] md:max-h-none"
              >
                <div className="flex-1 overflow-y-auto custom-scrollbar p-5 space-y-4">
                  <h3 className="text-sm font-extrabold text-slate-800 flex items-center gap-2">
                    <SlidersHorizontal size={14} className="text-slate-500" />
                    Configure Rates
                  </h3>

                  {/* Ship From */}
                  <div>
                    <label className="text-[11px] font-bold text-slate-600 mb-1 block">
                      Ship From
                    </label>
                    <div className="relative">
                      <select
                        className={selectClass}
                        value={warehouseId}
                        onChange={(e) => setWarehouseId(e.target.value)}
                      >
                        {warehouses.length > 0 ? (
                          warehouses.map((w) => (
                            <option key={w.warehouse_id} value={w.warehouse_id}>
                              {w.name}
                            </option>
                          ))
                        ) : (
                          <option value="">MI-KRO Industries (Default)</option>
                        )}
                      </select>
                      <ChevronDown
                        size={14}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                      />
                    </div>
                  </div>

                  {/* Ship To */}
                  <div className="pt-2 border-t border-slate-200/70 space-y-2.5">
                    <p className="text-xs font-extrabold text-slate-800">Ship To</p>

                    <div>
                      <label className="text-[11px] font-semibold text-slate-500 mb-1 block">
                        Country
                      </label>
                      <div className="relative">
                        <select
                          className={selectClass}
                          value={country}
                          onChange={(e) => setCountry(e.target.value)}
                        >
                          {COUNTRY_OPTIONS.map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.label}
                            </option>
                          ))}
                          {!COUNTRY_OPTIONS.some((c) => c.code === country) && (
                            <option value={country}>{country}</option>
                          )}
                        </select>
                        <ChevronDown
                          size={14}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="text-[11px] font-semibold text-slate-500 mb-1 flex items-center justify-between">
                        <span>City</span>
                        {address.state && (
                          <span className="text-[10px] font-bold text-slate-400">
                            {address.state}
                          </span>
                        )}
                      </label>
                      <input
                        type="text"
                        className={inputClass}
                        value={city}
                        onChange={(e) => setCity(e.target.value)}
                        placeholder="e.g. Toronto"
                      />
                    </div>

                    <div>
                      <label className="text-[11px] font-semibold text-slate-500 mb-1 block">
                        Postal Code
                      </label>
                      <input
                        type="text"
                        className={inputClass}
                        value={postalCode}
                        onChange={(e) => setPostalCode(e.target.value)}
                        placeholder="e.g. M9B 4T1"
                      />
                    </div>

                    <label className="flex items-center gap-2 cursor-pointer pt-0.5 select-none">
                      <input
                        type="checkbox"
                        checked={isResidential}
                        onChange={(e) => setIsResidential(e.target.checked)}
                        className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                      />
                      <span className="text-xs font-semibold text-slate-700">
                        Residential Address
                      </span>
                    </label>
                  </div>

                  {/* Shipment Information */}
                  <div className="pt-2 border-t border-slate-200/70 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-extrabold text-slate-800">
                        Shipment Information
                      </p>
                      {unifiedFreightProviders.length > 0 && (
                        <button
                          type="button"
                          onClick={handleQuoteAsPallet}
                          disabled={isLoading}
                          className="text-[10px] font-black text-sky-700 hover:text-sky-900 bg-sky-50 hover:bg-sky-100 border border-sky-200 px-2 py-0.5 rounded transition-colors cursor-pointer disabled:opacity-50"
                          title="Set 150 lb & 48×40×48 in pallet dimensions for LTL quoting"
                        >
                          150 lb Pallet
                        </button>
                      )}
                    </div>

                    {/* Weight */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-500 mb-1 flex items-center justify-between">
                        <span>Weight</span>
                        {packages.length > 1 && (
                          <span className="text-[10px] font-bold text-slate-400">
                            {packages.length} boxes
                          </span>
                        )}
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min="0"
                            step="1"
                            value={weightLbs}
                            onChange={(e) => setWeightLbs(e.target.value)}
                            className={`${inputClass} text-center`}
                          />
                          <span className="text-[11px] font-bold text-slate-500 shrink-0">
                            (lb)
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min="0"
                            max="15.99"
                            step="0.01"
                            value={weightOz}
                            onChange={(e) => setWeightOz(e.target.value)}
                            className={`${inputClass} text-center`}
                          />
                          <span className="text-[11px] font-bold text-slate-500 shrink-0">
                            (oz)
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* All Package Options (Dynamic from ShipStation Carriers) */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-500 mb-1 flex items-center justify-between">
                        <span>Package</span>
                        <span className="text-[10px] font-bold text-slate-400">
                          {(meta.packageOptions || FALLBACK_PACKAGE_OPTIONS).length} options
                        </span>
                      </label>
                      <div className="relative">
                        <select
                          className={selectClass}
                          value={packageCode}
                          onChange={(e) => handlePackageChange(e.target.value)}
                        >
                          {groupedPackageOptions.map(({ groupName, options }) => (
                            <optgroup key={groupName} label={groupName}>
                              {options.map((opt) => (
                                <option key={`${groupName}-${opt.value}`} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                        <ChevronDown
                          size={14}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                        />
                      </div>
                    </div>

                    {/* Size */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-500 mb-1 block">
                        Size (in)
                      </label>
                      <div className="grid grid-cols-3 gap-1.5">
                        {[
                          { lbl: 'L', val: dimLength, set: setDimLength },
                          { lbl: 'W', val: dimWidth, set: setDimWidth },
                          { lbl: 'H', val: dimHeight, set: setDimHeight },
                        ].map(({ lbl, val, set }) => (
                          <div key={lbl} className="flex items-center gap-1">
                            <input
                              type="number"
                              min="0"
                              step="0.1"
                              value={val}
                              onChange={(e) => set(e.target.value)}
                              className={`${inputClass} text-center px-1.5`}
                            />
                            <span className="text-[10px] font-bold text-slate-400">
                              {lbl}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Confirmation */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-500 mb-1 block">
                        Confirmation
                      </label>
                      <div className="relative">
                        <select
                          className={selectClass}
                          value={confirmation}
                          onChange={(e) => setConfirmation(e.target.value)}
                        >
                          {CONFIRMATION_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        <ChevronDown
                          size={14}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                        />
                      </div>
                    </div>

                    {/* Carrier & Freight Filter (All ShipStation Parcel Carriers & Freight Providers) */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-500 mb-1 flex items-center justify-between">
                        <span>Carrier / Freight</span>
                        <span className="text-[10px] font-bold text-slate-400">
                          {totalAccountsCount} total
                        </span>
                      </label>
                      <div className="relative">
                        <select
                          className={selectClass}
                          value={carrierFilterId}
                          onChange={(e) => setCarrierFilterId(e.target.value)}
                        >
                          <option value="all">
                            All Carriers &amp; Freight ({totalAccountsCount})
                          </option>
                          {unifiedParcelCarriers.length > 0 && (
                            <optgroup
                              label={`Parcel Carriers (${unifiedParcelCarriers.length})`}
                            >
                              {unifiedParcelCarriers.map((c) => (
                                <option key={c.shipStationId} value={c.shipStationId}>
                                  {c.isCustomerCarrier ? '★ ' : ''}
                                  {c.accountName}
                                  {c.accountNickname ? ` [${c.accountNickname}]` : ''}
                                  {c.accountNumber ? ` (${c.accountNumber})` : ''}
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {unifiedFreightProviders.length > 0 && (
                            <optgroup
                              label={`Freight / LTL Providers (${unifiedFreightProviders.length})`}
                            >
                              {unifiedFreightProviders.map((fp) => (
                                <option
                                  key={fp.shipStationId}
                                  value={fp.shipStationId}
                                >
                                  {fp.isCustomerCarrier ? '★ ' : ''}
                                  {fp.accountName}
                                  {fp.accountNickname ? ` [${fp.accountNickname}]` : ''}{' '}
                                  ({fp.shipStationId})
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                        <ChevronDown
                          size={14}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                        />
                      </div>
                    </div>

                    {/* Service Class */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-500 mb-1 block">
                        Service Class
                      </label>
                      <div className="relative">
                        <select
                          className={selectClass}
                          value={serviceClass}
                          onChange={(e) => setServiceClass(e.target.value)}
                        >
                          <option value="all">Show All Services</option>
                          <option value="customer">Customer Carriers Only</option>
                          <option value="enabled">COBRA Active Services Only</option>
                          <option value="parcel">Parcel Only</option>
                          <option value="freight">
                            Freight / LTL Only ({freightRatesCount})
                          </option>
                          <option value="ground">Ground / Economy</option>
                          <option value="express">Express / Air / Priority</option>
                        </select>
                        <ChevronDown
                          size={14}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Sticky Sidebar Footer: Browse Rates CTA */}
                <div className="p-4 border-t border-slate-200 bg-white/90 shrink-0 flex justify-end">
                  <button
                    type="submit"
                    disabled={isLoading}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold tracking-wide shadow-sm transition-all active:scale-[0.99] disabled:opacity-60 cursor-pointer"
                  >
                    {isLoading ? (
                      <>
                        <Loader2 size={14} className="animate-spin" /> Calculating...
                      </>
                    ) : (
                      <>
                        <RefreshCw size={13} /> Browse Rates
                      </>
                    )}
                  </button>
                </div>
              </form>

              {/* RIGHT PANEL: Live Rates Feed */}
              <div className="flex-1 flex flex-col min-w-0 bg-white overflow-hidden">
                {/* Sub-Header Controls */}
                <div className="px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3 shrink-0 bg-white">
                  <div className="flex items-center gap-3 min-w-0">
                    <h3 className="text-base font-extrabold text-slate-900">Rates</h3>
                    <button
                      type="button"
                      onClick={() =>
                        meta.carrierErrors?.length > 0 &&
                        setShowErrorsPanel((prev) => !prev)
                      }
                      className={`text-xs font-semibold flex items-center gap-1.5 ${
                        meta.carrierErrors?.length > 0
                          ? 'text-amber-700 hover:text-amber-800 cursor-pointer underline decoration-dotted'
                          : 'text-slate-500 cursor-default'
                      }`}
                      title={
                        meta.carrierErrors?.length > 0
                          ? 'Click to view carrier warnings/errors'
                          : 'ShipStation carriers returning live rates'
                      }
                    >
                      <span>
                        {meta.availableCarriersCount} out of{' '}
                        {Math.max(meta.totalConfiguredCarriers, totalAccountsCount)}{' '}
                        accounts available
                      </span>
                      {meta.carrierErrors?.length > 0 && (
                        <AlertCircle size={13} className="text-amber-500 shrink-0" />
                      )}
                    </button>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="relative w-40 sm:w-44">
                      <Search
                        size={13}
                        className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"
                      />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Filter service / account..."
                        className="w-full pl-8 pr-6 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 outline-none focus:bg-white focus:border-emerald-600 transition-all"
                      />
                      {searchQuery && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery('')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-slate-500">
                        View By:
                      </span>
                      <div className="relative">
                        <select
                          value={viewBy}
                          onChange={(e) => setViewBy(e.target.value)}
                          className="bg-white border border-slate-300 rounded-lg pl-2.5 pr-7 py-1.5 text-xs font-bold text-slate-800 outline-none focus:border-emerald-600 appearance-none cursor-pointer"
                        >
                          <option value="all">All Rates</option>
                          <option value="cheapest">Cheapest First</option>
                          <option value="fastest">Fastest First</option>
                          <option value="by_carrier">By Carrier</option>
                        </select>
                        <ChevronDown
                          size={13}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Expandable Carrier Diagnostics Banner */}
                {showErrorsPanel && meta.carrierErrors?.length > 0 && (
                  <div className="mx-5 mt-3 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1 shrink-0 max-h-32 overflow-y-auto custom-scrollbar">
                    <div className="flex items-center justify-between">
                      <span className="font-extrabold uppercase tracking-wider text-[10px] text-amber-700">
                        Unavailable Carrier / Freight Notices
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowErrorsPanel(false)}
                        className="text-amber-600 hover:text-amber-900"
                      >
                        <X size={13} />
                      </button>
                    </div>
                    {meta.carrierErrors.map((ce, idx) => (
                      <p key={idx} className="text-[11px]">
                        <span className="font-bold">{ce.carrierName}:</span>{' '}
                        {ce.message}
                      </p>
                    ))}
                  </div>
                )}

                {/* Scrollable Rates List */}
                <div className="flex-1 overflow-y-auto custom-scrollbar p-5 space-y-2.5">
                  {isLoading ? (
                    <div className="space-y-2.5">
                      {Array.from({ length: 6 }).map((_, i) => (
                        <div
                          key={i}
                          className="h-[96px] rounded-xl border border-slate-100 bg-slate-50/80 animate-pulse px-4 flex items-center justify-between"
                        >
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-lg bg-slate-200/80" />
                            <div className="space-y-1.5">
                              <div className="h-3.5 w-44 bg-slate-200/80 rounded" />
                              <div className="h-2.5 w-60 bg-slate-200/60 rounded" />
                              <div className="h-2.5 w-36 bg-slate-200/50 rounded" />
                            </div>
                          </div>
                          <div className="h-5 w-16 bg-slate-200/80 rounded" />
                        </div>
                      ))}
                    </div>
                  ) : filteredRates.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-full text-center py-12">
                      <div className="w-14 h-14 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mb-3">
                        <Package size={26} />
                      </div>
                      <p className="text-sm font-extrabold text-slate-700">
                        No Matching Rates Found
                      </p>
                      <p className="text-xs text-slate-500 max-w-sm mt-1">
                        {totalAccountsCount === 0
                          ? 'No connected ShipStation carriers or freight providers were found.'
                          : 'Verify the city, postal code, weight, dimensions, or adjust your filters and click Browse Rates.'}
                      </p>
                      {unifiedFreightProviders.length > 0 && (
                        <button
                          type="button"
                          onClick={handleQuoteAsPallet}
                          className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-extrabold shadow-xs transition-colors cursor-pointer"
                        >
                          <PackageOpen size={14} /> Quote WWE LTL / Freight as 150 lb Pallet
                        </button>
                      )}
                    </div>
                  ) : viewBy === 'by_carrier' ? (
                    <div className="space-y-5">
                      {groupedByCarrier.map((group) => (
                        <div key={group.id} className="space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                            <div className="flex items-center gap-2 min-w-0">
                              <p className="text-[11px] font-black uppercase tracking-wider text-slate-600 truncate">
                                {group.isCustomerCarrier ? '★ ' : ''}
                                {group.name}
                              </p>
                              {group.nickname && (
                                <span className="text-[10px] font-semibold px-1.5 py-0.2 rounded bg-amber-50 border border-amber-200/80 text-amber-800 truncate">
                                  {group.nickname}
                                </span>
                              )}
                              {group.accountNumber && (
                                <span className="text-[10px] font-mono font-bold px-1.5 py-0.2 rounded bg-slate-100 text-slate-500">
                                  {group.accountNumber}
                                </span>
                              )}
                              {group.isFreight && (
                                <span className="text-[9px] font-black uppercase px-1.5 py-0.2 rounded bg-sky-50 text-sky-700 border border-sky-200">
                                  LTL Freight
                                </span>
                              )}
                            </div>
                            <span className="text-[10px] font-bold text-slate-400">
                              {group.rates.length}{' '}
                              {group.rates.length === 1 ? 'service' : 'services'}
                            </span>
                          </div>
                          {group.rates.map((rate) => (
                            <RateCard
                              key={rate.rateId}
                              rate={rate}
                              isSelected={selectedRate?.rateId === rate.rateId}
                              onSelect={setSelectedRate}
                              onDoubleClick={handleConfirmApply}
                              configuredDimsText={configuredDimsText}
                              configuredWeightText={configuredWeightText}
                            />
                          ))}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <>
                      {/* Pinned Highlights (Best Value, Cheapest, Fastest) */}
                      {pinnedHighlights.map(({ key, rate, badges }) => (
                        <RateCard
                          key={`pin-${key}`}
                          rate={rate}
                          badges={badges}
                          isSelected={selectedRate?.rateId === rate.rateId}
                          onSelect={setSelectedRate}
                          onDoubleClick={handleConfirmApply}
                          configuredDimsText={configuredDimsText}
                          configuredWeightText={configuredWeightText}
                        />
                      ))}

                      {pinnedHighlights.length > 0 && regularRates.length > 0 && (
                        <div className="flex items-center gap-2 pt-1 pb-0.5">
                          <div className="h-px flex-1 bg-slate-200/80" />
                          <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                            All Available Services ({regularRates.length})
                          </span>
                          <div className="h-px flex-1 bg-slate-200/80" />
                        </div>
                      )}

                      {regularRates.map((rate) => (
                        <RateCard
                          key={rate.rateId}
                          rate={rate}
                          isSelected={selectedRate?.rateId === rate.rateId}
                          onSelect={setSelectedRate}
                          onDoubleClick={handleConfirmApply}
                          configuredDimsText={configuredDimsText}
                          configuredWeightText={configuredWeightText}
                        />
                      ))}
                    </>
                  )}
                </div>

                {/* Right Sticky Footer */}
                <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50/80 flex flex-wrap items-center justify-between gap-3 shrink-0">
                  <div className="min-w-0 text-xs flex-1">
                    {selectedRate ? (
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                        <span className="font-bold text-slate-600 truncate">
                          {selectedRate.accountName || selectedRate.carrierFriendlyName}
                        </span>
                        {selectedRate.accountNickname && (
                          <>
                            <span className="text-slate-300">•</span>
                            <span className="font-semibold text-amber-800 truncate">
                              {selectedRate.accountNickname}
                            </span>
                          </>
                        )}
                        <span className="text-slate-300">•</span>
                        <span className="font-extrabold text-slate-900 truncate">
                          {selectedRate.serviceName}
                        </span>
                        {selectedRate.serviceCode && (
                          <span className="text-[10px] font-mono font-bold px-1.5 py-0.2 rounded bg-white border border-slate-200 text-slate-600">
                            {selectedRate.serviceCode}
                          </span>
                        )}
                        <span className="text-slate-300">•</span>
                        <span className="font-semibold text-slate-600">
                          {formatDeliveryEstimate(selectedRate)}
                        </span>
                        <span className="text-slate-300">•</span>
                        <span className="font-black text-emerald-700 tabular-nums">
                          ${Number(selectedRate.shipmentCost).toFixed(2)}
                        </span>
                      </div>
                    ) : (
                      <p className="text-slate-500 font-medium">
                        Select a rate to apply it to this order (or double-click a rate).
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={!selectedRate || isLoading}
                    onClick={() => handleConfirmApply(selectedRate)}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-brand-gold text-xs font-black uppercase tracking-wider shadow-sm transition-all active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
                  >
                    <span>Apply Shipping Method</span>
                    <ArrowRight size={14} />
                  </button>
                </div>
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