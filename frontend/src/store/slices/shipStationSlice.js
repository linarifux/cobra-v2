import { createSlice, createAsyncThunk } from '@reduxjs/toolkit';
import api from '../../utils/api';

export const THOMAS_DAMBO_WOO_STORE_ID = '5008728';

// Stale-While-Revalidate (SWR) freshness windows
const STORE_SHIPMENTS_TTL_MS = 60 * 1000; // 1 min
const SYNC_ORDERS_TTL_MS = 30 * 1000; // 30 sec
const METADATA_TTL_MS = 5 * 60 * 1000; // 5 min

const extractError = (error, fallback = 'ShipStation request failed') =>
  error?.response?.data?.message ||
  error?.response?.data?.error ||
  error?.message ||
  fallback;

const serializeParams = (params = {}) => {
  const entries = Object.entries(params || {})
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
};

const getFreightAccountId = (acct) =>
  String(
    acct?.freight_provider_account_id ||
      acct?.freightProviderAccountId ||
      acct?.id ||
      '',
  );

const getFreightShipmentId = (sh) =>
  String(
    sh?.freight_shipment_id ||
      sh?.freightShipmentId ||
      sh?.shipment_id ||
      sh?.id ||
      '',
  );

// ==========================================
// ASYNC THUNKS — METADATA & LOOKUPS
// ==========================================

export const fetchShipStationWarehouses = createAsyncThunk(
  'shipstation/fetchWarehouses',
  async (arg = {}, { rejectWithValue }) => {
    try {
      const response = await api.get(
        '/shipstation/warehouses',
        arg?.forceRefresh ? { params: { force: 'true' } } : undefined,
      );
      const raw = response.data?.data?.warehouses ?? [];
      return Array.isArray(raw) ? raw : raw?.warehouses || [];
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to fetch warehouses'));
    }
  },
  {
    condition: (arg, { getState }) => {
      if (arg?.forceRefresh) return true;
      const ss = getState().shipstation;
      if (ss?.warehousesStatus === 'loading') return false;
      if (
        ss?.warehouses?.length > 0 &&
        ss?.warehousesFetchedAt &&
        Date.now() - ss.warehousesFetchedAt < METADATA_TTL_MS
      ) {
        return false;
      }
      return true;
    },
  },
);

export const fetchShipStationStores = createAsyncThunk(
  'shipstation/fetchStores',
  async (params = {}, { rejectWithValue }) => {
    try {
      const response = await api.get('/shipstation/stores', { params });
      return response.data?.data?.stores || [];
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to fetch stores'));
    }
  },
);

export const fetchShipStationShipmentsByStore = createAsyncThunk(
  'shipstation/fetchShipmentsByStore',
  async (arg = THOMAS_DAMBO_WOO_STORE_ID, { getState, rejectWithValue }) => {
    try {
      const isPrimitive = typeof arg === 'string' || typeof arg === 'number';
      const storeId = String(
        isPrimitive ? arg : arg?.storeId || THOMAS_DAMBO_WOO_STORE_ID,
      ).trim();
      const params = !isPrimitive && arg?.params ? arg.params : {};
      const forceRefresh = !isPrimitive && Boolean(arg?.forceRefresh);
      const paramsKey = serializeParams(params);

      if (!storeId) {
        return rejectWithValue('Store ID is required.');
      }

      const cached = getState().shipstation?.shipmentsByStoreId?.[storeId];
      const cachedMeta =
        getState().shipstation?.storeShipmentsMetaById?.[storeId];
      const isFresh =
        cachedMeta?.lastFetchedMs &&
        Date.now() - cachedMeta.lastFetchedMs < STORE_SHIPMENTS_TTL_MS;

      if (
        !forceRefresh &&
        isFresh &&
        Array.isArray(cached) &&
        cachedMeta?.paramsKey === paramsKey
      ) {
        return {
          storeId,
          paramsKey,
          shipments: cached,
          pagesFetched: cachedMeta?.pagesFetched || 1,
          fromCache: true,
        };
      }

      const requestParams = forceRefresh ? { ...params, force: true } : params;
      const response = await api.get(
        `/shipstation/stores/${encodeURIComponent(storeId)}/shipments`,
        { params: requestParams },
      );

      const data = response.data?.data || {};
      const shipments = Array.isArray(data.shipments) ? data.shipments : [];

      return {
        storeId: String(data.storeId || storeId),
        paramsKey,
        shipments,
        pagesFetched: Number(data.pagesFetched) || 1,
        fromCache: false,
      };
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to fetch store shipments'),
      );
    }
  },
  {
    condition: (arg, { getState }) => {
      const isPrimitive = typeof arg === 'string' || typeof arg === 'number';
      const forceRefresh = !isPrimitive && Boolean(arg?.forceRefresh);
      if (forceRefresh) return true;
      return getState().shipstation?.storeShipmentsStatus !== 'loading';
    },
  },
);

export const fetchShipStationCarriers = createAsyncThunk(
  'shipstation/fetchCarriers',
  async (arg = {}, { rejectWithValue }) => {
    try {
      const response = await api.get(
        '/shipstation/carriers',
        arg?.forceRefresh ? { params: { force: 'true' } } : undefined,
      );
      return response.data?.data || [];
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to fetch carriers'));
    }
  },
  {
    condition: (arg, { getState }) => {
      if (arg?.forceRefresh) return true;
      const ss = getState().shipstation;
      if (ss?.carriersStatus === 'loading') return false;
      if (
        ss?.carriers?.length > 0 &&
        ss?.carriersFetchedAt &&
        Date.now() - ss.carriersFetchedAt < METADATA_TTL_MS
      ) {
        return false;
      }
      return true;
    },
  },
);

export const fetchShipStationCarrierPackages = createAsyncThunk(
  'shipstation/fetchCarrierPackages',
  async (carrierId, { rejectWithValue }) => {
    try {
      const response = await api.get(
        `/shipstation/carriers/${carrierId}/packages`,
      );
      const raw = response.data?.data;
      const packages = Array.isArray(raw) ? raw : raw?.packages || [];
      return { carrierId, packages };
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to fetch carrier packages'),
      );
    }
  },
);

export const fetchShipStationRateShoppers = createAsyncThunk(
  'shipstation/fetchRateShoppers',
  async (params = {}, { rejectWithValue }) => {
    try {
      const response = await api.get('/shipstation/rate-shoppers', { params });
      return response.data?.data?.rateShoppers || [];
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to fetch rate shoppers'),
      );
    }
  },
);

// ==========================================
// ASYNC THUNKS — V2 FREIGHT (LTL)
// ==========================================

export const fetchShipStationFreightProviders = createAsyncThunk(
  'shipstation/fetchFreightProviders',
  async (arg = {}, { rejectWithValue }) => {
    try {
      const response = await api.get(
        '/shipstation/freight/provider-accounts',
        arg?.forceRefresh ? { params: { force: 'true' } } : undefined,
      );
      return response.data?.data?.providers || [];
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to fetch freight providers'),
      );
    }
  },
  {
    condition: (arg, { getState }) => {
      if (arg?.forceRefresh) return true;
      const ss = getState().shipstation;
      if (ss?.freightProvidersStatus === 'loading') return false;
      if (
        ss?.freightProviders?.length > 0 &&
        ss?.freightProvidersFetchedAt &&
        Date.now() - ss.freightProvidersFetchedAt < METADATA_TTL_MS
      ) {
        return false;
      }
      return true;
    },
  },
);

export const connectShipStationFreightProvider = createAsyncThunk(
  'shipstation/connectFreightProvider',
  async (payload, { rejectWithValue }) => {
    try {
      const response = await api.post(
        '/shipstation/freight/provider-accounts',
        payload,
      );
      return response.data?.data?.providerAccount || null;
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to connect freight provider account'),
      );
    }
  },
);

export const updateShipStationFreightProviderCredentials = createAsyncThunk(
  'shipstation/updateFreightProviderCredentials',
  async ({ accountId, credentials }, { rejectWithValue }) => {
    try {
      if (!accountId) {
        return rejectWithValue('Freight provider account ID is required.');
      }
      const response = await api.put(
        `/shipstation/freight/provider-accounts/${encodeURIComponent(accountId)}/credentials`,
        credentials,
      );
      return {
        accountId: String(accountId),
        providerAccount: response.data?.data?.providerAccount || null,
      };
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to update freight provider credentials'),
      );
    }
  },
);

export const disconnectShipStationFreightProvider = createAsyncThunk(
  'shipstation/disconnectFreightProvider',
  async (accountId, { rejectWithValue }) => {
    try {
      if (!accountId) {
        return rejectWithValue('Freight provider account ID is required.');
      }
      await api.delete(
        `/shipstation/freight/provider-accounts/${encodeURIComponent(accountId)}`,
      );
      return String(accountId);
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to disconnect freight provider account'),
      );
    }
  },
);

export const fetchShipStationFreightQuotes = createAsyncThunk(
  'shipstation/fetchFreightQuotes',
  async (quotePayload, { rejectWithValue }) => {
    try {
      const response = await api.post('/shipstation/freight/quotes', quotePayload);
      return response.data?.data || {};
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to fetch freight quotes'),
      );
    }
  },
);

export const bookShipStationFreightShipment = createAsyncThunk(
  'shipstation/bookFreightShipment',
  async (bookingPayload, { rejectWithValue }) => {
    try {
      const response = await api.post(
        '/shipstation/freight/shipments',
        bookingPayload,
      );
      return response.data?.data || {};
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to book freight shipment'),
      );
    }
  },
);

export const fetchShipStationFreightShipments = createAsyncThunk(
  'shipstation/fetchFreightShipments',
  async (arg = {}, { rejectWithValue }) => {
    try {
      const { forceRefresh = false, ...params } = arg || {};
      const requestParams = forceRefresh ? { ...params, force: 'true' } : params;
      const response = await api.get('/shipstation/freight/shipments', {
        params: requestParams,
      });
      return response.data?.data || {};
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to fetch freight shipments'),
      );
    }
  },
);

export const fetchShipStationFreightShipmentById = createAsyncThunk(
  'shipstation/fetchFreightShipmentById',
  async (arg, { getState, rejectWithValue }) => {
    try {
      const freightShipmentId =
        typeof arg === 'string' ? arg : arg?.freightShipmentId;
      const forceRefresh =
        typeof arg === 'object' ? Boolean(arg?.forceRefresh) : false;

      if (!freightShipmentId) {
        return rejectWithValue('Freight shipment ID is required.');
      }

      const cached =
        getState().shipstation?.freightShipmentsById?.[freightShipmentId];
      if (!forceRefresh && cached) {
        return { freightShipmentId, freightShipment: cached, fromCache: true };
      }

      const response = await api.get(
        `/shipstation/freight/shipments/${encodeURIComponent(freightShipmentId)}`,
      );
      const freightShipment = response.data?.data?.freightShipment || null;
      return { freightShipmentId, freightShipment, fromCache: false };
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to fetch freight shipment details'),
      );
    }
  },
);

export const cancelShipStationFreightShipment = createAsyncThunk(
  'shipstation/cancelFreightShipment',
  async (arg, { rejectWithValue }) => {
    try {
      const isPrimitive = typeof arg === 'string';
      const freightShipmentId = isPrimitive ? arg : arg?.freightShipmentId;
      const orderId = !isPrimitive ? arg?.orderId : undefined;

      if (!freightShipmentId) {
        return rejectWithValue('Freight shipment ID is required.');
      }

      const response = await api.delete(
        `/shipstation/freight/shipments/${encodeURIComponent(freightShipmentId)}`,
        orderId ? { params: { orderId } } : undefined,
      );
      return {
        freightShipmentId: String(freightShipmentId),
        ...(response.data?.data || {}),
      };
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to cancel freight shipment'),
      );
    }
  },
);

export const fetchShipStationFreightShipmentDocuments = createAsyncThunk(
  'shipstation/fetchFreightShipmentDocuments',
  async (arg, { rejectWithValue }) => {
    try {
      const isPrimitive = typeof arg === 'string';
      const freightShipmentId = isPrimitive ? arg : arg?.freightShipmentId;
      const params = !isPrimitive && arg?.params ? arg.params : {};

      if (!freightShipmentId) {
        return rejectWithValue('Freight shipment ID is required.');
      }

      const response = await api.get(
        `/shipstation/freight/shipments/${encodeURIComponent(freightShipmentId)}/documents`,
        { params },
      );
      const data = response.data?.data || {};
      const documents = Array.isArray(data.documents) ? data.documents : [];
      return { freightShipmentId: String(freightShipmentId), documents, raw: data };
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to fetch freight shipment documents'),
      );
    }
  },
);

export const fetchShipStationFreightShipmentTracking = createAsyncThunk(
  'shipstation/fetchFreightShipmentTracking',
  async (freightShipmentId, { rejectWithValue }) => {
    try {
      if (!freightShipmentId) {
        return rejectWithValue('Freight shipment ID is required.');
      }
      const response = await api.get(
        `/shipstation/freight/shipments/${encodeURIComponent(freightShipmentId)}/tracking`,
      );
      return {
        key: String(freightShipmentId),
        tracking: response.data?.data?.tracking || null,
      };
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to fetch freight shipment tracking'),
      );
    }
  },
);

export const fetchShipStationFreightTrackingByNumber = createAsyncThunk(
  'shipstation/fetchFreightTrackingByNumber',
  async (params = {}, { rejectWithValue }) => {
    try {
      const response = await api.get('/shipstation/freight/tracking', {
        params,
      });
      const trackingNumber =
        params.tracking_number || params.trackingNumber || serializeParams(params);
      return {
        key: String(trackingNumber),
        tracking: response.data?.data?.tracking || null,
      };
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to fetch freight tracking by number'),
      );
    }
  },
);

// ==========================================
// ASYNC THUNKS — ORDER SYNC & SHIPMENT LOOKUP
// ==========================================

export const syncShipStationOrders = createAsyncThunk(
  'shipstation/syncOrders',
  async (arg = {}, { rejectWithValue }) => {
    try {
      const force = Boolean(arg?.force);
      const response = await api.post(
        '/shipstation/sync-orders',
        { force },
        force ? { params: { force: 'true' } } : undefined,
      );
      return (
        response.data?.data || {
          checked: 0,
          syncedCount: 0,
          updatedOrders: [],
        }
      );
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to sync ShipStation order statuses'),
      );
    }
  },
  {
    condition: (arg, { getState }) => {
      const ss = getState().shipstation;
      if (ss?.syncOrdersStatus === 'loading') return false;
      if (arg?.force) return true;
      if (
        ss?.lastOrderSyncAt &&
        Date.now() - ss.lastOrderSyncAt < SYNC_ORDERS_TTL_MS
      ) {
        return false;
      }
      return true;
    },
  },
);

export const fetchShipStationShipmentById = createAsyncThunk(
  'shipstation/fetchShipmentById',
  async (arg, { getState, rejectWithValue }) => {
    try {
      const shipmentId = typeof arg === 'string' ? arg : arg?.shipmentId;
      const forceRefresh =
        typeof arg === 'object' ? Boolean(arg?.forceRefresh) : false;

      if (!shipmentId) {
        return rejectWithValue('Shipment ID is required.');
      }

      const cached = getState().shipstation?.shipmentsById?.[shipmentId];
      if (!forceRefresh && cached) {
        return {
          shipmentId,
          shipment: cached,
          synced: false,
          syncedAction: null,
          syncedCancellation: false,
          appliedDivisionTag: null,
          order: null,
          fromCache: true,
        };
      }

      const response = await api.get(
        `/shipstation/shipments/${encodeURIComponent(shipmentId)}`,
      );
      const data = response.data?.data || {};
      const shipment = data.shipment || data || null;

      return {
        shipmentId,
        shipment,
        synced: Boolean(data.synced),
        syncedAction: data.syncedAction || null,
        syncedCancellation: Boolean(data.syncedCancellation),
        appliedDivisionTag: data.appliedDivisionTag || null,
        order: data.order || null,
        fromCache: false,
      };
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to fetch shipment'));
    }
  },
);

// ==========================================
// ASYNC THUNKS — V2 WEBHOOK MANAGEMENT
// ==========================================

export const fetchShipStationWebhooks = createAsyncThunk(
  'shipstation/fetchWebhooks',
  async (_, { rejectWithValue }) => {
    try {
      const response = await api.get('/shipstation/webhooks');
      const raw = response.data?.data?.webhooks ?? [];
      return Array.isArray(raw) ? raw : [];
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to fetch webhooks'));
    }
  },
);

export const registerShipStationWebhook = createAsyncThunk(
  'shipstation/registerWebhook',
  async (
    { url, storeId = Number(THOMAS_DAMBO_WOO_STORE_ID), name },
    { rejectWithValue },
  ) => {
    try {
      const response = await api.post('/shipstation/webhooks/register', {
        url,
        storeId,
        name,
      });
      return response.data?.data?.webhook || null;
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to register ShipStation webhook'),
      );
    }
  },
);

export const deleteShipStationWebhook = createAsyncThunk(
  'shipstation/deleteWebhook',
  async (webhookId, { rejectWithValue }) => {
    try {
      if (!webhookId) {
        return rejectWithValue('Webhook ID is required.');
      }
      await api.delete(
        `/shipstation/webhooks/${encodeURIComponent(webhookId)}`,
      );
      return String(webhookId);
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to delete ShipStation webhook'),
      );
    }
  },
);

// ==========================================
// ASYNC THUNKS — RATES
// ==========================================

export const fetchShipStationLiveRates = createAsyncThunk(
  'shipstation/fetchLiveRates',
  async (ratePayload, { rejectWithValue }) => {
    try {
      const response = await api.post('/shipstation/rates/live', ratePayload);
      return response.data?.data?.rates || [];
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to fetch live rates'));
    }
  },
);

export const fetchShipStationCheckoutRates = createAsyncThunk(
  'shipstation/fetchCheckoutRates',
  async (checkoutPayload, { rejectWithValue }) => {
    try {
      const response = await api.post(
        '/shipstation/checkout/rates',
        checkoutPayload,
      );
      return response.data?.data?.rates || [];
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to fetch checkout rates'),
      );
    }
  },
);

export const fetchShipStationRatesByShipmentId = createAsyncThunk(
  'shipstation/fetchRatesByShipmentId',
  async ({ shipmentId, rateOptions = {} }, { rejectWithValue }) => {
    try {
      const response = await api.post(
        `/shipstation/shipments/${encodeURIComponent(shipmentId)}/get-rates`,
        { rate_options: rateOptions },
      );
      return response.data?.data?.rates || [];
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to fetch shipment rates'),
      );
    }
  },
);

// ==========================================
// ASYNC THUNKS — SHIPMENTS & LABELS
// ==========================================

export const createShipStationShipment = createAsyncThunk(
  'shipstation/createShipment',
  async ({ orderId, fulfillmentData }, { rejectWithValue }) => {
    try {
      const response = await api.post(
        `/shipstation/shipments/${orderId}`,
        fulfillmentData,
      );
      return response.data?.data;
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to create shipment'));
    }
  },
);

export const updateShipStationShipment = createAsyncThunk(
  'shipstation/updateShipment',
  async ({ orderId, fulfillmentData }, { rejectWithValue }) => {
    try {
      const response = await api.put(
        `/shipstation/shipments/${orderId}`,
        fulfillmentData,
      );
      return response.data?.data;
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to update shipment'));
    }
  },
);

export const splitShipStationShipment = createAsyncThunk(
  'shipstation/splitShipment',
  async ({ orderId, shipments }, { rejectWithValue }) => {
    try {
      const response = await api.post(
        `/shipstation/shipments/${encodeURIComponent(orderId)}/split`,
        { shipments },
      );
      return response.data?.data;
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to split shipment'));
    }
  },
);

export const generateShipStationLabel = createAsyncThunk(
  'shipstation/generateLabel',
  async ({ orderId, fulfillmentData }, { rejectWithValue }) => {
    try {
      const response = await api.post(
        `/shipstation/label/${orderId}`,
        fulfillmentData,
      );
      return response.data?.data;
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to generate label'));
    }
  },
);

export const downloadShipStationLabel = createAsyncThunk(
  'shipstation/downloadLabel',
  async (orderId, { rejectWithValue }) => {
    try {
      const response = await api.get(`/shipstation/labels/download/${orderId}`);
      return response.data?.data;
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to download label'));
    }
  },
);

export const voidShipStationLabel = createAsyncThunk(
  'shipstation/voidLabel',
  async (orderId, { rejectWithValue }) => {
    try {
      const response = await api.put(`/shipstation/labels/void/${orderId}`);
      return response.data?.data;
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to void label'));
    }
  },
);

export const cancelShipStationShipment = createAsyncThunk(
  'shipstation/cancelShipment',
  async (orderId, { rejectWithValue }) => {
    try {
      const response = await api.put(
        `/shipstation/shipments/cancel/${orderId}`,
      );
      return response.data?.data;
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to cancel shipment'));
    }
  },
);

// ==========================================
// SLICE DEFINITION
// ==========================================

const initialState = {
  warehouses: [],
  warehousesFetchedAt: 0,
  stores: [],
  webhooks: [],
  carriers: [],
  carriersFetchedAt: 0,
  packagesByCarrierId: {},
  rateShoppers: [],

  // V2 Freight (LTL) State
  freightProviders: [],
  freightProvidersFetchedAt: 0,
  freightQuotes: [],
  freightQuoteResponse: null,
  freightShipments: [],
  freightShipmentsById: {},
  selectedFreightShipment: null,
  freightDocumentsByShipmentId: {},
  freightTrackingByKey: {},
  selectedFreightTracking: null,

  shipmentsById: {},
  shipmentsByStoreId: {},
  storeShipmentsMetaById: {},
  selectedShipment: null,

  rates: [],
  checkoutRates: [],
  lastLabel: null,
  lastOrderSync: null,
  lastOrderSyncAt: 0,

  warehousesStatus: 'idle',
  storesStatus: 'idle',
  webhooksStatus: 'idle',
  webhookActionStatus: 'idle',
  storeShipmentsStatus: 'idle',
  syncOrdersStatus: 'idle',
  carriersStatus: 'idle',
  packagesStatus: 'idle',
  rateShoppersStatus: 'idle',

  freightProvidersStatus: 'idle',
  freightProviderActionStatus: 'idle',
  freightQuotesStatus: 'idle',
  freightShipmentsStatus: 'idle',
  freightShipmentDetailStatus: 'idle',
  freightBookingStatus: 'idle',
  freightDocumentsStatus: 'idle',
  freightTrackingStatus: 'idle',

  shipmentStatus: 'idle',
  ratesStatus: 'idle',
  actionStatus: 'idle',

  error: null,
};

const getWebhookId = (w) => String(w?.webhook_id || w?.webhookId || w?.id || '');

const shipStationSlice = createSlice({
  name: 'shipstation',
  initialState,
  reducers: {
    clearShipStationError: (state) => {
      state.error = null;
    },
    clearSelectedShipment: (state) => {
      state.selectedShipment = null;
    },
    clearShipStationRates: (state) => {
      state.rates = [];
      state.checkoutRates = [];
      state.ratesStatus = 'idle';
    },
    clearLastLabel: (state) => {
      state.lastLabel = null;
    },
    clearShipStationWebhooks: (state) => {
      state.webhooks = [];
      state.webhooksStatus = 'idle';
    },
    clearShipStationFreightQuotes: (state) => {
      state.freightQuotes = [];
      state.freightQuoteResponse = null;
      state.freightQuotesStatus = 'idle';
    },
    clearSelectedFreightShipment: (state) => {
      state.selectedFreightShipment = null;
    },
    clearShipStationFreightTracking: (state) => {
      state.selectedFreightTracking = null;
      state.freightTrackingStatus = 'idle';
    },
    invalidateShipStationFreightCache: (state) => {
      state.freightProvidersFetchedAt = 0;
      state.freightShipmentsById = {};
      state.freightDocumentsByShipmentId = {};
      state.freightTrackingByKey = {};
    },
    clearStoreShipments: (state, action) => {
      const storeId = action.payload ? String(action.payload) : null;
      if (storeId) {
        delete state.shipmentsByStoreId[storeId];
        delete state.storeShipmentsMetaById[storeId];
      } else {
        state.shipmentsByStoreId = {};
        state.storeShipmentsMetaById = {};
        state.storeShipmentsStatus = 'idle';
      }
    },
    invalidateShipStationShipmentCache: (state) => {
      state.shipmentsById = {};
      state.lastOrderSyncAt = 0;
    },
    invalidateShipStationStoreShipmentsCache: (state) => {
      state.shipmentsByStoreId = {};
      state.storeShipmentsMetaById = {};
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchShipStationWarehouses.pending, (state) => {
        state.warehousesStatus = 'loading';
        state.error = null;
      })
      .addCase(fetchShipStationWarehouses.fulfilled, (state, action) => {
        state.warehousesStatus = 'succeeded';
        state.warehouses = action.payload;
        state.warehousesFetchedAt = Date.now();
      })
      .addCase(fetchShipStationWarehouses.rejected, (state, action) => {
        state.warehousesStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(fetchShipStationStores.pending, (state) => {
        state.storesStatus = 'loading';
        state.error = null;
      })
      .addCase(fetchShipStationStores.fulfilled, (state, action) => {
        state.storesStatus = 'succeeded';
        state.stores = action.payload;
      })
      .addCase(fetchShipStationStores.rejected, (state, action) => {
        state.storesStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(fetchShipStationWebhooks.pending, (state) => {
        state.webhooksStatus = 'loading';
        state.error = null;
      })
      .addCase(fetchShipStationWebhooks.fulfilled, (state, action) => {
        state.webhooksStatus = 'succeeded';
        state.webhooks = action.payload;
      })
      .addCase(fetchShipStationWebhooks.rejected, (state, action) => {
        state.webhooksStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(registerShipStationWebhook.pending, (state) => {
        state.webhookActionStatus = 'loading';
        state.error = null;
      })
      .addCase(registerShipStationWebhook.fulfilled, (state, action) => {
        state.webhookActionStatus = 'succeeded';
        const created = action.payload;
        if (created) {
          const createdId = getWebhookId(created);
          const exists = createdId
            ? state.webhooks.some((w) => getWebhookId(w) === createdId)
            : false;
          if (!exists) {
            state.webhooks.push(created);
          }
        }
      })
      .addCase(registerShipStationWebhook.rejected, (state, action) => {
        state.webhookActionStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(deleteShipStationWebhook.pending, (state) => {
        state.webhookActionStatus = 'loading';
        state.error = null;
      })
      .addCase(deleteShipStationWebhook.fulfilled, (state, action) => {
        state.webhookActionStatus = 'succeeded';
        const deletedId = String(action.payload);
        state.webhooks = state.webhooks.filter(
          (w) => getWebhookId(w) !== deletedId,
        );
      })
      .addCase(deleteShipStationWebhook.rejected, (state, action) => {
        state.webhookActionStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(syncShipStationOrders.pending, (state) => {
        state.syncOrdersStatus = 'loading';
      })
      .addCase(syncShipStationOrders.fulfilled, (state, action) => {
        state.syncOrdersStatus = 'succeeded';
        state.lastOrderSync = action.payload;
        state.lastOrderSyncAt = Date.now();
        if ((action.payload?.syncedCount || 0) > 0) {
          state.shipmentsById = {};
        }
      })
      .addCase(syncShipStationOrders.rejected, (state) => {
        state.syncOrdersStatus = 'failed';
      })

      .addCase(fetchShipStationShipmentsByStore.pending, (state, action) => {
        const arg = action.meta.arg;
        const isPrimitive = typeof arg === 'string' || typeof arg === 'number';
        const storeId = String(
          isPrimitive ? arg : arg?.storeId || THOMAS_DAMBO_WOO_STORE_ID,
        ).trim();
        const params = !isPrimitive && arg?.params ? arg.params : {};
        const paramsKey = serializeParams(params);
        const forceRefresh = !isPrimitive && Boolean(arg?.forceRefresh);
        const cachedMeta = state.storeShipmentsMetaById[storeId];
        const isFresh =
          cachedMeta?.lastFetchedMs &&
          Date.now() - cachedMeta.lastFetchedMs < STORE_SHIPMENTS_TTL_MS;

        if (
          forceRefresh ||
          !isFresh ||
          !Array.isArray(state.shipmentsByStoreId[storeId]) ||
          cachedMeta?.paramsKey !== paramsKey
        ) {
          state.storeShipmentsStatus = 'loading';
        }
        state.error = null;
      })
      .addCase(fetchShipStationShipmentsByStore.fulfilled, (state, action) => {
        state.storeShipmentsStatus = 'succeeded';
        const { storeId, paramsKey, shipments, pagesFetched, fromCache } =
          action.payload;

        if (!fromCache) {
          state.shipmentsByStoreId[storeId] = shipments;
          state.storeShipmentsMetaById[storeId] = {
            paramsKey,
            pagesFetched,
            count: shipments.length,
            lastFetchedMs: Date.now(),
            lastFetchedAt: new Date().toISOString(),
          };

          shipments.forEach((s) => {
            const id = s?.shipment_id || s?.shipmentId;
            if (id) state.shipmentsById[id] = s;
          });
        }
      })
      .addCase(fetchShipStationShipmentsByStore.rejected, (state, action) => {
        state.storeShipmentsStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(fetchShipStationCarriers.pending, (state) => {
        state.carriersStatus = 'loading';
        state.error = null;
      })
      .addCase(fetchShipStationCarriers.fulfilled, (state, action) => {
        state.carriersStatus = 'succeeded';
        state.carriers = action.payload;
        state.carriersFetchedAt = Date.now();
      })
      .addCase(fetchShipStationCarriers.rejected, (state, action) => {
        state.carriersStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(fetchShipStationCarrierPackages.pending, (state) => {
        state.packagesStatus = 'loading';
        state.error = null;
      })
      .addCase(fetchShipStationCarrierPackages.fulfilled, (state, action) => {
        state.packagesStatus = 'succeeded';
        const { carrierId, packages } = action.payload;
        state.packagesByCarrierId[carrierId] = packages;
      })
      .addCase(fetchShipStationCarrierPackages.rejected, (state, action) => {
        state.packagesStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(fetchShipStationRateShoppers.pending, (state) => {
        state.rateShoppersStatus = 'loading';
        state.error = null;
      })
      .addCase(fetchShipStationRateShoppers.fulfilled, (state, action) => {
        state.rateShoppersStatus = 'succeeded';
        state.rateShoppers = action.payload;
      })
      .addCase(fetchShipStationRateShoppers.rejected, (state, action) => {
        state.rateShoppersStatus = 'failed';
        state.error = action.payload;
      })

      // --- V2 FREIGHT (LTL) REDUCERS ---
      .addCase(fetchShipStationFreightProviders.pending, (state) => {
        state.freightProvidersStatus = 'loading';
        state.error = null;
      })
      .addCase(fetchShipStationFreightProviders.fulfilled, (state, action) => {
        state.freightProvidersStatus = 'succeeded';
        state.freightProviders = action.payload;
        state.freightProvidersFetchedAt = Date.now();
      })
      .addCase(fetchShipStationFreightProviders.rejected, (state, action) => {
        state.freightProvidersStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(connectShipStationFreightProvider.pending, (state) => {
        state.freightProviderActionStatus = 'loading';
        state.error = null;
      })
      .addCase(connectShipStationFreightProvider.fulfilled, (state, action) => {
        state.freightProviderActionStatus = 'succeeded';
        const created = action.payload;
        if (created) {
          const createdId = getFreightAccountId(created);
          const idx = createdId
            ? state.freightProviders.findIndex(
                (p) => getFreightAccountId(p) === createdId,
              )
            : -1;
          if (idx >= 0) {
            state.freightProviders[idx] = created;
          } else {
            state.freightProviders.push(created);
          }
        }
        state.freightProvidersFetchedAt = 0;
      })
      .addCase(connectShipStationFreightProvider.rejected, (state, action) => {
        state.freightProviderActionStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(updateShipStationFreightProviderCredentials.pending, (state) => {
        state.freightProviderActionStatus = 'loading';
        state.error = null;
      })
      .addCase(
        updateShipStationFreightProviderCredentials.fulfilled,
        (state, action) => {
          state.freightProviderActionStatus = 'succeeded';
          const { accountId, providerAccount } = action.payload || {};
          if (providerAccount) {
            const targetId = getFreightAccountId(providerAccount) || accountId;
            const idx = state.freightProviders.findIndex(
              (p) => getFreightAccountId(p) === targetId,
            );
            if (idx >= 0) {
              state.freightProviders[idx] = {
                ...state.freightProviders[idx],
                ...providerAccount,
              };
            }
          }
          state.freightProvidersFetchedAt = 0;
        },
      )
      .addCase(
        updateShipStationFreightProviderCredentials.rejected,
        (state, action) => {
          state.freightProviderActionStatus = 'failed';
          state.error = action.payload;
        },
      )

      .addCase(disconnectShipStationFreightProvider.pending, (state) => {
        state.freightProviderActionStatus = 'loading';
        state.error = null;
      })
      .addCase(
        disconnectShipStationFreightProvider.fulfilled,
        (state, action) => {
          state.freightProviderActionStatus = 'succeeded';
          const removedId = String(action.payload);
          state.freightProviders = state.freightProviders.filter(
            (p) => getFreightAccountId(p) !== removedId,
          );
          state.freightProvidersFetchedAt = 0;
        },
      )
      .addCase(
        disconnectShipStationFreightProvider.rejected,
        (state, action) => {
          state.freightProviderActionStatus = 'failed';
          state.error = action.payload;
        },
      )

      .addCase(fetchShipStationFreightQuotes.pending, (state) => {
        state.freightQuotesStatus = 'loading';
        state.error = null;
      })
      .addCase(fetchShipStationFreightQuotes.fulfilled, (state, action) => {
        state.freightQuotesStatus = 'succeeded';
        const data = action.payload || {};
        state.freightQuoteResponse = data;
        state.freightQuotes =
          data.quotes || data.offers || data.rates || [];
      })
      .addCase(fetchShipStationFreightQuotes.rejected, (state, action) => {
        state.freightQuotesStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(bookShipStationFreightShipment.pending, (state) => {
        state.freightBookingStatus = 'loading';
        state.error = null;
      })
      .addCase(bookShipStationFreightShipment.fulfilled, (state, action) => {
        state.freightBookingStatus = 'succeeded';
        const booked = action.payload?.freightShipment || null;
        if (booked) {
          const id = getFreightShipmentId(booked);
          state.selectedFreightShipment = booked;
          if (id) {
            state.freightShipmentsById[id] = booked;
            const idx = state.freightShipments.findIndex(
              (s) => getFreightShipmentId(s) === id,
            );
            if (idx >= 0) {
              state.freightShipments[idx] = booked;
            } else {
              state.freightShipments.unshift(booked);
            }
          }
        }
        state.lastOrderSyncAt = 0;
      })
      .addCase(bookShipStationFreightShipment.rejected, (state, action) => {
        state.freightBookingStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(fetchShipStationFreightShipments.pending, (state) => {
        state.freightShipmentsStatus = 'loading';
        state.error = null;
      })
      .addCase(fetchShipStationFreightShipments.fulfilled, (state, action) => {
        state.freightShipmentsStatus = 'succeeded';
        const data = action.payload || {};
        const list = Array.isArray(data.freight_shipments)
          ? data.freight_shipments
          : Array.isArray(data.shipments)
            ? data.shipments
            : [];
        state.freightShipments = list;
        list.forEach((s) => {
          const id = getFreightShipmentId(s);
          if (id) state.freightShipmentsById[id] = s;
        });
      })
      .addCase(fetchShipStationFreightShipments.rejected, (state, action) => {
        state.freightShipmentsStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(fetchShipStationFreightShipmentById.pending, (state, action) => {
        const arg = action.meta.arg;
        const id = typeof arg === 'string' ? arg : arg?.freightShipmentId;
        const forceRefresh =
          typeof arg === 'object' && Boolean(arg?.forceRefresh);
        if (forceRefresh || !state.freightShipmentsById[id]) {
          state.freightShipmentDetailStatus = 'loading';
        }
        state.error = null;
      })
      .addCase(
        fetchShipStationFreightShipmentById.fulfilled,
        (state, action) => {
          state.freightShipmentDetailStatus = 'succeeded';
          const { freightShipmentId, freightShipment } = action.payload;
          state.selectedFreightShipment = freightShipment;
          if (freightShipmentId && freightShipment) {
            state.freightShipmentsById[freightShipmentId] = freightShipment;
          }
        },
      )
      .addCase(
        fetchShipStationFreightShipmentById.rejected,
        (state, action) => {
          state.freightShipmentDetailStatus = 'failed';
          state.error = action.payload;
        },
      )

      .addCase(cancelShipStationFreightShipment.pending, (state) => {
        state.freightBookingStatus = 'loading';
        state.error = null;
      })
      .addCase(cancelShipStationFreightShipment.fulfilled, (state, action) => {
        state.freightBookingStatus = 'succeeded';
        const cancelledId = String(action.payload?.freightShipmentId || '');
        if (cancelledId) {
          delete state.freightShipmentsById[cancelledId];
          state.freightShipments = state.freightShipments.map((s) =>
            getFreightShipmentId(s) === cancelledId
              ? { ...s, status: 'cancelled' }
              : s,
          );
          if (
            state.selectedFreightShipment &&
            getFreightShipmentId(state.selectedFreightShipment) === cancelledId
          ) {
            state.selectedFreightShipment = {
              ...state.selectedFreightShipment,
              status: 'cancelled',
            };
          }
        }
        state.lastOrderSyncAt = 0;
      })
      .addCase(cancelShipStationFreightShipment.rejected, (state, action) => {
        state.freightBookingStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(fetchShipStationFreightShipmentDocuments.pending, (state) => {
        state.freightDocumentsStatus = 'loading';
        state.error = null;
      })
      .addCase(
        fetchShipStationFreightShipmentDocuments.fulfilled,
        (state, action) => {
          state.freightDocumentsStatus = 'succeeded';
          const { freightShipmentId, documents } = action.payload;
          if (freightShipmentId) {
            state.freightDocumentsByShipmentId[freightShipmentId] = documents;
          }
        },
      )
      .addCase(
        fetchShipStationFreightShipmentDocuments.rejected,
        (state, action) => {
          state.freightDocumentsStatus = 'failed';
          state.error = action.payload;
        },
      )

      .addCase(fetchShipStationFreightShipmentTracking.pending, (state) => {
        state.freightTrackingStatus = 'loading';
        state.error = null;
      })
      .addCase(
        fetchShipStationFreightShipmentTracking.fulfilled,
        (state, action) => {
          state.freightTrackingStatus = 'succeeded';
          const { key, tracking } = action.payload;
          state.selectedFreightTracking = tracking;
          if (key) state.freightTrackingByKey[key] = tracking;
        },
      )
      .addCase(
        fetchShipStationFreightShipmentTracking.rejected,
        (state, action) => {
          state.freightTrackingStatus = 'failed';
          state.error = action.payload;
        },
      )

      .addCase(fetchShipStationFreightTrackingByNumber.pending, (state) => {
        state.freightTrackingStatus = 'loading';
        state.error = null;
      })
      .addCase(
        fetchShipStationFreightTrackingByNumber.fulfilled,
        (state, action) => {
          state.freightTrackingStatus = 'succeeded';
          const { key, tracking } = action.payload;
          state.selectedFreightTracking = tracking;
          if (key) state.freightTrackingByKey[key] = tracking;
        },
      )
      .addCase(
        fetchShipStationFreightTrackingByNumber.rejected,
        (state, action) => {
          state.freightTrackingStatus = 'failed';
          state.error = action.payload;
        },
      )

      // --- PARCEL SHIPMENTS, RATES & LABELS ---
      .addCase(fetchShipStationShipmentById.pending, (state, action) => {
        const arg = action.meta.arg;
        const shipmentId = typeof arg === 'string' ? arg : arg?.shipmentId;
        const forceRefresh =
          typeof arg === 'object' && Boolean(arg?.forceRefresh);
        if (forceRefresh || !state.shipmentsById[shipmentId]) {
          state.shipmentStatus = 'loading';
        }
        state.error = null;
      })
      .addCase(fetchShipStationShipmentById.fulfilled, (state, action) => {
        state.shipmentStatus = 'succeeded';
        const { shipmentId, shipment } = action.payload;
        state.selectedShipment = shipment;
        if (shipmentId && shipment) {
          state.shipmentsById[shipmentId] = shipment;
        }
      })
      .addCase(fetchShipStationShipmentById.rejected, (state, action) => {
        state.shipmentStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(fetchShipStationLiveRates.pending, (state) => {
        state.ratesStatus = 'loading';
        state.error = null;
      })
      .addCase(fetchShipStationLiveRates.fulfilled, (state, action) => {
        state.ratesStatus = 'succeeded';
        state.rates = action.payload;
      })
      .addCase(fetchShipStationLiveRates.rejected, (state, action) => {
        state.ratesStatus = 'failed';
        state.error = action.payload;
      })
      .addCase(fetchShipStationRatesByShipmentId.pending, (state) => {
        state.ratesStatus = 'loading';
        state.error = null;
      })
      .addCase(fetchShipStationRatesByShipmentId.fulfilled, (state, action) => {
        state.ratesStatus = 'succeeded';
        state.rates = action.payload;
      })
      .addCase(fetchShipStationRatesByShipmentId.rejected, (state, action) => {
        state.ratesStatus = 'failed';
        state.error = action.payload;
      })
      .addCase(fetchShipStationCheckoutRates.pending, (state) => {
        state.ratesStatus = 'loading';
        state.error = null;
      })
      .addCase(fetchShipStationCheckoutRates.fulfilled, (state, action) => {
        state.ratesStatus = 'succeeded';
        state.checkoutRates = action.payload;
      })
      .addCase(fetchShipStationCheckoutRates.rejected, (state, action) => {
        state.ratesStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(createShipStationShipment.pending, (state) => {
        state.actionStatus = 'loading';
        state.error = null;
      })
      .addCase(createShipStationShipment.fulfilled, (state, action) => {
        state.actionStatus = 'succeeded';
        const shipment = action.payload?.shipment;
        const id = shipment?.shipment_id || shipment?.shipmentId;
        if (id) {
          state.shipmentsById[id] = shipment;
          state.selectedShipment = shipment;
        }
        state.shipmentsByStoreId = {};
        state.storeShipmentsMetaById = {};
        state.lastOrderSyncAt = 0;
      })
      .addCase(createShipStationShipment.rejected, (state, action) => {
        state.actionStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(updateShipStationShipment.pending, (state) => {
        state.actionStatus = 'loading';
        state.error = null;
      })
      .addCase(updateShipStationShipment.fulfilled, (state, action) => {
        state.actionStatus = 'succeeded';
        const shipment = action.payload?.shipment;
        const id = shipment?.shipment_id || shipment?.shipmentId;
        if (id) {
          state.shipmentsById[id] = shipment;
          state.selectedShipment = shipment;
        }
        state.shipmentsByStoreId = {};
        state.storeShipmentsMetaById = {};
        state.lastOrderSyncAt = 0;
      })
      .addCase(updateShipStationShipment.rejected, (state, action) => {
        state.actionStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(splitShipStationShipment.pending, (state) => {
        state.actionStatus = 'loading';
        state.error = null;
      })
      .addCase(splitShipStationShipment.fulfilled, (state) => {
        state.actionStatus = 'succeeded';
        state.shipmentsById = {};
        state.shipmentsByStoreId = {};
        state.storeShipmentsMetaById = {};
        state.lastOrderSyncAt = 0;
      })
      .addCase(splitShipStationShipment.rejected, (state, action) => {
        state.actionStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(generateShipStationLabel.pending, (state) => {
        state.actionStatus = 'loading';
        state.error = null;
      })
      .addCase(generateShipStationLabel.fulfilled, (state, action) => {
        state.actionStatus = 'succeeded';
        state.lastLabel = action.payload;
        const shipmentId = action.payload?.order?.shipstationDetails?.orderId;
        if (shipmentId) delete state.shipmentsById[shipmentId];
        state.shipmentsByStoreId = {};
        state.storeShipmentsMetaById = {};
        state.lastOrderSyncAt = 0;
      })
      .addCase(generateShipStationLabel.rejected, (state, action) => {
        state.actionStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(downloadShipStationLabel.pending, (state) => {
        state.actionStatus = 'loading';
        state.error = null;
      })
      .addCase(downloadShipStationLabel.fulfilled, (state, action) => {
        state.actionStatus = 'succeeded';
        state.lastLabel = action.payload;
      })
      .addCase(downloadShipStationLabel.rejected, (state, action) => {
        state.actionStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(voidShipStationLabel.pending, (state) => {
        state.actionStatus = 'loading';
        state.error = null;
      })
      .addCase(voidShipStationLabel.fulfilled, (state, action) => {
        state.actionStatus = 'succeeded';
        state.lastLabel = null;
        const shipmentId = action.payload?.order?.shipstationDetails?.orderId;
        if (shipmentId) delete state.shipmentsById[shipmentId];
        state.shipmentsByStoreId = {};
        state.storeShipmentsMetaById = {};
        state.lastOrderSyncAt = 0;
      })
      .addCase(voidShipStationLabel.rejected, (state, action) => {
        state.actionStatus = 'failed';
        state.error = action.payload;
      })

      .addCase(cancelShipStationShipment.pending, (state) => {
        state.actionStatus = 'loading';
        state.error = null;
      })
      .addCase(cancelShipStationShipment.fulfilled, (state) => {
        state.actionStatus = 'succeeded';
        state.selectedShipment = null;
        state.shipmentsById = {};
        state.shipmentsByStoreId = {};
        state.storeShipmentsMetaById = {};
        state.lastOrderSyncAt = 0;
      })
      .addCase(cancelShipStationShipment.rejected, (state, action) => {
        state.actionStatus = 'failed';
        state.error = action.payload;
      });
  },
});

export const {
  clearShipStationError,
  clearSelectedShipment,
  clearShipStationRates,
  clearLastLabel,
  clearShipStationWebhooks,
  clearShipStationFreightQuotes,
  clearSelectedFreightShipment,
  clearShipStationFreightTracking,
  invalidateShipStationFreightCache,
  clearStoreShipments,
  invalidateShipStationShipmentCache,
  invalidateShipStationStoreShipmentsCache,
} = shipStationSlice.actions;

export default shipStationSlice.reducer;