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

export const fetchShipStationFreightProviders = createAsyncThunk(
  'shipstation/fetchFreightProviders',
  async (_, { rejectWithValue }) => {
    try {
      const response = await api.get('/shipstation/freight-providers');
      return response.data?.data?.providers || [];
    } catch (error) {
      return rejectWithValue(
        extractError(error, 'Failed to fetch freight providers'),
      );
    }
  },
);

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
  freightProviders: [],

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

      .addCase(fetchShipStationFreightProviders.pending, (state) => {
        state.freightProvidersStatus = 'loading';
        state.error = null;
      })
      .addCase(fetchShipStationFreightProviders.fulfilled, (state, action) => {
        state.freightProvidersStatus = 'succeeded';
        state.freightProviders = action.payload;
      })
      .addCase(fetchShipStationFreightProviders.rejected, (state, action) => {
        state.freightProvidersStatus = 'failed';
        state.error = action.payload;
      })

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
  clearStoreShipments,
  invalidateShipStationShipmentCache,
  invalidateShipStationStoreShipmentsCache,
} = shipStationSlice.actions;

export default shipStationSlice.reducer;