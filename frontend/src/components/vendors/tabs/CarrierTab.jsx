import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';
import {
  Truck,
  Loader2,
  Settings2,
  Search,
  ToggleRight,
  ToggleLeft,
  X,
  Save,
  Link as LinkIcon,
  PackageOpen,
  Plus,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  Layers,
  Hash,
  ShieldCheck,
  AlertCircle,
  ArrowUpDown,
} from 'lucide-react';
import { toast } from 'sonner';
import { motion, AnimatePresence } from 'framer-motion';

import api from '../../../utils/api';
import {
  fetchCarriers,
  addCarrier,
  updateCarrierConfig,
} from '../../../store/slices/carrierSlice';

// --- FREIGHT SLICE IMPORTS ---
import {
  fetchConfiguredFreightProviders,
  fetchLiveFreightProviders,
  addFreightProvider,
  updateFreightProvider,
} from '../../../store/slices/freightProviderSlice';

// Dynamic branding helper based on ShipStation carrier codes
const getPlatformBranding = (code) => {
  const c = String(code || '').toLowerCase();
  if (c.includes('fedex'))
    return { color: '#7c3aed', bg: '#f3e8ff', border: '#e9d5ff' }; // Purple
  if (c.includes('ups'))
    return { color: '#d97706', bg: '#fffbeb', border: '#fde68a' }; // Amber
  if (c.includes('usps') || c.includes('stamps'))
    return { color: '#2563eb', bg: '#eff6ff', border: '#bfdbfe' }; // Blue
  if (c.includes('dhl'))
    return { color: '#dc2626', bg: '#fef2f2', border: '#fecaca' }; // Red
  if (c.includes('speedship') || c.includes('worldwide'))
    return { color: '#0ea5e9', bg: '#e0f2fe', border: '#bae6fd' }; // Light Blue for Freight
  return { color: '#059669', bg: '#ecfdf5', border: '#a7f3d0' }; // Emerald default
};

const extractErrorMessage = (err, fallback = 'Failed to save carrier configuration.') => {
  if (typeof err === 'string' && err.trim()) return err;
  return (
    err?.response?.data?.message ||
    err?.message ||
    fallback
  );
};

export default function CarrierTab({ division }) {
  const dispatch = useDispatch();

  // Local Configured Standard Carriers from Redux
  const { items: allCarriers = [], status: carrierStatus } = useSelector(
    (state) => state.carriers || {},
  );

  // Freight Providers state
  const {
    items: configuredFreightProviders = [],
    liveProviders: liveFreightProviders = [],
    liveStatus: freightLiveStatus,
  } = useSelector((state) => state.freightProviders || {});

  // Live ShipStation Standard Carriers
  const [ssCarriers, setSsCarriers] = useState([]);
  const [isFetchingSS, setIsFetchingSS] = useState(true);

  // --- UI State ---
  // panelMode: null | 'catalog' (Add Carrier picker) | 'configure' (Edit/Setup carrier & services)
  const [panelMode, setPanelMode] = useState(null);
  const [openedFromCatalog, setOpenedFromCatalog] = useState(false);
  const [catalogTab, setCatalogTab] = useState('parcel'); // 'parcel' | 'freight'
  const [catalogSearch, setCatalogSearch] = useState('');

  const [panelTab, setPanelTab] = useState('settings'); // 'settings' | 'services'
  const [selectedPlatform, setSelectedPlatform] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [serviceSearch, setServiceSearch] = useState('');

  // --- Form State (Strictly mirrors models/Carrier.js) ---
  const [formData, setFormData] = useState({
    _id: null,
    accountName: '',
    orderOfServices: 0,
    isActive: true,
    enabledServices: [],
  });

  // Lock background scroll while slide-over panel is open
  useEffect(() => {
    if (!panelMode) return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [panelMode]);

  // 1. Fetch Local Redux Configs explicitly tied to the current division context
  useEffect(() => {
    if (division?._id) {
      dispatch(fetchCarriers(division._id));
      dispatch(fetchConfiguredFreightProviders(division._id));
    }
  }, [dispatch, division?._id]);

  // 2. Fetch Live ShipStation Data
  useEffect(() => {
    const getShipStationData = async () => {
      try {
        const res = await api.get('/shipstation/carriers');
        setSsCarriers(res.data.data || []);
      } catch (err) {
        toast.error('Failed to load ShipStation carriers. Check API connection.');
      } finally {
        setIsFetchingSS(false);
      }
    };

    getShipStationData();
    dispatch(fetchLiveFreightProviders());
  }, [dispatch]);

  // All local carrier configs belonging to this specific Division (active + disabled)
  const divisionCarriers = useMemo(() => {
    return allCarriers.filter(
      (c) => String(c.division?._id || c.division) === String(division?._id),
    );
  }, [allCarriers, division?._id]);

  // ONLY active carriers for this Division, sorted by model's orderOfServices then carrierType
  const activeDivisionCarriers = useMemo(() => {
    return divisionCarriers
      .filter((c) => c.isActive === true)
      .sort((a, b) => {
        const orderDiff =
          (Number(a.orderOfServices) || 0) - (Number(b.orderOfServices) || 0);
        if (orderDiff !== 0) return orderDiff;
        return String(a.carrierType || '').localeCompare(
          String(b.carrierType || ''),
        );
      });
  }, [divisionCarriers]);

  // All local freight provider configs belonging to this Division
  const divisionFreightProviders = useMemo(() => {
    return configuredFreightProviders.filter(
      (c) => String(c.division?._id || c.division) === String(division?._id),
    );
  }, [configuredFreightProviders, division?._id]);

  // ONLY active freight providers for this Division (rendered on the main tab)
  const activeDivisionFreightProviders = useMemo(() => {
    return divisionFreightProviders.filter((c) => c.isActive === true);
  }, [divisionFreightProviders]);

  // Match a DB carrier doc for a given ShipStation platform.
  // Respects the model's unique { division, carrierType } index by matching shipStationId first, then carrierType.
  const findDivisionCarrierForPlatform = (platform) => {
    if (!platform) return null;
    return (
      divisionCarriers.find(
        (c) => c.shipStationId && String(c.shipStationId) === String(platform.id),
      ) ||
      divisionCarriers.find(
        (c) =>
          String(c.carrierType || '').toLowerCase() ===
          String(platform.code || '').toLowerCase(),
      ) ||
      null
    );
  };

  // Match a live ShipStation platform for a given DB carrier doc
  const findPlatformForDivisionCarrier = (config) =>
    ssCarriers.find(
      (p) =>
        (config.shipStationId &&
          String(p.id) === String(config.shipStationId)) ||
        String(p.code || '').toLowerCase() ===
          String(config.carrierType || '').toLowerCase(),
    );

  // Available ShipStation parcel carriers not currently active as the exact same ShipStation account on this division
  const availableParcelCarriers = useMemo(() => {
    const query = catalogSearch.trim().toLowerCase();
    return ssCarriers
      .map((platform) => {
        const existingDoc = findDivisionCarrierForPlatform(platform);
        const isExactActiveMatch =
          Boolean(existingDoc) &&
          existingDoc.isActive === true &&
          String(existingDoc.shipStationId || '') === String(platform.id || '');
        const replacesActiveSameType =
          Boolean(existingDoc) &&
          existingDoc.isActive === true &&
          String(existingDoc.shipStationId || '') !== String(platform.id || '');

        return {
          platform,
          existingDoc,
          isExactActiveMatch,
          replacesActiveSameType,
        };
      })
      .filter(({ isExactActiveMatch }) => !isExactActiveMatch)
      .filter(({ platform }) => {
        if (!query) return true;
        return (
          String(platform.name || '').toLowerCase().includes(query) ||
          String(platform.code || '').toLowerCase().includes(query) ||
          String(platform.accountNumber || '').toLowerCase().includes(query)
        );
      });
  }, [ssCarriers, divisionCarriers, catalogSearch]);

  // Available ShipStation freight providers not currently active on this division
  const availableFreightProviders = useMemo(() => {
    const query = catalogSearch.trim().toLowerCase();
    return liveFreightProviders
      .map((provider) => {
        const existingConfig = divisionFreightProviders.find(
          (c) => c.shipStationAccountId === provider.freight_provider_account_id,
        );
        return { provider, existingConfig };
      })
      .filter(
        ({ existingConfig }) =>
          !existingConfig || existingConfig.isActive !== true,
      )
      .filter(({ provider }) => {
        if (!query) return true;
        return (
          String(provider.nickname || '').toLowerCase().includes(query) ||
          String(provider.freight_provider_code || '')
            .toLowerCase()
            .includes(query) ||
          String(provider.freight_provider_account_id || '')
            .toLowerCase()
            .includes(query)
        );
      });
  }, [liveFreightProviders, divisionFreightProviders, catalogSearch]);

  // --- Open Add Carrier Catalog ---
  const openAddCatalog = () => {
    setCatalogSearch('');
    setCatalogTab('parcel');
    setSelectedPlatform(null);
    setOpenedFromCatalog(false);
    setPanelMode('catalog');
  };

  // --- Open Configuration Panel for an Existing Active Carrier OR a Newly Picked Platform ---
  const openConfigurePanel = (
    platform,
    existingDoc = null,
    fromCatalog = false,
  ) => {
    const resolvedDoc = existingDoc || findDivisionCarrierForPlatform(platform);
    setSelectedPlatform(platform);
    setOpenedFromCatalog(fromCatalog);

    const ssServices = platform.services || [];
    const savedServices = resolvedDoc?.enabledServices || [];

    // Reconcile live ShipStation services with saved DB service toggles (strictly matching carrierServiceSchema)
    const reconciledServices =
      ssServices.length > 0
        ? ssServices
            .filter((ssSvc) => Boolean(String(ssSvc?.code || '').trim()))
            .map((ssSvc) => {
              const code = String(ssSvc.code).trim();
              const saved = savedServices.find((s) => s.serviceCode === code);
              return {
                serviceCode: code,
                serviceName: String(saved?.serviceName || ssSvc.name || code).trim(),
                isActive: Boolean(saved?.isActive),
              };
            })
        : savedServices
            .filter((s) => Boolean(String(s?.serviceCode || '').trim()))
            .map((s) => ({
              serviceCode: String(s.serviceCode).trim(),
              serviceName: String(s.serviceName || s.serviceCode).trim(),
              isActive: Boolean(s.isActive),
            }));

    const isSwitchingAccount =
      Boolean(resolvedDoc) &&
      String(resolvedDoc.shipStationId || '') !== String(platform.id || '');

    setFormData({
      _id: resolvedDoc?._id || null,
      accountName:
        !isSwitchingAccount && resolvedDoc?.accountName
          ? resolvedDoc.accountName
          : `${division?.divisionName || 'Division'} - ${platform.name}`,
      orderOfServices:
        resolvedDoc?.orderOfServices !== undefined &&
        resolvedDoc?.orderOfServices !== null
          ? Number(resolvedDoc.orderOfServices)
          : 0,
      // Default to active when adding/re-enabling from the Add Carrier catalog
      isActive: fromCatalog ? true : resolvedDoc?.isActive !== false,
      enabledServices: reconciledServices,
    });

    setServiceSearch('');
    setPanelTab(fromCatalog ? 'services' : 'settings');
    setPanelMode('configure');
  };

  const openManageActiveCarrier = (config) => {
    const matchedPlatform = findPlatformForDivisionCarrier(config) || {
      id: config.shipStationId || '',
      code: config.carrierType,
      name: config.accountName || String(config.carrierType || '').toUpperCase(),
      accountNumber: config.accountNumber || '',
      services: (config.enabledServices || []).map((s) => ({
        code: s.serviceCode,
        name: s.serviceName || s.serviceCode,
      })),
    };

    openConfigurePanel(matchedPlatform, config, false);
  };

  const closePanel = () => {
    if (isSubmitting) return;
    setPanelMode(null);
    setSelectedPlatform(null);
    setOpenedFromCatalog(false);
  };

  const handleServiceToggle = (code) => {
    setFormData((prev) => ({
      ...prev,
      enabledServices: prev.enabledServices.map((s) =>
        s.serviceCode === code ? { ...s, isActive: !s.isActive } : s,
      ),
    }));
  };

  const handleBulkServiceToggle = (enableAll) => {
    const query = serviceSearch.trim().toLowerCase();
    setFormData((prev) => ({
      ...prev,
      enabledServices: prev.enabledServices.map((s) => {
        const matchesFilter =
          !query ||
          (s.serviceName || '').toLowerCase().includes(query) ||
          (s.serviceCode || '').toLowerCase().includes(query);
        return matchesFilter ? { ...s, isActive: enableAll } : s;
      }),
    }));
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!division?._id) {
      return toast.error('Missing division context.');
    }
    if (!formData.accountName.trim()) {
      return toast.warning('Missing Data', {
        description: 'Account Display Name is required.',
      });
    }

    const shipStationId = String(selectedPlatform?.id || '').trim();
    const carrierType = String(selectedPlatform?.code || '').trim();

    if (!shipStationId || !carrierType) {
      return toast.error('Selected ShipStation carrier is missing required ID or carrier code.');
    }

    setIsSubmitting(true);

    // Strictly conforms to models/Carrier.js
    const payload = {
      division: division._id,
      shipStationId,
      carrierType,
      accountName: formData.accountName.trim(),
      accountNumber: String(selectedPlatform?.accountNumber || '').trim(),
      orderOfServices: Number.isFinite(Number(formData.orderOfServices))
        ? Number(formData.orderOfServices)
        : 0,
      isActive: Boolean(formData.isActive),
      enabledServices: (formData.enabledServices || [])
        .filter((s) => Boolean(String(s?.serviceCode || '').trim()))
        .map((s) => ({
          serviceCode: String(s.serviceCode).trim(),
          serviceName: String(s.serviceName || s.serviceCode).trim(),
          isActive: Boolean(s.isActive),
        })),
    };

    const saveCarrierAction = async () => {
      if (formData._id) {
        try {
          return await dispatch(
            updateCarrierConfig({ id: formData._id, updatedData: payload }),
          ).unwrap();
        } catch (updateErr) {
          const msg = extractErrorMessage(updateErr, '').toLowerCase();
          // Recover automatically if Redux held a stale/deleted carrier _id
          if (msg.includes('no carrier found') || msg.includes('404')) {
            return await dispatch(addCarrier(payload)).unwrap();
          }
          throw updateErr;
        }
      }
      return await dispatch(addCarrier(payload)).unwrap();
    };

    try {
      const actionPromise = saveCarrierAction();

      toast.promise(actionPromise, {
        loading: 'Saving carrier configuration...',
        success: formData.isActive
          ? `${selectedPlatform.name} integration saved!`
          : `${selectedPlatform.name} disabled for ${division?.divisionName}.`,
        error: (err) => extractErrorMessage(err),
      });

      await actionPromise;
      dispatch(fetchCarriers(division._id));
      setPanelMode(null);
      setSelectedPlatform(null);
      setOpenedFromCatalog(false);
    } catch (error) {
      console.error('Carrier save error:', error);
    } finally {
      setIsSubmitting(false);
    }
  };

  // --- Freight Specific Handler ---
  const handleFreightToggle = async (provider, existingConfig, nextActive) => {
    setIsSubmitting(true);
    try {
      if (existingConfig) {
        const targetState =
          nextActive !== undefined ? nextActive : !existingConfig.isActive;
        await dispatch(
          updateFreightProvider({
            id: existingConfig._id,
            updatedData: { isActive: targetState },
          }),
        ).unwrap();
        toast.success(
          `Freight integration ${targetState ? 'enabled' : 'disabled'}.`,
        );
      } else {
        const payload = {
          division: division._id,
          providerCode: provider.freight_provider_code,
          shipStationAccountId: provider.freight_provider_account_id,
          accountName: provider.nickname || provider.freight_provider_code,
          isActive: true,
        };
        await dispatch(addFreightProvider(payload)).unwrap();
        toast.success('Freight integration added successfully!');
      }
      dispatch(fetchConfiguredFreightProviders(division._id));
    } catch (err) {
      toast.error('Failed to update freight integration.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (
    carrierStatus === 'loading' ||
    isFetchingSS ||
    freightLiveStatus === 'loading'
  ) {
    return (
      <div className="flex flex-col justify-center items-center py-24 px-4 gap-4 text-slate-400">
        <div className="w-14 h-14 rounded-2xl bg-white/80 border border-slate-200/80 shadow-sm flex items-center justify-center">
          <Loader2 className="animate-spin text-brand-gold" size={28} />
        </div>
        <div className="text-center">
          <p className="text-xs font-black uppercase tracking-widest text-slate-600">
            Syncing ShipStation Catalog
          </p>
          <p className="text-[11px] font-medium text-slate-400 mt-1">
            Loading division carriers and available shipping methods...
          </p>
        </div>
      </div>
    );
  }

  const enabledServicesCount = formData.enabledServices.filter(
    (s) => s.isActive,
  ).length;

  const totalEnabledDivisionServices = activeDivisionCarriers.reduce(
    (sum, c) => sum + (c.enabledServices || []).filter((s) => s.isActive).length,
    0,
  );

  const filteredConfigServices = formData.enabledServices.filter(
    (s) =>
      (s.serviceName || '')
        .toLowerCase()
        .includes(serviceSearch.toLowerCase()) ||
      (s.serviceCode || '')
        .toLowerCase()
        .includes(serviceSearch.toLowerCase()),
  );

  const slideOverDrawer = (
    <AnimatePresence>
      {panelMode && (
        <div className="fixed inset-0 z-[9999] flex justify-end overflow-hidden">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm"
            onClick={closePanel}
          />

          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', damping: 28, stiffness: 240 }}
            className="relative w-full sm:max-w-[540px] h-full bg-white sm:rounded-l-3xl shadow-2xl flex flex-col border-l border-slate-200 overflow-hidden"
          >
            {/* --- MODE 1: ADD CARRIER CATALOG --- */}
            {panelMode === 'catalog' && (
              <>
                <div className="p-5 sm:p-6 border-b border-slate-100 bg-white shrink-0">
                  <div className="flex justify-between items-start gap-3">
                    <div className="min-w-0">
                      <h3 className="text-lg font-black text-slate-900 tracking-tight leading-tight">
                        Add Carrier to Division
                      </h3>
                      <p className="text-xs text-slate-500 font-medium mt-1 truncate">
                        Choose a ShipStation account for{' '}
                        <span className="font-bold text-slate-700">
                          {division?.divisionName}
                        </span>
                      </p>
                    </div>
                    <button
                      onClick={closePanel}
                      disabled={isSubmitting}
                      className="text-slate-400 hover:text-slate-700 transition-colors p-2 rounded-xl hover:bg-slate-100 shrink-0"
                      aria-label="Close panel"
                    >
                      <X size={20} />
                    </button>
                  </div>

                  {/* Search Bar */}
                  <div className="relative mt-4">
                    <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                      type="text"
                      placeholder="Search by carrier name, code, or account #..."
                      value={catalogSearch}
                      onChange={(e) => setCatalogSearch(e.target.value)}
                      className="w-full pl-10 pr-9 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-semibold text-slate-900 placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-brand-gold/40 focus:border-brand-gold outline-none transition-all"
                    />
                    {catalogSearch && (
                      <button
                        type="button"
                        onClick={() => setCatalogSearch('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 rounded-lg"
                        aria-label="Clear search"
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>

                  {/* Segmented Catalog Tabs */}
                  <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-xl mt-4">
                    <button
                      type="button"
                      onClick={() => setCatalogTab('parcel')}
                      className={`py-2 px-3 rounded-lg text-[11px] font-black uppercase tracking-wider transition-all ${
                        catalogTab === 'parcel'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-500 hover:text-slate-700'
                      }`}
                    >
                      Parcel ({availableParcelCarriers.length})
                    </button>
                    {liveFreightProviders.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => setCatalogTab('freight')}
                        className={`py-2 px-3 rounded-lg text-[11px] font-black uppercase tracking-wider transition-all ${
                          catalogTab === 'freight'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-500 hover:text-slate-700'
                        }`}
                      >
                        Freight / LTL ({availableFreightProviders.length})
                      </button>
                    ) : (
                      <div className="py-2 px-3 rounded-lg text-[11px] font-black uppercase tracking-wider text-slate-400 text-center opacity-60 cursor-not-allowed">
                        Freight (0)
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto custom-scrollbar p-4 sm:p-6 bg-slate-50/50 space-y-3">
                  {catalogTab === 'parcel' ? (
                    availableParcelCarriers.length === 0 ? (
                      <div className="bg-white border border-slate-200/80 rounded-2xl text-center py-12 px-6 text-slate-400">
                        <Truck
                          size={32}
                          className="mx-auto mb-3 opacity-50"
                        />
                        <p className="text-sm font-black text-slate-700">
                          {ssCarriers.length === 0
                            ? 'No ShipStation carriers found'
                            : catalogSearch
                              ? 'No matching carriers found'
                              : 'All ShipStation carriers are already active'}
                        </p>
                        <p className="text-xs font-medium mt-1 text-slate-500">
                          {ssCarriers.length === 0
                            ? 'Connect carrier accounts in ShipStation first.'
                            : 'Try another search term or manage active carriers from the main tab.'}
                        </p>
                      </div>
                    ) : (
                      availableParcelCarriers.map(
                        ({ platform, existingDoc, replacesActiveSameType }) => {
                          const branding = getPlatformBranding(platform.code);
                          const acctNum =
                            platform.accountNumber || 'Primary Account';
                          const serviceCount = (platform.services || []).length;

                          return (
                            <div
                              key={platform.id}
                              className="bg-white border border-slate-200/90 hover:border-brand-gold/70 hover:shadow-md rounded-2xl p-4 shadow-xs transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3.5"
                            >
                              <div className="flex items-center gap-3.5 min-w-0">
                                <div
                                  className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
                                  style={{
                                    backgroundColor: branding.bg,
                                    color: branding.color,
                                  }}
                                >
                                  <Truck size={20} />
                                </div>
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <p
                                      className="text-sm font-black text-slate-900 truncate"
                                      title={platform.name}
                                    >
                                      {platform.name}
                                    </p>
                                    {replacesActiveSameType ? (
                                      <span className="text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md bg-sky-50 text-sky-700 border border-sky-200">
                                        Switch Account
                                      </span>
                                    ) : existingDoc ? (
                                      <span className="text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200">
                                        Previously Disabled
                                      </span>
                                    ) : null}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1 text-[11px] text-slate-500 font-semibold">
                                    <span className="font-mono text-slate-700 bg-slate-100 px-1.5 py-0.5 rounded text-[10px]">
                                      {acctNum}
                                    </span>
                                    <span>{serviceCount} Services</span>
                                  </div>
                                </div>
                              </div>

                              <button
                                onClick={() =>
                                  openConfigurePanel(
                                    platform,
                                    existingDoc,
                                    true,
                                  )
                                }
                                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-brand-gold text-[10px] font-black uppercase tracking-widest transition-all active:scale-95 shrink-0"
                              >
                                <Plus size={13} />{' '}
                                {replacesActiveSameType
                                  ? 'Switch'
                                  : existingDoc
                                    ? 'Re-Enable'
                                    : 'Select'}
                              </button>
                            </div>
                          );
                        },
                      )
                    )
                  ) : availableFreightProviders.length === 0 ? (
                    <div className="bg-white border border-slate-200/80 rounded-2xl text-center py-12 px-6 text-slate-400">
                      <PackageOpen
                        size={32}
                        className="mx-auto mb-3 opacity-50"
                      />
                      <p className="text-sm font-black text-slate-700">
                        No available freight providers
                      </p>
                      <p className="text-xs font-medium mt-1 text-slate-500">
                        All ShipStation freight accounts are already active for
                        this division.
                      </p>
                    </div>
                  ) : (
                    availableFreightProviders.map(
                      ({ provider, existingConfig }) => {
                        const branding = getPlatformBranding(
                          provider.freight_provider_code,
                        );

                        return (
                          <div
                            key={provider.freight_provider_account_id}
                            className="bg-white border border-slate-200/90 hover:border-brand-gold/70 hover:shadow-md rounded-2xl p-4 shadow-xs transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3.5"
                          >
                            <div className="flex items-center gap-3.5 min-w-0">
                              <div
                                className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
                                style={{
                                  backgroundColor: branding.bg,
                                  color: branding.color,
                                }}
                              >
                                <Truck size={20} />
                              </div>
                              <div className="min-w-0">
                                <p className="text-sm font-black text-slate-900 truncate">
                                  {provider.nickname ||
                                    provider.freight_provider_code}
                                </p>
                                <p className="text-[10px] font-mono font-bold text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded inline-block mt-1 max-w-full truncate">
                                  {provider.freight_provider_account_id}
                                </p>
                              </div>
                            </div>

                            <button
                              onClick={() =>
                                handleFreightToggle(
                                  provider,
                                  existingConfig,
                                  true,
                                )
                              }
                              disabled={isSubmitting}
                              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-brand-gold text-[10px] font-black uppercase tracking-widest transition-all disabled:opacity-50 shrink-0"
                            >
                              {isSubmitting ? (
                                <Loader2 size={13} className="animate-spin" />
                              ) : (
                                <Plus size={13} />
                              )}{' '}
                              Enable
                            </button>
                          </div>
                        );
                      },
                    )
                  )}
                </div>
              </>
            )}

            {/* --- MODE 2: CONFIGURE CARRIER & SERVICES --- */}
            {panelMode === 'configure' && selectedPlatform && (
              <>
                {/* Panel Header */}
                <div className="p-5 sm:p-6 border-b border-slate-100 bg-white shrink-0">
                  <div className="flex justify-between items-start gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      {openedFromCatalog && (
                        <button
                          onClick={() => setPanelMode('catalog')}
                          disabled={isSubmitting}
                          className="p-2 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors shrink-0"
                          title="Back to Carrier Catalog"
                        >
                          <ChevronLeft size={18} />
                        </button>
                      )}
                      <div
                        className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
                        style={{
                          backgroundColor: getPlatformBranding(
                            selectedPlatform.code,
                          ).bg,
                          color: getPlatformBranding(selectedPlatform.code)
                            .color,
                        }}
                      >
                        <Truck size={20} />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-base sm:text-lg font-black text-slate-900 tracking-tight leading-tight truncate">
                          {selectedPlatform.name}
                        </h3>
                        <p className="text-[11px] text-slate-500 font-semibold mt-0.5 truncate">
                          {division?.divisionName} ·{' '}
                          <span className="font-mono text-slate-600">
                            {selectedPlatform.accountNumber || 'Primary'}
                          </span>
                        </p>
                      </div>
                    </div>
                    <button
                      onClick={closePanel}
                      disabled={isSubmitting}
                      className="text-slate-400 hover:text-slate-700 transition-colors p-2 rounded-xl hover:bg-slate-100 shrink-0"
                      aria-label="Close panel"
                    >
                      <X size={20} />
                    </button>
                  </div>

                  {/* Segmented Panel Tabs */}
                  <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-xl mt-4">
                    <button
                      type="button"
                      onClick={() => setPanelTab('settings')}
                      className={`py-2 px-3 rounded-lg text-[11px] font-black uppercase tracking-wider transition-all ${
                        panelTab === 'settings'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-500 hover:text-slate-700'
                      }`}
                    >
                      Configuration
                    </button>
                    <button
                      type="button"
                      onClick={() => setPanelTab('services')}
                      className={`py-2 px-3 rounded-lg text-[11px] font-black uppercase tracking-wider transition-all flex items-center justify-center gap-1.5 ${
                        panelTab === 'services'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-500 hover:text-slate-700'
                      }`}
                    >
                      <span>Services</span>
                      <span
                        className={`px-1.5 py-0.5 rounded-md text-[10px] ${
                          panelTab === 'services'
                            ? 'bg-brand-gold/20 text-slate-900'
                            : 'bg-slate-200/80 text-slate-600'
                        }`}
                      >
                        {enabledServicesCount}
                      </span>
                    </button>
                  </div>
                </div>

                {/* Panel Body */}
                <div className="flex-1 overflow-y-auto custom-scrollbar p-4 sm:p-6 bg-slate-50/50">
                  {/* SETTINGS TAB */}
                  {panelTab === 'settings' && (
                    <div className="space-y-4 animate-in fade-in slide-in-from-right-4 duration-300">
                      <div className="bg-emerald-50/90 border border-emerald-200 text-emerald-800 p-4 rounded-2xl text-xs font-semibold flex items-start gap-3">
                        <ShieldCheck
                          size={20}
                          className="shrink-0 text-emerald-600 mt-0.5"
                        />
                        <div>
                          <p className="font-black text-emerald-900">
                            Managed via ShipStation
                          </p>
                          <p className="mt-0.5 leading-relaxed opacity-90">
                            This account is securely linked through your central
                            ShipStation credentials. No local API keys are
                            required.
                          </p>
                        </div>
                      </div>

                      <div className="bg-white p-5 rounded-2xl border border-slate-200/90 shadow-xs space-y-5">
                        <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-100">
                          <div>
                            <p className="text-sm font-black text-slate-900">
                              Active for Division
                            </p>
                            <p className="text-[11px] text-slate-500 font-medium mt-0.5">
                              {formData.isActive
                                ? `Visible and available for ${division?.divisionName}`
                                : `Hidden from active carriers for ${division?.divisionName}`}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setFormData((p) => ({
                                ...p,
                                isActive: !p.isActive,
                              }))
                            }
                            className="p-1 shrink-0"
                            aria-label="Toggle carrier active status"
                          >
                            {formData.isActive ? (
                              <ToggleRight
                                size={36}
                                className="text-emerald-500"
                              />
                            ) : (
                              <ToggleLeft
                                size={36}
                                className="text-slate-300"
                              />
                            )}
                          </button>
                        </div>

                        <div>
                          <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-1.5 block">
                            Account Display Name
                          </label>
                          <input
                            type="text"
                            required
                            value={formData.accountName}
                            onChange={(e) =>
                              setFormData({
                                ...formData,
                                accountName: e.target.value,
                              })
                            }
                            placeholder="e.g. Corporate - UPS"
                            className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-brand-gold/40 focus:border-brand-gold outline-none transition-all"
                          />
                        </div>

                        <div>
                          <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-1.5 flex items-center gap-1.5">
                            <ArrowUpDown size={11} className="text-brand-gold" />
                            <span>Order of Services (Display Priority)</span>
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="1"
                            value={formData.orderOfServices}
                            onChange={(e) =>
                              setFormData({
                                ...formData,
                                orderOfServices: e.target.value,
                              })
                            }
                            placeholder="0"
                            className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-brand-gold/40 focus:border-brand-gold outline-none transition-all"
                          />
                          <p className="text-[10px] text-slate-400 font-medium mt-1">
                            Lower numbers appear first in carrier and service lists (default: 0).
                          </p>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5 block">
                              ShipStation Account #
                            </label>
                            <div className="w-full px-3.5 py-2.5 bg-slate-100/80 border border-slate-200 rounded-xl text-xs font-bold font-mono text-slate-600 truncate">
                              {selectedPlatform.accountNumber ||
                                'Primary Account'}
                            </div>
                          </div>

                          <div>
                            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5 block">
                              Carrier Code
                            </label>
                            <div className="w-full px-3.5 py-2.5 bg-slate-100/80 border border-slate-200 rounded-xl text-xs font-bold font-mono text-slate-600 uppercase truncate">
                              {selectedPlatform.code || 'N/A'}
                            </div>
                          </div>
                        </div>

                        <div>
                          <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5 block">
                            ShipStation ID
                          </label>
                          <div className="w-full px-3.5 py-2.5 bg-slate-100/80 border border-slate-200 rounded-xl text-xs font-bold font-mono text-slate-600 truncate">
                            {selectedPlatform.id || 'N/A'}
                          </div>
                        </div>

                        {!formData.isActive && (
                          <div className="bg-amber-50 border border-amber-200/80 text-amber-800 px-3.5 py-2.5 rounded-xl text-[11px] font-semibold flex items-center gap-2">
                            <LinkIcon size={14} className="shrink-0" />
                            <span>
                              Saving while inactive removes this card from the
                              active tab. You can re-enable it anytime from Add
                              Carrier.
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* SERVICES TAB */}
                  {panelTab === 'services' && (
                    <div className="space-y-4 animate-in fade-in slide-in-from-right-4 duration-300">
                      {/* Search + Bulk Actions */}
                      <div className="space-y-2.5">
                        <div className="relative">
                          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                          <input
                            type="text"
                            placeholder="Filter services by name or code..."
                            value={serviceSearch}
                            onChange={(e) => setServiceSearch(e.target.value)}
                            className="w-full pl-10 pr-9 py-2.5 bg-white border border-slate-200 rounded-xl text-sm font-semibold text-slate-900 placeholder:text-slate-400 focus:ring-2 focus:ring-brand-gold/40 focus:border-brand-gold outline-none shadow-xs"
                          />
                          {serviceSearch && (
                            <button
                              type="button"
                              onClick={() => setServiceSearch('')}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 rounded-lg"
                              aria-label="Clear service search"
                            >
                              <X size={14} />
                            </button>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-2 px-1">
                          <span className="text-[11px] font-bold text-slate-500">
                            <span className="text-slate-900 font-black">
                              {enabledServicesCount}
                            </span>{' '}
                            of {formData.enabledServices.length} enabled
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleBulkServiceToggle(true)}
                              className="px-3 py-1.5 bg-white border border-slate-200 hover:border-emerald-300 hover:text-emerald-700 hover:bg-emerald-50/50 rounded-lg text-[10px] font-black uppercase tracking-widest text-slate-600 transition-colors"
                            >
                              Enable All
                            </button>
                            <button
                              type="button"
                              onClick={() => handleBulkServiceToggle(false)}
                              className="px-3 py-1.5 bg-white border border-slate-200 hover:border-slate-300 hover:bg-slate-100 rounded-lg text-[10px] font-black uppercase tracking-widest text-slate-500 transition-colors"
                            >
                              Clear
                            </button>
                          </div>
                        </div>
                      </div>

                      {formData.enabledServices.length === 0 ? (
                        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm font-bold text-slate-400">
                          No services provided by this carrier.
                        </div>
                      ) : filteredConfigServices.length === 0 ? (
                        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-xs font-bold text-slate-400">
                          No services match "{serviceSearch}".
                        </div>
                      ) : (
                        <div className="bg-white border border-slate-200/90 rounded-2xl shadow-xs overflow-hidden divide-y divide-slate-100">
                          {filteredConfigServices.map((service) => (
                            <button
                              key={service.serviceCode}
                              type="button"
                              onClick={() =>
                                handleServiceToggle(service.serviceCode)
                              }
                              className={`w-full text-left flex items-center justify-between gap-3 p-3.5 sm:p-4 transition-colors ${
                                service.isActive
                                  ? 'bg-emerald-50/40 hover:bg-emerald-50/70'
                                  : 'hover:bg-slate-50'
                              }`}
                            >
                              <div className="min-w-0">
                                <p
                                  className={`text-sm font-bold truncate ${
                                    service.isActive
                                      ? 'text-slate-900'
                                      : 'text-slate-700'
                                  }`}
                                  title={service.serviceName}
                                >
                                  {service.serviceName}
                                </p>
                                <p className="text-[10px] font-mono text-slate-400 tracking-wider mt-0.5 truncate">
                                  {service.serviceCode}
                                </p>
                              </div>
                              <span className="shrink-0">
                                {service.isActive ? (
                                  <ToggleRight
                                    size={30}
                                    className="text-emerald-500"
                                  />
                                ) : (
                                  <ToggleLeft
                                    size={30}
                                    className="text-slate-300"
                                  />
                                )}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Panel Footer */}
                <div className="p-4 sm:p-6 border-t border-slate-100 bg-white flex items-center gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={closePanel}
                    disabled={isSubmitting}
                    className="px-4 py-3.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 font-black text-xs uppercase tracking-widest transition-colors disabled:opacity-60"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSave}
                    disabled={isSubmitting}
                    className="flex-1 flex items-center justify-center gap-2 bg-slate-900 hover:bg-slate-800 text-brand-gold font-black py-3.5 px-4 rounded-xl transition-all shadow-md active:scale-95 disabled:opacity-70 text-xs uppercase tracking-widest"
                  >
                    {isSubmitting ? (
                      <Loader2 size={16} className="animate-spin" />
                    ) : (
                      <>
                        <Save size={16} />{' '}
                        {openedFromCatalog
                          ? 'Add & Save Carrier'
                          : 'Save Configuration'}
                      </>
                    )}
                  </button>
                </div>
              </>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );

  return (
    <div className="space-y-6 sm:space-y-8 animate-in fade-in duration-300">
      {/* Top Overview & Action Bar */}
      <div className="bg-white/70 backdrop-blur-xl border border-slate-200/80 rounded-3xl p-5 sm:p-6 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-slate-900 text-brand-gold flex items-center justify-center shadow-sm shrink-0">
              <Settings2 size={20} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base sm:text-lg font-black text-slate-900 tracking-tight">
                  Division Carrier Integrations
                </h3>
                <span className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  {activeDivisionCarriers.length +
                    activeDivisionFreightProviders.length}{' '}
                  Active
                </span>
              </div>
              <p className="text-xs text-slate-500 font-medium mt-1 leading-relaxed max-w-xl">
                Manage active parcel carriers, LTL freight accounts, and allowed
                shipping services for{' '}
                <span className="font-bold text-slate-800">
                  {division?.divisionName || 'this division'}
                </span>
                .
              </p>
            </div>
          </div>

          <button
            onClick={openAddCatalog}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 bg-slate-900 hover:bg-slate-800 text-brand-gold px-5 py-3 rounded-2xl text-xs font-black uppercase tracking-widest shadow-md hover:shadow-lg transition-all active:scale-95 shrink-0"
          >
            <Plus size={16} /> Add Carrier
          </button>
        </div>

        {/* Quick Summary Metrics Strip */}
        <div className="grid grid-cols-3 gap-2.5 sm:gap-4 mt-5 pt-5 border-t border-slate-200/70">
          <div className="bg-slate-50/90 border border-slate-200/60 rounded-2xl px-3.5 py-3 flex items-center gap-3 min-w-0">
            <div className="hidden sm:flex w-9 h-9 rounded-xl bg-amber-50 text-amber-600 items-center justify-center shrink-0">
              <Truck size={16} />
            </div>
            <div className="min-w-0">
              <p className="text-[9px] sm:text-[10px] font-black uppercase tracking-widest text-slate-400 truncate">
                Parcel Carriers
              </p>
              <p className="text-lg sm:text-xl font-black text-slate-900 leading-tight mt-0.5">
                {activeDivisionCarriers.length}
              </p>
            </div>
          </div>

          <div className="bg-slate-50/90 border border-slate-200/60 rounded-2xl px-3.5 py-3 flex items-center gap-3 min-w-0">
            <div className="hidden sm:flex w-9 h-9 rounded-xl bg-sky-50 text-sky-600 items-center justify-center shrink-0">
              <PackageOpen size={16} />
            </div>
            <div className="min-w-0">
              <p className="text-[9px] sm:text-[10px] font-black uppercase tracking-widest text-slate-400 truncate">
                Freight / LTL
              </p>
              <p className="text-lg sm:text-xl font-black text-slate-900 leading-tight mt-0.5">
                {activeDivisionFreightProviders.length}
              </p>
            </div>
          </div>

          <div className="bg-slate-50/90 border border-slate-200/60 rounded-2xl px-3.5 py-3 flex items-center gap-3 min-w-0">
            <div className="hidden sm:flex w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 items-center justify-center shrink-0">
              <Layers size={16} />
            </div>
            <div className="min-w-0">
              <p className="text-[9px] sm:text-[10px] font-black uppercase tracking-widest text-slate-400 truncate">
                Active Services
              </p>
              <p className="text-lg sm:text-xl font-black text-slate-900 leading-tight mt-0.5">
                {totalEnabledDivisionServices}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Active Parcel Carriers Section */}
      <div className="space-y-4">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <Truck size={16} className="text-slate-400" />
            <h4 className="text-xs font-black uppercase tracking-widest text-slate-500">
              Active Parcel Carriers
            </h4>
          </div>
          {activeDivisionCarriers.length > 0 && (
            <span className="text-[11px] font-bold text-slate-400">
              {activeDivisionCarriers.length} connected
            </span>
          )}
        </div>

        {activeDivisionCarriers.length === 0 ? (
          <div className="bg-white/75 backdrop-blur-xl border-2 border-dashed border-slate-200 rounded-3xl px-6 py-12 sm:py-16 text-center flex flex-col items-center justify-center gap-4">
            <div className="w-16 h-16 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center shadow-inner">
              <Truck size={30} />
            </div>
            <div className="max-w-sm">
              <h4 className="text-base font-black text-slate-900">
                No Active Carriers Configured
              </h4>
              <p className="text-xs font-medium text-slate-500 mt-1.5 leading-relaxed">
                Connect a ShipStation carrier account and enable shipping
                services for{' '}
                <span className="font-bold text-slate-700">
                  {division?.divisionName}
                </span>{' '}
                to generate live rates and labels.
              </p>
            </div>
            <button
              onClick={openAddCatalog}
              className="mt-1 inline-flex items-center gap-2 bg-slate-900 hover:bg-slate-800 text-brand-gold px-6 py-3 rounded-2xl text-xs font-black uppercase tracking-widest shadow-md transition-all active:scale-95"
            >
              <Plus size={15} /> Add First Carrier
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-5">
            {activeDivisionCarriers.map((config) => {
              const matchedPlatform = findPlatformForDivisionCarrier(config);
              const activeServices = (config.enabledServices || []).filter(
                (s) => s.isActive,
              );
              const branding = getPlatformBranding(config.carrierType);
              const accountNumber =
                config.accountNumber ||
                matchedPlatform?.accountNumber ||
                'Primary Account';

              return (
                <div
                  key={config._id}
                  className="bg-white rounded-3xl p-5 sm:p-6 shadow-sm hover:shadow-lg hover:-translate-y-0.5 transition-all duration-200 relative overflow-hidden group border flex flex-col justify-between"
                  style={{ borderColor: branding.border }}
                >
                  {/* Top Accent Strip */}
                  <div
                    className="absolute top-0 left-0 w-full h-1.5"
                    style={{ backgroundColor: branding.color }}
                  />

                  <div>
                    {/* Card Header */}
                    <div className="flex items-start justify-between gap-3 mb-5 pt-1">
                      <div className="flex items-center gap-3.5 min-w-0">
                        <div
                          className="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 shadow-xs"
                          style={{
                            backgroundColor: branding.bg,
                            color: branding.color,
                          }}
                        >
                          <Truck size={22} />
                        </div>
                        <div className="min-w-0">
                          <h4
                            className="font-black text-slate-900 text-base leading-snug truncate"
                            title={config.accountName}
                          >
                            {config.accountName ||
                              matchedPlatform?.name ||
                              config.carrierType}
                          </h4>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1">
                            <span className="inline-flex items-center gap-1 text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200/70">
                              <CheckCircle2 size={10} /> Active
                            </span>
                            <span className="text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md bg-slate-100 text-slate-500">
                              {String(config.carrierType || '').toUpperCase()}
                            </span>
                            {Number(config.orderOfServices) > 0 && (
                              <span
                                className="text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200/70"
                                title="Display Priority (Order of Services)"
                              >
                                #{config.orderOfServices}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Account & Services Info Grid */}
                    <div className="grid grid-cols-2 gap-2.5 mb-5">
                      <div className="bg-slate-50/90 border border-slate-100 rounded-2xl p-3 min-w-0">
                        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1">
                          <Hash size={10} /> Account #
                        </p>
                        <p
                          className="text-xs font-black font-mono text-slate-800 truncate mt-1"
                          title={accountNumber}
                        >
                          {accountNumber}
                        </p>
                      </div>

                      <div className="bg-slate-50/90 border border-slate-100 rounded-2xl p-3 min-w-0">
                        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1">
                          <Layers size={10} /> Services
                        </p>
                        <p className="text-xs font-black text-slate-800 mt-1">
                          {activeServices.length}{' '}
                          <span className="font-bold text-slate-400">
                            Enabled
                          </span>
                        </p>
                      </div>
                    </div>

                    {/* Enabled Services Preview Pills */}
                    <div className="mb-5 min-h-[30px]">
                      {activeServices.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {activeServices.slice(0, 3).map((svc) => (
                            <span
                              key={svc.serviceCode}
                              className="text-[10px] font-bold text-slate-600 bg-slate-100/90 border border-slate-200/70 px-2.5 py-1 rounded-lg truncate max-w-[180px]"
                              title={svc.serviceName || svc.serviceCode}
                            >
                              {svc.serviceName || svc.serviceCode}
                            </span>
                          ))}
                          {activeServices.length > 3 && (
                            <span className="text-[10px] font-black text-slate-500 bg-white border border-slate-200 px-2.5 py-1 rounded-lg">
                              +{activeServices.length - 3} more
                            </span>
                          )}
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1.5 text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200/80 px-2.5 py-1 rounded-lg">
                          <AlertCircle size={12} /> No services enabled yet
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Card Footer Action */}
                  <button
                    onClick={() => openManageActiveCarrier(config)}
                    className="w-full py-2.5 px-4 rounded-xl bg-slate-50 hover:bg-slate-900 border border-slate-200 hover:border-slate-900 text-slate-700 hover:text-brand-gold text-[11px] font-black uppercase tracking-widest transition-all flex items-center justify-center gap-1.5"
                  >
                    <span>Manage Services</span>
                    <ChevronRight
                      size={14}
                      className="transition-transform group-hover:translate-x-0.5"
                    />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Active Freight & LTL Providers Section */}
      {activeDivisionFreightProviders.length > 0 && (
        <div className="space-y-4 pt-2">
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-2">
              <PackageOpen size={16} className="text-sky-500" />
              <h4 className="text-xs font-black uppercase tracking-widest text-slate-500">
                Active Freight &amp; LTL Providers
              </h4>
            </div>
            <span className="text-[11px] font-bold text-slate-400">
              {activeDivisionFreightProviders.length} active
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-5">
            {activeDivisionFreightProviders.map((config) => {
              const liveMatch = liveFreightProviders.find(
                (p) =>
                  p.freight_provider_account_id === config.shipStationAccountId,
              );
              const branding = getPlatformBranding(config.providerCode);

              return (
                <div
                  key={config._id}
                  className="bg-white rounded-3xl p-5 sm:p-6 shadow-sm hover:shadow-lg hover:-translate-y-0.5 transition-all duration-200 relative overflow-hidden group border flex flex-col justify-between"
                  style={{ borderColor: branding.border }}
                >
                  <div
                    className="absolute top-0 left-0 w-full h-1.5"
                    style={{ backgroundColor: branding.color }}
                  />

                  <div>
                    <div className="flex items-center gap-3.5 mb-5 pt-1">
                      <div
                        className="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0"
                        style={{
                          backgroundColor: branding.bg,
                          color: branding.color,
                        }}
                      >
                        <Truck size={22} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <h4
                          className="font-black text-slate-900 text-base leading-snug truncate"
                          title={config.accountName || config.providerCode}
                        >
                          {config.accountName || config.providerCode}
                        </h4>
                        <div className="flex items-center gap-1.5 mt-1">
                          <span className="inline-flex items-center gap-1 text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200/70">
                            <CheckCircle2 size={10} /> Active Freight
                          </span>
                          <span className="text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md bg-sky-50 text-sky-600">
                            LTL
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="mb-5 bg-slate-50/90 p-3.5 rounded-2xl border border-slate-100 flex justify-between items-center gap-3 text-xs">
                      <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 shrink-0">
                        Account ID
                      </span>
                      <span
                        className="font-black font-mono text-slate-700 truncate text-right"
                        title={config.shipStationAccountId}
                      >
                        {config.shipStationAccountId}
                      </span>
                    </div>
                  </div>

                  <button
                    onClick={() => handleFreightToggle(liveMatch, config, false)}
                    disabled={isSubmitting}
                    className="w-full py-2.5 px-4 rounded-xl bg-slate-50 hover:bg-red-600 border border-slate-200 hover:border-red-600 text-slate-600 hover:text-white text-[11px] font-black uppercase tracking-widest transition-all disabled:opacity-50"
                  >
                    Disable Freight
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Portal Slide-Over Panel to document.body so parent blur/transforms never clip it */}
      {typeof document !== 'undefined'
        ? createPortal(slideOverDrawer, document.body)
        : slideOverDrawer}
    </div>
  );
}