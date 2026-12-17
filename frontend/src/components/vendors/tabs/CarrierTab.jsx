import React, { useState, useEffect, useMemo, useCallback } from 'react';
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
  RefreshCw,
  Building2,
  Calendar,
  FileText,
  KeyRound,
  Unplug,
  Globe,
} from 'lucide-react';
import { toast } from 'sonner';
import { motion, AnimatePresence } from 'framer-motion';

import api from '../../../utils/api';
import {
  fetchCarriers,
  addCarrier,
  updateCarrierConfig,
} from '../../../store/slices/carrierSlice';

// --- FREIGHT & SHIPSTATION SLICE IMPORTS ---
import {
  fetchConfiguredFreightProviders,
  fetchLiveFreightProviders,
  addFreightProvider,
  updateFreightProvider,
} from '../../../store/slices/freightProviderSlice';
import {
  fetchShipStationFreightProviders,
  connectShipStationFreightProvider,
  updateShipStationFreightProviderCredentials,
  disconnectShipStationFreightProvider,
} from '../../../store/slices/shipStationSlice';

const FREIGHT_PROVIDER_LABELS = {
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
  WARD: 'Ward Transport & Logistics',
  AVERITT: 'Averitt Express',
  SOUTHEASTERN: 'Southeastern Freight Lines',
  SEFL: 'Southeastern Freight Lines',
  AAA_COOPER: 'AAA Cooper Transportation',
  PITT_OHIO: 'Pitt Ohio',
  ROADRUNNER: 'Roadrunner Freight',
  CH_ROBINSON: 'C.H. Robinson',
  GLOBALTRANZ: 'GlobalTranz LTL',
  PRIORITY1: 'Priority1 LTL',
  ECHO: 'Echo Global Logistics',
  PROJECT44: 'project44 LTL',
};

const CONNECTABLE_FREIGHT_CODES = [
  { code: 'WWEX', label: 'Worldwide Express (WWE LTL)' },
  { code: 'UNISHIPPERS', label: 'Unishippers LTL' },
  { code: 'ESTES', label: 'Estes Express Lines' },
  { code: 'FEDEX_FREIGHT', label: 'FedEx Freight' },
  { code: 'SAIA', label: 'Saia LTL Freight' },
  { code: 'XPO', label: 'XPO Logistics' },
  { code: 'OLD_DOMINION', label: 'Old Dominion Freight Line' },
  { code: 'ABF', label: 'ABF Freight (ArcBest)' },
  { code: 'R_AND_L', label: 'R+L Carriers' },
  { code: 'TFORCE', label: 'TForce Freight' },
  { code: 'PRIORITY1', label: 'Priority1 LTL' },
  { code: 'GLOBALTRANZ', label: 'GlobalTranz LTL' },
];

const MULTI_CARRIER_3PL_CODES = new Set([
  'WWEX',
  'SPEEDSHIP',
  'WORLDWIDE_EXPRESS',
  'WWE',
  'UNISHIPPERS',
  'PRIORITY1',
  'GLOBALTRANZ',
  'ECHO',
  'CH_ROBINSON',
  'PROJECT44',
]);

// Distinguishes true LTL freight accounts from parcel carriers (e.g. "UPS by Worldwide Express")
const isExplicitFreightAccount = (code = '', name = '') => {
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

const formatFreightProviderName = (code) => {
  if (!code) return 'LTL Freight Provider';
  const upper = String(code).trim().toUpperCase();
  if (FREIGHT_PROVIDER_LABELS[upper]) return FREIGHT_PROVIDER_LABELS[upper];
  return upper
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
};

const normalizeSsAccountId = (id) =>
  String(id || '')
    .trim()
    .replace(/^se-/i, '')
    .toLowerCase();

const ensureSePrefix = (id) => {
  const cleaned = String(id || '').trim();
  if (!cleaned) return '';
  return /^se-/i.test(cleaned) ? cleaned : `se-${cleaned}`;
};

const formatShortDate = (dateValue) => {
  if (!dateValue) return '';
  const d = new Date(dateValue);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
};

// Dynamic branding helper based on ShipStation carrier/provider codes
const getPlatformBranding = (code, isFreight = false) => {
  const c = String(code || '').toLowerCase();
  if (
    c.includes('wwex') ||
    c.includes('speedship') ||
    c.includes('worldwide') ||
    c === 'wwe'
  ) {
    return { color: '#0369a1', bg: '#e0f2fe', border: '#bae6fd' }; // WWE Sky/Navy
  }
  if (c.includes('fedex'))
    return { color: '#7c3aed', bg: '#f3e8ff', border: '#e9d5ff' }; // Purple
  if (c.includes('ups') || c.includes('tforce') || c.includes('estes'))
    return { color: '#d97706', bg: '#fffbeb', border: '#fde68a' }; // Amber
  if (
    c.includes('usps') ||
    c.includes('stamps') ||
    c.includes('saia') ||
    c.includes('abf')
  )
    return { color: '#2563eb', bg: '#eff6ff', border: '#bfdbfe' }; // Blue
  if (
    c.includes('dhl') ||
    c.includes('xpo') ||
    c.includes('r_and_l') ||
    c.includes('rl_')
  )
    return { color: '#dc2626', bg: '#fef2f2', border: '#fecaca' }; // Red
  if (
    isFreight ||
    c.includes('unishippers') ||
    c.includes('priority1') ||
    c.includes('globaltranz')
  )
    return { color: '#0284c7', bg: '#e0f2fe', border: '#bae6fd' }; // Sky Blue for Freight
  return { color: '#059669', bg: '#ecfdf5', border: '#a7f3d0' }; // Emerald default
};

const extractErrorMessage = (err, fallback = 'Failed to save carrier configuration.') => {
  if (typeof err === 'string' && err.trim()) return err;
  return err?.response?.data?.message || err?.message || fallback;
};

export default function CarrierTab({ division }) {
  const dispatch = useDispatch();

  // Local Configured Standard Carriers from Redux
  const { items: allCarriers = [], status: carrierStatus } = useSelector(
    (state) => state.carriers || {},
  );

  // Freight Providers state (from both freightProviderSlice and shipStationSlice)
  const {
    items: configuredFreightProviders = [],
    liveProviders: sliceLiveFreightProviders = [],
    liveStatus: freightLiveStatus,
  } = useSelector((state) => state.freightProviders || {});

  const {
    freightProviders: ssLiveFreightProviders = [],
    freightProvidersStatus: ssFreightStatus,
    freightProviderActionStatus,
  } = useSelector((state) => state.shipstation || {});

  // Live ShipStation Standard Carriers
  const [ssCarriers, setSsCarriers] = useState([]);
  const [isFetchingSS, setIsFetchingSS] = useState(true);
  const [isRefreshingLive, setIsRefreshingLive] = useState(false);

  // --- UI State ---
  // panelMode: null | 'catalog' | 'configure' (parcel) | 'freight-configure' (freight)
  const [panelMode, setPanelMode] = useState(null);
  const [openedFromCatalog, setOpenedFromCatalog] = useState(false);
  const [catalogTab, setCatalogTab] = useState('parcel'); // 'parcel' | 'freight'
  const [catalogSearch, setCatalogSearch] = useState('');

  // Connect new ShipStation Freight Account sub-form state
  const [showConnectFreightForm, setShowConnectFreightForm] = useState(false);
  const [connectFreightData, setConnectFreightData] = useState({
    freight_provider_code: 'WWEX',
    nickname: '',
    username: '',
    password: '',
    account_number: '',
    client_id: '',
    client_secret: '',
  });

  // Update ShipStation Freight Credentials sub-form state
  const [showCredentialsEditor, setShowCredentialsEditor] = useState(false);
  const [credentialsFormData, setCredentialsFormData] = useState({
    username: '',
    password: '',
    account_number: '',
    client_id: '',
    client_secret: '',
  });

  const [panelTab, setPanelTab] = useState('settings'); // 'settings' | 'services'
  const [selectedPlatform, setSelectedPlatform] = useState(null);
  const [selectedFreightProvider, setSelectedFreightProvider] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [serviceSearch, setServiceSearch] = useState('');

  // --- Parcel Form State (Strictly mirrors models/Carrier.js) ---
  const [formData, setFormData] = useState({
    _id: null,
    accountName: '',
    orderOfServices: 0,
    isActive: true,
    enabledServices: [],
  });

  // --- Freight Form State ---
  const [freightFormData, setFreightFormData] = useState({
    _id: null,
    accountName: '',
    isActive: true,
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

  // 2. Fetch ALL Live ShipStation Parcel Carriers & ALL Freight Provider Accounts
  const refreshAllShipStationAccounts = useCallback(
    async ({ force = false, silent = true } = {}) => {
      if (!silent) setIsRefreshingLive(true);
      try {
        const [carriersRes] = await Promise.all([
          api.get(
            '/shipstation/carriers',
            force ? { params: { force: 'true' } } : undefined,
          ),
          dispatch(fetchLiveFreightProviders()),
          dispatch(fetchShipStationFreightProviders({ forceRefresh: force })),
        ]);
        setSsCarriers(carriersRes?.data?.data || []);
        if (!silent) {
          toast.success('Synced live parcel & freight accounts from ShipStation.');
        }
      } catch (err) {
        toast.error('Failed to load ShipStation carriers. Check API connection.');
      } finally {
        setIsFetchingSS(false);
        setIsRefreshingLive(false);
      }
    },
    [dispatch],
  );

  useEffect(() => {
    refreshAllShipStationAccounts({ force: true, silent: true });
  }, [refreshAllShipStationAccounts]);

  // Merge & deduplicate ALL live ShipStation freight providers from both Redux sources + any LTL surfaced in /carriers
  const allLiveFreightProviders = useMemo(() => {
    const byNormId = new Map();

    const ingest = (list) => {
      if (!Array.isArray(list)) return;
      list.forEach((item) => {
        const rawId = String(
          item?.freight_provider_account_id ||
            item?.freightProviderAccountId ||
            item?.id ||
            '',
        ).trim();
        if (!rawId) return;
        const normKey = normalizeSsAccountId(rawId);

        const code = String(
          item?.freight_provider_code ||
            item?.freightProviderCode ||
            item?.provider_code ||
            item?.code ||
            '',
        ).trim();
        const nickname = String(
          item?.nickname || item?.friendly_name || item?.name || '',
        ).trim();

        const existing = byNormId.get(normKey);
        if (!existing) {
          byNormId.set(normKey, {
            ...item,
            freight_provider_account_id: rawId,
            freight_provider_code: code,
            nickname: nickname || formatFreightProviderName(code),
          });
        } else {
          byNormId.set(normKey, {
            ...existing,
            ...item,
            freight_provider_account_id:
              existing.freight_provider_account_id || rawId,
            freight_provider_code: existing.freight_provider_code || code,
            nickname:
              existing.nickname || nickname || formatFreightProviderName(code),
          });
        }
      });
    };

    ingest(ssLiveFreightProviders);
    ingest(sliceLiveFreightProviders);

    ssCarriers.forEach((sc) => {
      if (isExplicitFreightAccount(sc?.code, sc?.name)) {
        ingest([
          {
            freight_provider_account_id: sc.id,
            freight_provider_code: sc.code || 'WWEX',
            nickname: sc.nickname || sc.name,
          },
        ]);
      }
    });

    return Array.from(byNormId.values()).sort((a, b) =>
      String(a.nickname || a.freight_provider_code).localeCompare(
        String(b.nickname || b.freight_provider_code),
      ),
    );
  }, [ssLiveFreightProviders, sliceLiveFreightProviders, ssCarriers]);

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
    return divisionFreightProviders
      .filter((c) => c.isActive === true)
      .sort((a, b) =>
        String(a.accountName || a.providerCode).localeCompare(
          String(b.accountName || b.providerCode),
        ),
      );
  }, [divisionFreightProviders]);

  // Match a DB carrier doc strictly by normalized shipStationId (prevents wrong-account collisions)
  const findDivisionCarrierForPlatform = (platform) => {
    if (!platform) return null;
    const normPlatId = normalizeSsAccountId(platform.id);
    if (!normPlatId) return null;
    return (
      divisionCarriers.find(
        (c) => normalizeSsAccountId(c.shipStationId) === normPlatId,
      ) || null
    );
  };

  // Match a live ShipStation platform strictly by normalized shipStationId first
  const findPlatformForDivisionCarrier = (config) => {
    if (!config) return null;
    const normCfgId = normalizeSsAccountId(config.shipStationId);
    if (normCfgId) {
      const exactById = ssCarriers.find(
        (p) => normalizeSsAccountId(p.id) === normCfgId,
      );
      if (exactById) return exactById;
    }
    return null;
  };

  // Available ShipStation parcel carriers not currently active on this division
  const availableParcelCarriers = useMemo(() => {
    const query = catalogSearch.trim().toLowerCase();
    return ssCarriers
      .filter((platform) => !isExplicitFreightAccount(platform.code, platform.name))
      .map((platform) => {
        const existingDoc = findDivisionCarrierForPlatform(platform);
        const isExactActiveMatch =
          Boolean(existingDoc) && existingDoc.isActive === true;

        return {
          platform,
          existingDoc,
          isExactActiveMatch,
        };
      })
      .filter(({ isExactActiveMatch }) => !isExactActiveMatch)
      .filter(({ platform }) => {
        if (!query) return true;
        return (
          String(platform.name || '').toLowerCase().includes(query) ||
          String(platform.nickname || '').toLowerCase().includes(query) ||
          String(platform.code || '').toLowerCase().includes(query) ||
          String(platform.accountNumber || '').toLowerCase().includes(query) ||
          String(platform.id || '').toLowerCase().includes(query)
        );
      });
  }, [ssCarriers, divisionCarriers, catalogSearch]);

  // Available ShipStation freight providers not currently active on this division
  const availableFreightProviders = useMemo(() => {
    const query = catalogSearch.trim().toLowerCase();
    return allLiveFreightProviders
      .map((provider) => {
        const normProvId = normalizeSsAccountId(
          provider.freight_provider_account_id,
        );
        const existingConfig = divisionFreightProviders.find(
          (c) => normalizeSsAccountId(c.shipStationAccountId) === normProvId,
        );
        return { provider, existingConfig };
      })
      .filter(
        ({ existingConfig }) =>
          !existingConfig || existingConfig.isActive !== true,
      )
      .filter(({ provider }) => {
        if (!query) return true;
        const friendly = formatFreightProviderName(
          provider.freight_provider_code,
        );
        return (
          String(provider.nickname || '').toLowerCase().includes(query) ||
          String(provider.freight_provider_code || '')
            .toLowerCase()
            .includes(query) ||
          friendly.toLowerCase().includes(query) ||
          String(provider.freight_provider_account_id || '')
            .toLowerCase()
            .includes(query)
        );
      });
  }, [allLiveFreightProviders, divisionFreightProviders, catalogSearch]);

  // --- Open Add Carrier Catalog ---
  const openAddCatalog = (initialTab = 'parcel') => {
    setCatalogSearch('');
    setCatalogTab(initialTab);
    setSelectedPlatform(null);
    setSelectedFreightProvider(null);
    setShowConnectFreightForm(false);
    setOpenedFromCatalog(false);
    setPanelMode('catalog');
  };

  // --- Open Configuration Panel for Parcel Carrier ---
  const openConfigurePanel = (
    platform,
    existingDoc = null,
    fromCatalog = false,
  ) => {
    const resolvedDoc = existingDoc || findDivisionCarrierForPlatform(platform);
    setSelectedPlatform(platform);
    setSelectedFreightProvider(null);
    setOpenedFromCatalog(fromCatalog);

    const ssServices = platform.services || [];
    const savedServices = resolvedDoc?.enabledServices || [];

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

    const platformLabel =
      platform.nickname ||
      platform.name ||
      String(platform.code || '').toUpperCase();

    setFormData({
      _id: resolvedDoc?._id || null,
      accountName: resolvedDoc?.accountName
        ? resolvedDoc.accountName
        : `${division?.divisionName || 'Division'} - ${platformLabel}`,
      orderOfServices:
        resolvedDoc?.orderOfServices !== undefined &&
        resolvedDoc?.orderOfServices !== null
          ? Number(resolvedDoc.orderOfServices)
          : 0,
      isActive: fromCatalog ? true : resolvedDoc?.isActive !== false,
      enabledServices: reconciledServices,
    });

    setServiceSearch('');
    setPanelTab(fromCatalog ? 'services' : 'settings');
    setPanelMode('configure');
  };

  const openManageActiveCarrier = (config) => {
    const liveMatch = findPlatformForDivisionCarrier(config);
    const resolvedPlatform = liveMatch
      ? {
          ...liveMatch,
          accountNumber:
            liveMatch.accountNumber || config.accountNumber || '',
          nickname: liveMatch.nickname || config.nickname || '',
        }
      : {
          id: ensureSePrefix(config.shipStationId),
          code: config.carrierType,
          name:
            config.accountName ||
            String(config.carrierType || '').toUpperCase(),
          nickname: config.nickname || '',
          accountNumber: config.accountNumber || '',
          services: (config.enabledServices || []).map((s) => ({
            code: s.serviceCode,
            name: s.serviceName || s.serviceCode,
          })),
        };

    openConfigurePanel(resolvedPlatform, config, false);
  };

  // --- Open Configuration Panel for Freight Provider ---
  const openConfigureFreightPanel = (
    provider,
    existingConfig = null,
    fromCatalog = false,
  ) => {
    const resolvedProvider = provider || {
      freight_provider_account_id: existingConfig?.shipStationAccountId || '',
      freight_provider_code: existingConfig?.providerCode || '',
      nickname:
        existingConfig?.accountName ||
        formatFreightProviderName(existingConfig?.providerCode),
    };

    setSelectedFreightProvider(resolvedProvider);
    setSelectedPlatform(null);
    setOpenedFromCatalog(fromCatalog);
    setShowCredentialsEditor(false);
    setCredentialsFormData({
      username: '',
      password: '',
      account_number: '',
      client_id: '',
      client_secret: '',
    });

    const defaultDisplayName =
      existingConfig?.accountName ||
      resolvedProvider.nickname ||
      formatFreightProviderName(resolvedProvider.freight_provider_code);

    setFreightFormData({
      _id: existingConfig?._id || null,
      accountName: defaultDisplayName,
      isActive: fromCatalog ? true : existingConfig?.isActive !== false,
    });

    setPanelMode('freight-configure');
  };

  const closePanel = () => {
    if (isSubmitting || freightProviderActionStatus === 'loading') return;
    setPanelMode(null);
    setSelectedPlatform(null);
    setSelectedFreightProvider(null);
    setShowConnectFreightForm(false);
    setShowCredentialsEditor(false);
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

    const shipStationId = ensureSePrefix(selectedPlatform?.id);
    const carrierType = String(selectedPlatform?.code || '').trim();

    if (!shipStationId || !carrierType) {
      return toast.error(
        'Selected ShipStation carrier is missing required ID or carrier code.',
      );
    }

    setIsSubmitting(true);

    const payload = {
      division: division._id,
      shipStationId,
      carrierType,
      accountName: formData.accountName.trim(),
      nickname: String(selectedPlatform?.nickname || '').trim(),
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
          ? `${formData.accountName.trim()} integration saved!`
          : `${formData.accountName.trim()} disabled for ${division?.divisionName}.`,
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

  // --- Connect a New Freight Provider Account in ShipStation V2 & Enable for Division ---
  const handleConnectNewFreightAccount = async (e) => {
    e.preventDefault();
    if (!division?._id) return toast.error('Missing division context.');

    const providerCode = String(
      connectFreightData.freight_provider_code || '',
    ).trim();
    if (!providerCode) {
      return toast.warning('Select a freight provider code.');
    }

    const credentials = {};
    if (connectFreightData.username.trim())
      credentials.username = connectFreightData.username.trim();
    if (connectFreightData.password.trim())
      credentials.password = connectFreightData.password.trim();
    if (connectFreightData.account_number.trim())
      credentials.account_number = connectFreightData.account_number.trim();
    if (connectFreightData.client_id.trim())
      credentials.client_id = connectFreightData.client_id.trim();
    if (connectFreightData.client_secret.trim())
      credentials.client_secret = connectFreightData.client_secret.trim();

    if (Object.keys(credentials).length === 0) {
      return toast.warning(
        'Enter at least one credential field (username, password, account #, or client ID).',
      );
    }

    const nickname =
      connectFreightData.nickname.trim() ||
      `${division?.divisionName || 'Division'} - ${formatFreightProviderName(providerCode)}`;

    setIsSubmitting(true);
    try {
      const createdAccount = await dispatch(
        connectShipStationFreightProvider({
          freight_provider_code: providerCode,
          nickname,
          credentials,
        }),
      ).unwrap();

      const newAccountId =
        createdAccount?.freight_provider_account_id ||
        createdAccount?.id ||
        '';

      if (newAccountId) {
        await dispatch(
          addFreightProvider({
            division: division._id,
            providerCode,
            shipStationAccountId: newAccountId,
            accountName: nickname,
            isActive: true,
          }),
        ).unwrap();
      }

      toast.success(
        `${nickname} connected to ShipStation and enabled for ${division?.divisionName}!`,
      );
      await Promise.all([
        dispatch(fetchConfiguredFreightProviders(division._id)),
        refreshAllShipStationAccounts({ force: true, silent: true }),
      ]);
      setShowConnectFreightForm(false);
      setConnectFreightData({
        freight_provider_code: 'WWEX',
        nickname: '',
        username: '',
        password: '',
        account_number: '',
        client_id: '',
        client_secret: '',
      });
      setPanelMode(null);
    } catch (err) {
      toast.error(
        extractErrorMessage(err, 'Failed to connect freight provider account.'),
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  // --- Update ShipStation Freight Credentials ---
  const handleUpdateFreightCredentialsSubmit = async (e) => {
    e.preventDefault();
    const accountId = selectedFreightProvider?.freight_provider_account_id;
    if (!accountId) return toast.error('Missing freight provider account ID.');

    const credentials = {};
    if (credentialsFormData.username.trim())
      credentials.username = credentialsFormData.username.trim();
    if (credentialsFormData.password.trim())
      credentials.password = credentialsFormData.password.trim();
    if (credentialsFormData.account_number.trim())
      credentials.account_number = credentialsFormData.account_number.trim();
    if (credentialsFormData.client_id.trim())
      credentials.client_id = credentialsFormData.client_id.trim();
    if (credentialsFormData.client_secret.trim())
      credentials.client_secret = credentialsFormData.client_secret.trim();

    if (Object.keys(credentials).length === 0) {
      return toast.warning('Enter the updated credential fields first.');
    }

    setIsSubmitting(true);
    try {
      await dispatch(
        updateShipStationFreightProviderCredentials({
          accountId,
          credentials,
        }),
      ).unwrap();
      toast.success('ShipStation freight credentials updated.');
      setShowCredentialsEditor(false);
      setCredentialsFormData({
        username: '',
        password: '',
        account_number: '',
        client_id: '',
        client_secret: '',
      });
    } catch (err) {
      toast.error(
        extractErrorMessage(
          err,
          'Failed to update ShipStation freight credentials.',
        ),
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  // --- Disconnect Freight Account from ShipStation ---
  const handleDisconnectFreightFromShipStation = async () => {
    const accountId = selectedFreightProvider?.freight_provider_account_id;
    if (!accountId) return;

    if (
      !window.confirm(
        `Disconnect ${selectedFreightProvider.nickname || accountId} from ShipStation? This will also disable it on ${division?.divisionName}.`,
      )
    ) {
      return;
    }

    setIsSubmitting(true);
    try {
      await dispatch(disconnectShipStationFreightProvider(accountId)).unwrap();
      if (freightFormData._id) {
        await dispatch(
          updateFreightProvider({
            id: freightFormData._id,
            updatedData: { isActive: false },
          }),
        ).unwrap();
      }
      toast.success('Freight provider account disconnected from ShipStation.');
      await Promise.all([
        dispatch(fetchConfiguredFreightProviders(division._id)),
        refreshAllShipStationAccounts({ force: true, silent: true }),
      ]);
      closePanel();
    } catch (err) {
      toast.error(
        extractErrorMessage(
          err,
          'Failed to disconnect freight provider account.',
        ),
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  // --- Freight Save Handler (from Freight Configure Panel) ---
  const handleSaveFreight = async (e) => {
    e.preventDefault();
    if (!division?._id || !selectedFreightProvider) {
      return toast.error('Missing division or freight provider context.');
    }
    if (!freightFormData.accountName.trim()) {
      return toast.warning('Missing Data', {
        description: 'Account Display Name is required.',
      });
    }

    setIsSubmitting(true);
    try {
      if (freightFormData._id) {
        await dispatch(
          updateFreightProvider({
            id: freightFormData._id,
            updatedData: {
              accountName: freightFormData.accountName.trim(),
              isActive: Boolean(freightFormData.isActive),
            },
          }),
        ).unwrap();
        toast.success(
          freightFormData.isActive
            ? `${freightFormData.accountName.trim()} updated!`
            : `${freightFormData.accountName.trim()} disabled for ${division?.divisionName}.`,
        );
      } else {
        await dispatch(
          addFreightProvider({
            division: division._id,
            providerCode: selectedFreightProvider.freight_provider_code,
            shipStationAccountId:
              selectedFreightProvider.freight_provider_account_id,
            accountName: freightFormData.accountName.trim(),
            isActive: Boolean(freightFormData.isActive),
          }),
        ).unwrap();
        toast.success('Freight integration added successfully!');
      }

      dispatch(fetchConfiguredFreightProviders(division._id));
      setPanelMode(null);
      setSelectedFreightProvider(null);
      setOpenedFromCatalog(false);
    } catch (err) {
      toast.error(
        extractErrorMessage(
          err,
          'Failed to save freight provider configuration.',
        ),
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  // --- Quick Freight Toggle Handler ---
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
          accountName:
            provider.nickname ||
            formatFreightProviderName(provider.freight_provider_code),
          isActive: true,
        };
        await dispatch(addFreightProvider(payload)).unwrap();
        toast.success('Freight integration added successfully!');
      }
      dispatch(fetchConfiguredFreightProviders(division._id));
    } catch (err) {
      toast.error(
        extractErrorMessage(err, 'Failed to update freight integration.'),
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  if (
    carrierStatus === 'loading' ||
    isFetchingSS ||
    (freightLiveStatus === 'loading' &&
      ssFreightStatus === 'loading' &&
      allLiveFreightProviders.length === 0)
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
            Loading division carriers, freight accounts, and shipping methods...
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
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          refreshAllShipStationAccounts({
                            force: true,
                            silent: false,
                          })
                        }
                        disabled={isRefreshingLive || isSubmitting}
                        className="p-2 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors disabled:opacity-50"
                        title="Refresh live accounts from ShipStation"
                      >
                        <RefreshCw
                          size={17}
                          className={
                            isRefreshingLive ? 'animate-spin text-brand-gold' : ''
                          }
                        />
                      </button>
                      <button
                        onClick={closePanel}
                        disabled={isSubmitting}
                        className="text-slate-400 hover:text-slate-700 transition-colors p-2 rounded-xl hover:bg-slate-100"
                        aria-label="Close panel"
                      >
                        <X size={20} />
                      </button>
                    </div>
                  </div>

                  {/* Search Bar */}
                  <div className="relative mt-4">
                    <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                      type="text"
                      placeholder="Search by carrier name, nickname, code, or account #..."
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
                      availableParcelCarriers.map(({ platform, existingDoc }) => {
                        const branding = getPlatformBranding(platform.code);
                        const acctNum =
                          platform.accountNumber || 'Primary Account';
                        const serviceCount = (platform.services || []).length;
                        const hasDistinctNick =
                          platform.nickname &&
                          platform.nickname.toLowerCase() !==
                            String(platform.name || '').toLowerCase();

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
                                    title={platform.nickname || platform.name}
                                  >
                                    {platform.nickname || platform.name}
                                  </p>
                                  {existingDoc && (
                                    <span className="text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200">
                                      Previously Disabled
                                    </span>
                                  )}
                                </div>
                                {hasDistinctNick && (
                                  <p className="text-[11px] font-semibold text-slate-600 truncate mt-0.5">
                                    {platform.name}
                                  </p>
                                )}
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1 text-[11px] text-slate-500 font-semibold">
                                  <span className="font-mono text-slate-700 bg-slate-100 px-1.5 py-0.5 rounded text-[10px]">
                                    Acct: {acctNum}
                                  </span>
                                  <span className="font-mono text-[10px] text-slate-400">
                                    {platform.id}
                                  </span>
                                  <span>• {serviceCount} Services</span>
                                </div>
                              </div>
                            </div>

                            <button
                              onClick={() =>
                                openConfigurePanel(platform, existingDoc, true)
                              }
                              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-brand-gold text-[10px] font-black uppercase tracking-widest transition-all active:scale-95 shrink-0"
                            >
                              <Plus size={13} />{' '}
                              {existingDoc ? 'Re-Enable' : 'Select'}
                            </button>
                          </div>
                        );
                      })
                    )
                  ) : (
                    <>
                      {/* Connect New ShipStation V2 Freight Provider Account Toggle */}
                      <div className="bg-white border border-sky-200/80 rounded-2xl p-3.5 shadow-2xs">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-black text-slate-900">
                              Connect New ShipStation LTL Account
                            </p>
                            <p className="text-[11px] text-slate-500 font-medium">
                              Link WWE LTL (WWEX), Unishippers, or direct LTL carriers via V2 API.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setShowConnectFreightForm((prev) => !prev)
                            }
                            className="px-3 py-1.5 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 text-[10px] font-black uppercase tracking-wider shrink-0 transition-colors"
                          >
                            {showConnectFreightForm ? 'Hide Form' : '+ Connect New'}
                          </button>
                        </div>

                        {showConnectFreightForm && (
                          <form
                            onSubmit={handleConnectNewFreightAccount}
                            className="mt-3.5 pt-3.5 border-t border-slate-100 space-y-3"
                          >
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                              <div>
                                <label className="text-[10px] font-black uppercase tracking-wider text-slate-500 block mb-1">
                                  Freight Provider
                                </label>
                                <select
                                  value={connectFreightData.freight_provider_code}
                                  onChange={(e) =>
                                    setConnectFreightData((p) => ({
                                      ...p,
                                      freight_provider_code: e.target.value,
                                    }))
                                  }
                                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-900 outline-none focus:border-brand-gold"
                                >
                                  {CONNECTABLE_FREIGHT_CODES.map((opt) => (
                                    <option key={opt.code} value={opt.code}>
                                      {opt.label} ({opt.code})
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div>
                                <label className="text-[10px] font-black uppercase tracking-wider text-slate-500 block mb-1">
                                  Account Nickname
                                </label>
                                <input
                                  type="text"
                                  placeholder="e.g. Thomas Dambo - WWE LTL"
                                  value={connectFreightData.nickname}
                                  onChange={(e) =>
                                    setConnectFreightData((p) => ({
                                      ...p,
                                      nickname: e.target.value,
                                    }))
                                  }
                                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-900 outline-none focus:border-brand-gold"
                                />
                              </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                              <input
                                type="text"
                                placeholder="Username / API User"
                                value={connectFreightData.username}
                                onChange={(e) =>
                                  setConnectFreightData((p) => ({
                                    ...p,
                                    username: e.target.value,
                                  }))
                                }
                                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 outline-none focus:border-brand-gold"
                              />
                              <input
                                type="password"
                                placeholder="Password / API Key"
                                value={connectFreightData.password}
                                onChange={(e) =>
                                  setConnectFreightData((p) => ({
                                    ...p,
                                    password: e.target.value,
                                  }))
                                }
                                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 outline-none focus:border-brand-gold"
                              />
                              <input
                                type="text"
                                placeholder="Account Number (optional)"
                                value={connectFreightData.account_number}
                                onChange={(e) =>
                                  setConnectFreightData((p) => ({
                                    ...p,
                                    account_number: e.target.value,
                                  }))
                                }
                                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 outline-none focus:border-brand-gold"
                              />
                              <input
                                type="text"
                                placeholder="Client ID (if OAuth, e.g. WWEX)"
                                value={connectFreightData.client_id}
                                onChange={(e) =>
                                  setConnectFreightData((p) => ({
                                    ...p,
                                    client_id: e.target.value,
                                  }))
                                }
                                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 outline-none focus:border-brand-gold"
                              />
                            </div>

                            <input
                              type="password"
                              placeholder="Client Secret (if OAuth, e.g. WWEX)"
                              value={connectFreightData.client_secret}
                              onChange={(e) =>
                                setConnectFreightData((p) => ({
                                  ...p,
                                  client_secret: e.target.value,
                                }))
                              }
                              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 outline-none focus:border-brand-gold"
                            />

                            <button
                              type="submit"
                              disabled={isSubmitting}
                              className="w-full py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-brand-gold text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-1.5 transition-all disabled:opacity-50"
                            >
                              {isSubmitting ? (
                                <Loader2 size={13} className="animate-spin" />
                              ) : (
                                <Plus size={13} />
                              )}
                              Connect &amp; Enable for Division
                            </button>
                          </form>
                        )}
                      </div>

                      {availableFreightProviders.length === 0 ? (
                        <div className="bg-white border border-slate-200/80 rounded-2xl text-center py-10 px-6 text-slate-400">
                          <PackageOpen
                            size={32}
                            className="mx-auto mb-3 opacity-50"
                          />
                          <p className="text-sm font-black text-slate-700">
                            {allLiveFreightProviders.length === 0
                              ? 'No ShipStation freight accounts found'
                              : catalogSearch
                                ? 'No matching freight providers'
                                : 'All connected freight providers are active'}
                          </p>
                          <p className="text-xs font-medium mt-1 text-slate-500">
                            {allLiveFreightProviders.length === 0
                              ? 'Use "+ Connect New" above or connect LTL accounts in ShipStation, then refresh.'
                              : 'All connected ShipStation LTL accounts are already enabled for this division.'}
                          </p>
                          <button
                            type="button"
                            onClick={() =>
                              refreshAllShipStationAccounts({
                                force: true,
                                silent: false,
                              })
                            }
                            disabled={isRefreshingLive}
                            className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 text-brand-gold text-[10px] font-black uppercase tracking-widest hover:bg-slate-800 transition-all disabled:opacity-50"
                          >
                            <RefreshCw
                              size={12}
                              className={isRefreshingLive ? 'animate-spin' : ''}
                            />
                            Refresh from ShipStation
                          </button>
                        </div>
                      ) : (
                        availableFreightProviders.map(
                          ({ provider, existingConfig }) => {
                            const branding = getPlatformBranding(
                              provider.freight_provider_code,
                              true,
                            );
                            const providerLabel = formatFreightProviderName(
                              provider.freight_provider_code,
                            );
                            const displayTitle =
                              provider.nickname || providerLabel;

                            return (
                              <div
                                key={provider.freight_provider_account_id}
                                className="bg-white border border-slate-200/90 hover:border-brand-gold/70 hover:shadow-md rounded-2xl p-4 shadow-xs transition-all space-y-3"
                              >
                                <div className="flex items-start justify-between gap-3">
                                  <div className="flex items-center gap-3.5 min-w-0">
                                    <div
                                      className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
                                      style={{
                                        backgroundColor: branding.bg,
                                        color: branding.color,
                                      }}
                                    >
                                      <PackageOpen size={20} />
                                    </div>
                                    <div className="min-w-0">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <p
                                          className="text-sm font-black text-slate-900 truncate"
                                          title={displayTitle}
                                        >
                                          {displayTitle}
                                        </p>
                                        {existingConfig && (
                                          <span className="text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200">
                                            Previously Disabled
                                          </span>
                                        )}
                                      </div>
                                      <div className="flex flex-wrap items-center gap-1.5 mt-1">
                                        <span className="text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md bg-sky-50 text-sky-700 border border-sky-200/70">
                                          LTL Freight
                                        </span>
                                        {provider.freight_provider_code && (
                                          <span className="text-[9px] font-mono font-bold uppercase px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                                            {provider.freight_provider_code}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                </div>

                                <div className="grid grid-cols-2 gap-2 bg-slate-50/90 border border-slate-100 rounded-xl p-2.5 text-[11px]">
                                  <div className="min-w-0">
                                    <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">
                                      Carrier / Network
                                    </p>
                                    <p className="font-bold text-slate-700 truncate mt-0.5">
                                      {providerLabel}
                                    </p>
                                  </div>
                                  <div className="min-w-0">
                                    <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">
                                      Account ID
                                    </p>
                                    <p
                                      className="font-mono font-bold text-slate-700 truncate mt-0.5"
                                      title={provider.freight_provider_account_id}
                                    >
                                      {provider.freight_provider_account_id}
                                    </p>
                                  </div>
                                </div>

                                <div className="flex items-center gap-2 pt-0.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openConfigureFreightPanel(
                                        provider,
                                        existingConfig,
                                        true,
                                      )
                                    }
                                    disabled={isSubmitting}
                                    className="flex-1 py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-black uppercase tracking-widest transition-colors disabled:opacity-50"
                                  >
                                    Customize
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleFreightToggle(
                                        provider,
                                        existingConfig,
                                        true,
                                      )
                                    }
                                    disabled={isSubmitting}
                                    className="flex-[1.4] inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-brand-gold text-[10px] font-black uppercase tracking-widest transition-all disabled:opacity-50"
                                  >
                                    {isSubmitting ? (
                                      <Loader2 size={13} className="animate-spin" />
                                    ) : (
                                      <Plus size={13} />
                                    )}{' '}
                                    {existingConfig ? 'Re-Enable' : 'Enable'}
                                  </button>
                                </div>
                              </div>
                            );
                          },
                        )
                      )}
                    </>
                  )}
                </div>
              </>
            )}

            {/* --- MODE 2: CONFIGURE PARCEL CARRIER & SERVICES --- */}
            {panelMode === 'configure' && selectedPlatform && (
              <>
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
                          {formData.accountName ||
                            selectedPlatform.nickname ||
                            selectedPlatform.name}
                        </h3>
                        <p className="text-[11px] text-slate-500 font-semibold mt-0.5 truncate">
                          {division?.divisionName} ·{' '}
                          {selectedPlatform.nickname || selectedPlatform.name}{' '}
                          {selectedPlatform.accountNumber && (
                            <span className="font-mono text-slate-700">
                              ({selectedPlatform.accountNumber})
                            </span>
                          )}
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

                <div className="flex-1 overflow-y-auto custom-scrollbar p-4 sm:p-6 bg-slate-50/50">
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
                              ShipStation Provider
                            </label>
                            <div className="w-full px-3.5 py-2.5 bg-slate-100/80 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 truncate">
                              {selectedPlatform.name || 'N/A'}
                            </div>
                          </div>

                          <div>
                            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5 block">
                              ShipStation Nickname
                            </label>
                            <div className="w-full px-3.5 py-2.5 bg-slate-100/80 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 truncate">
                              {selectedPlatform.nickname || 'None'}
                            </div>
                          </div>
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

                  {panelTab === 'services' && (
                    <div className="space-y-4 animate-in fade-in slide-in-from-right-4 duration-300">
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

            {/* --- MODE 3: CONFIGURE FREIGHT / LTL PROVIDER --- */}
            {panelMode === 'freight-configure' && selectedFreightProvider && (
              <>
                <div className="p-5 sm:p-6 border-b border-slate-100 bg-white shrink-0">
                  <div className="flex justify-between items-start gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      {openedFromCatalog && (
                        <button
                          type="button"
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
                            selectedFreightProvider.freight_provider_code,
                            true,
                          ).bg,
                          color: getPlatformBranding(
                            selectedFreightProvider.freight_provider_code,
                            true,
                          ).color,
                        }}
                      >
                        <PackageOpen size={20} />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-base sm:text-lg font-black text-slate-900 tracking-tight leading-tight truncate">
                          {formatFreightProviderName(
                            selectedFreightProvider.freight_provider_code,
                          )}
                        </h3>
                        <p className="text-[11px] text-slate-500 font-semibold mt-0.5 truncate">
                          {division?.divisionName} · LTL Freight
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={closePanel}
                      disabled={isSubmitting}
                      className="text-slate-400 hover:text-slate-700 transition-colors p-2 rounded-xl hover:bg-slate-100 shrink-0"
                      aria-label="Close panel"
                    >
                      <X size={20} />
                    </button>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto custom-scrollbar p-4 sm:p-6 bg-slate-50/50 space-y-4">
                  <div className="bg-sky-50/90 border border-sky-200 text-sky-900 p-4 rounded-2xl text-xs font-semibold flex items-start gap-3">
                    <ShieldCheck
                      size={20}
                      className="shrink-0 text-sky-600 mt-0.5"
                    />
                    <div>
                      <p className="font-black text-sky-950">
                        ShipStation V2 LTL Freight Account
                      </p>
                      <p className="mt-0.5 leading-relaxed opacity-90">
                        Supports LTL rate quotes, BOL generation, PRO tracking,
                        and palletized shipments for {division?.divisionName}.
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
                          {freightFormData.isActive
                            ? `Available for LTL orders on ${division?.divisionName}`
                            : `Disabled for ${division?.divisionName}`}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setFreightFormData((p) => ({
                            ...p,
                            isActive: !p.isActive,
                          }))
                        }
                        className="p-1 shrink-0"
                        aria-label="Toggle freight active status"
                      >
                        {freightFormData.isActive ? (
                          <ToggleRight size={36} className="text-emerald-500" />
                        ) : (
                          <ToggleLeft size={36} className="text-slate-300" />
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
                        value={freightFormData.accountName}
                        onChange={(e) =>
                          setFreightFormData({
                            ...freightFormData,
                            accountName: e.target.value,
                          })
                        }
                        placeholder="e.g. Worldwide Express (WWE LTL)"
                        className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-brand-gold/40 focus:border-brand-gold outline-none transition-all"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5 block">
                          Provider Code
                        </label>
                        <div className="w-full px-3.5 py-2.5 bg-slate-100/80 border border-slate-200 rounded-xl text-xs font-bold font-mono text-slate-700 uppercase truncate">
                          {selectedFreightProvider.freight_provider_code || 'N/A'}
                        </div>
                      </div>

                      <div>
                        <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5 block">
                          ShipStation Nickname
                        </label>
                        <div className="w-full px-3.5 py-2.5 bg-slate-100/80 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 truncate">
                          {selectedFreightProvider.nickname || 'Default'}
                        </div>
                      </div>
                    </div>

                    <div>
                      <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5 block">
                        ShipStation Freight Account ID
                      </label>
                      <div className="w-full px-3.5 py-2.5 bg-slate-100/80 border border-slate-200 rounded-xl text-xs font-bold font-mono text-slate-700 truncate">
                        {selectedFreightProvider.freight_provider_account_id || 'N/A'}
                      </div>
                    </div>
                  </div>

                  {/* ShipStation V2 Credentials & Account Actions */}
                  {selectedFreightProvider.freight_provider_account_id && (
                    <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-xs space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <KeyRound size={15} className="text-slate-500" />
                          <span className="text-xs font-black text-slate-800">
                            ShipStation V2 Credentials
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setShowCredentialsEditor((prev) => !prev)
                            }
                            disabled={isSubmitting}
                            className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-black uppercase tracking-wider transition-colors"
                          >
                            {showCredentialsEditor
                              ? 'Cancel'
                              : 'Update Credentials'}
                          </button>
                          <button
                            type="button"
                            onClick={handleDisconnectFreightFromShipStation}
                            disabled={isSubmitting}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-[10px] font-black uppercase tracking-wider transition-colors"
                            title="Disconnect this freight provider account from ShipStation"
                          >
                            <Unplug size={11} /> Disconnect
                          </button>
                        </div>
                      </div>

                      {showCredentialsEditor && (
                        <form
                          onSubmit={handleUpdateFreightCredentialsSubmit}
                          className="pt-3 border-t border-slate-100 space-y-2.5"
                        >
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <input
                              type="text"
                              placeholder="Username / API User"
                              value={credentialsFormData.username}
                              onChange={(e) =>
                                setCredentialsFormData((p) => ({
                                  ...p,
                                  username: e.target.value,
                                }))
                              }
                              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 outline-none focus:border-brand-gold"
                            />
                            <input
                              type="password"
                              placeholder="Password / API Key"
                              value={credentialsFormData.password}
                              onChange={(e) =>
                                setCredentialsFormData((p) => ({
                                  ...p,
                                  password: e.target.value,
                                }))
                              }
                              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 outline-none focus:border-brand-gold"
                            />
                            <input
                              type="text"
                              placeholder="Account Number"
                              value={credentialsFormData.account_number}
                              onChange={(e) =>
                                setCredentialsFormData((p) => ({
                                  ...p,
                                  account_number: e.target.value,
                                }))
                              }
                              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 outline-none focus:border-brand-gold"
                            />
                            <input
                              type="text"
                              placeholder="Client ID (OAuth)"
                              value={credentialsFormData.client_id}
                              onChange={(e) =>
                                setCredentialsFormData((p) => ({
                                  ...p,
                                  client_id: e.target.value,
                                }))
                              }
                              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 outline-none focus:border-brand-gold"
                            />
                          </div>
                          <input
                            type="password"
                            placeholder="Client Secret (OAuth)"
                            value={credentialsFormData.client_secret}
                            onChange={(e) =>
                              setCredentialsFormData((p) => ({
                                ...p,
                                client_secret: e.target.value,
                              }))
                            }
                            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 outline-none focus:border-brand-gold"
                          />
                          <button
                            type="submit"
                            disabled={isSubmitting}
                            className="w-full py-2 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-brand-gold text-[10px] font-black uppercase tracking-widest transition-colors disabled:opacity-50"
                          >
                            Save Updated Credentials
                          </button>
                        </form>
                      )}
                    </div>
                  )}
                </div>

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
                    type="button"
                    onClick={handleSaveFreight}
                    disabled={isSubmitting}
                    className="flex-1 flex items-center justify-center gap-2 bg-slate-900 hover:bg-slate-800 text-brand-gold font-black py-3.5 px-4 rounded-xl transition-all shadow-md active:scale-95 disabled:opacity-70 text-xs uppercase tracking-widest"
                  >
                    {isSubmitting ? (
                      <Loader2 size={16} className="animate-spin" />
                    ) : (
                      <>
                        <Save size={16} />{' '}
                        {openedFromCatalog
                          ? 'Enable & Save Freight'
                          : 'Save Freight Config'}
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

          <div className="flex items-center gap-2.5 w-full sm:w-auto shrink-0">
            <button
              type="button"
              onClick={() =>
                refreshAllShipStationAccounts({ force: true, silent: false })
              }
              disabled={isRefreshingLive || isSubmitting}
              className="inline-flex items-center justify-center gap-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 px-4 py-3 rounded-2xl text-xs font-black uppercase tracking-widest shadow-xs transition-all active:scale-95 disabled:opacity-60"
              title="Refresh live parcel & freight providers from ShipStation"
            >
              <RefreshCw
                size={14}
                className={
                  isRefreshingLive ? 'animate-spin text-brand-gold' : ''
                }
              />
              <span className="hidden sm:inline">Sync</span>
            </button>
            <button
              type="button"
              onClick={() => openAddCatalog('parcel')}
              className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 bg-slate-900 hover:bg-slate-800 text-brand-gold px-5 py-3 rounded-2xl text-xs font-black uppercase tracking-widest shadow-md hover:shadow-lg transition-all active:scale-95 shrink-0"
            >
              <Plus size={16} /> Add Carrier
            </button>
          </div>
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
                {allLiveFreightProviders.length > 0 && (
                  <span className="text-xs font-bold text-slate-400 ml-1">
                    / {allLiveFreightProviders.length}
                  </span>
                )}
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
              onClick={() => openAddCatalog('parcel')}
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
                matchedPlatform?.accountNumber ||
                config.accountNumber ||
                'Primary Account';
              const ssNickname =
                matchedPlatform?.nickname || config.nickname || '';
              const showNickname =
                ssNickname &&
                ssNickname.toLowerCase() !==
                  String(config.accountName || '').toLowerCase();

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
                    <div className="flex items-start justify-between gap-3 mb-4 pt-1">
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
                              ssNickname ||
                              matchedPlatform?.name ||
                              config.carrierType}
                          </h4>
                          {showNickname && (
                            <p
                              className="text-[11px] font-semibold text-slate-500 truncate mt-0.5"
                              title={ssNickname}
                            >
                              {ssNickname}
                            </p>
                          )}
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
      {(activeDivisionFreightProviders.length > 0 ||
        availableFreightProviders.length > 0) && (
        <div className="space-y-4 pt-2">
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-2">
              <PackageOpen size={16} className="text-sky-500" />
              <h4 className="text-xs font-black uppercase tracking-widest text-slate-500">
                Active Freight &amp; LTL Providers
              </h4>
            </div>
            <div className="flex items-center gap-3">
              {availableFreightProviders.length > 0 && (
                <button
                  type="button"
                  onClick={() => openAddCatalog('freight')}
                  className="text-[10px] font-black uppercase tracking-widest text-sky-700 hover:text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200/80 px-2.5 py-1 rounded-lg transition-colors inline-flex items-center gap-1"
                >
                  <Plus size={11} /> {availableFreightProviders.length} Available
                </button>
              )}
              <span className="text-[11px] font-bold text-slate-400">
                {activeDivisionFreightProviders.length} active
              </span>
            </div>
          </div>

          {activeDivisionFreightProviders.length === 0 ? (
            <div className="bg-white/75 backdrop-blur-xl border-2 border-dashed border-sky-200/80 rounded-3xl px-6 py-10 text-center flex flex-col items-center justify-center gap-3">
              <div className="w-13 h-13 rounded-2xl bg-sky-50 text-sky-600 flex items-center justify-center">
                <PackageOpen size={26} />
              </div>
              <div className="max-w-md">
                <h4 className="text-sm font-black text-slate-900">
                  {availableFreightProviders.length} LTL Freight{' '}
                  {availableFreightProviders.length === 1
                    ? 'Provider'
                    : 'Providers'}{' '}
                  Available in ShipStation
                </h4>
                <p className="text-xs font-medium text-slate-500 mt-1">
                  Enable an LTL provider account for{' '}
                  <span className="font-bold text-slate-700">
                    {division?.divisionName}
                  </span>{' '}
                  to quote and book palletized freight shipments.
                </p>
              </div>
              <button
                type="button"
                onClick={() => openAddCatalog('freight')}
                className="inline-flex items-center gap-2 bg-slate-900 hover:bg-slate-800 text-brand-gold px-5 py-2.5 rounded-2xl text-xs font-black uppercase tracking-widest shadow-sm transition-all active:scale-95"
              >
                <Plus size={14} /> Browse Freight Providers
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-5">
              {activeDivisionFreightProviders.map((config) => {
                const normConfigId = normalizeSsAccountId(
                  config.shipStationAccountId,
                );
                const liveMatch = allLiveFreightProviders.find(
                  (p) =>
                    normalizeSsAccountId(p.freight_provider_account_id) ===
                    normConfigId,
                );
                const branding = getPlatformBranding(config.providerCode, true);
                const friendlyCarrierName = formatFreightProviderName(
                  config.providerCode,
                );
                const displayName =
                  config.accountName ||
                  liveMatch?.nickname ||
                  friendlyCarrierName;
                const ssNickname = liveMatch?.nickname || '';
                const showDistinctNickname =
                  ssNickname &&
                  ssNickname.toLowerCase() !== displayName.toLowerCase();
                const isVerifiedLive = Boolean(liveMatch);
                const connectedDate = formatShortDate(
                  config.updatedAt || config.createdAt,
                );
                const upperCode = String(config.providerCode || '')
                  .trim()
                  .toUpperCase();
                const isMultiCarrierNetwork =
                  MULTI_CARRIER_3PL_CODES.has(upperCode);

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
                      {/* Card Header */}
                      <div className="flex items-start justify-between gap-3 mb-4 pt-1">
                        <div className="flex items-center gap-3.5 min-w-0">
                          <div
                            className="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 shadow-xs"
                            style={{
                              backgroundColor: branding.bg,
                              color: branding.color,
                            }}
                          >
                            <PackageOpen size={22} />
                          </div>
                          <div className="min-w-0">
                            <h4
                              className="font-black text-slate-900 text-base leading-snug truncate"
                              title={displayName}
                            >
                              {displayName}
                            </h4>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1">
                              <span className="inline-flex items-center gap-1 text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200/70">
                                <CheckCircle2 size={10} /> Active Freight
                              </span>
                              <span className="text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md bg-sky-50 text-sky-700 border border-sky-200/70">
                                LTL
                              </span>
                              {config.providerCode && (
                                <span className="text-[9px] font-mono font-black uppercase tracking-wider px-2 py-0.5 rounded-md bg-slate-100 text-slate-600">
                                  {config.providerCode}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* 2-Column Account & Network Info Grid */}
                      <div className="grid grid-cols-2 gap-2.5 mb-3">
                        <div className="bg-slate-50/90 border border-slate-100 rounded-2xl p-3 min-w-0">
                          <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1">
                            <Hash size={10} /> Account ID
                          </p>
                          <p
                            className="text-xs font-black font-mono text-slate-800 truncate mt-1"
                            title={config.shipStationAccountId}
                          >
                            {config.shipStationAccountId || 'N/A'}
                          </p>
                        </div>

                        <div className="bg-slate-50/90 border border-slate-100 rounded-2xl p-3 min-w-0">
                          <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1">
                            <Building2 size={10} /> Provider
                          </p>
                          <p
                            className="text-xs font-black text-slate-800 truncate mt-1"
                            title={friendlyCarrierName}
                          >
                            {friendlyCarrierName}
                          </p>
                        </div>
                      </div>

                      {/* Extended Metadata Strip */}
                      <div className="bg-slate-50/70 border border-slate-100 rounded-2xl px-3.5 py-2.5 mb-4 space-y-1.5 text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-bold text-slate-400 flex items-center gap-1">
                            <Globe size={10} /> Network Type
                          </span>
                          <span className="font-bold text-slate-700">
                            {isMultiCarrierNetwork
                              ? 'Multi-Carrier LTL Broker'
                              : 'Direct LTL Carrier'}
                          </span>
                        </div>

                        {showDistinctNickname && (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] font-bold text-slate-400">
                              ShipStation Nickname
                            </span>
                            <span
                              className="font-bold text-slate-700 truncate max-w-[170px]"
                              title={ssNickname}
                            >
                              {ssNickname}
                            </span>
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-bold text-slate-400">
                            ShipStation Sync
                          </span>
                          {isVerifiedLive ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-black text-emerald-700">
                              <ShieldCheck size={11} /> Verified Connected
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[10px] font-black text-amber-600">
                              <AlertCircle size={11} /> Local Config Only
                            </span>
                          )}
                        </div>

                        {connectedDate && (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] font-bold text-slate-400 flex items-center gap-1">
                              <Calendar size={10} /> Updated
                            </span>
                            <span className="font-bold text-slate-600">
                              {connectedDate}
                            </span>
                          </div>
                        )}
                      </div>

                      {/* LTL Capability Pills */}
                      <div className="flex flex-wrap gap-1.5 mb-5">
                        <span className="text-[10px] font-bold text-slate-600 bg-slate-100/90 border border-slate-200/70 px-2.5 py-1 rounded-lg">
                          LTL Quotes
                        </span>
                        <span className="text-[10px] font-bold text-slate-600 bg-slate-100/90 border border-slate-200/70 px-2.5 py-1 rounded-lg inline-flex items-center gap-1">
                          <FileText size={10} /> BOL &amp; PRO
                        </span>
                        <span className="text-[10px] font-bold text-slate-600 bg-slate-100/90 border border-slate-200/70 px-2.5 py-1 rounded-lg">
                          Palletized • Class 70
                        </span>
                      </div>
                    </div>

                    {/* Card Footer Actions */}
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          openConfigureFreightPanel(liveMatch, config, false)
                        }
                        disabled={isSubmitting}
                        className="flex-1 py-2.5 px-3.5 rounded-xl bg-slate-50 hover:bg-slate-900 border border-slate-200 hover:border-slate-900 text-slate-700 hover:text-brand-gold text-[11px] font-black uppercase tracking-widest transition-all flex items-center justify-center gap-1.5 disabled:opacity-50"
                      >
                        <span>Configure</span>
                        <ChevronRight size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleFreightToggle(liveMatch, config, false)
                        }
                        disabled={isSubmitting}
                        className="py-2.5 px-3.5 rounded-xl bg-slate-50 hover:bg-red-600 border border-slate-200 hover:border-red-600 text-slate-500 hover:text-white text-[11px] font-black uppercase tracking-widest transition-all disabled:opacity-50"
                        title="Disable freight provider for this division"
                      >
                        Disable
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Portal Slide-Over Panel to document.body so parent blur/transforms never clip it */}
      {typeof document !== 'undefined'
        ? createPortal(slideOverDrawer, document.body)
        : slideOverDrawer}
    </div>
  );
}