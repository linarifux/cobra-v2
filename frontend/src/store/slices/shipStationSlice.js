import { createSlice, createAsyncThunk } from '@reduxjs/toolkit';
import api from '../../utils/api';

const extractError = (error, fallback = 'ShipStation request failed') =>
  error?.response?.data?.message ||
  error?.response?.data?.error ||
  error?.message ||
  fallback;

// ==========================================
// ASYNC THUNKS — METADATA & LOOKUPS
// ==========================================

export const fetchShipStationWarehouses = createAsyncThunk(
  'shipstation/fetchWarehouses',
  async (_, { rejectWithValue }) => {
    try {
      const response = await api.get('/shipstation/warehouses');
      const raw = response.data?.data?.warehouses ?? [];
      return Array.isArray(raw) ? raw : raw?.warehouses || [];
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to fetch warehouses'));
    }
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

export const fetchShipStationCarriers = createAsyncThunk(
  'shipstation/fetchCarriers',
  async (_, { rejectWithValue }) => {
    try {
      const response = await api.get('/shipstation/carriers');
      return response.data?.data || [];
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to fetch carriers'));
    }
  },
);

export const fetchShipStationCarrierPackages = createAsyncThunk(
  'shipstation/fetchCarrierPackages',
  async (carrierId, { rejectWithValue }) => {
    try {
      const response = await api.get(`/shipstation/carriers/${carrierId}/packages`);
      const raw = response.data?.data;
      const packages = Array.isArray(raw) ? raw : raw?.packages || [];
      return { carrierId, packages };
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to fetch carrier packages'));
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
      return rejectWithValue(extractError(error, 'Failed to fetch rate shoppers'));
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
      return rejectWithValue(extractError(error, 'Failed to fetch freight providers'));
    }
  },
);

// Supports dispatch(fetchShipStationShipmentById('se-123'))
// OR dispatch(fetchShipStationShipmentById({ shipmentId: 'se-123', forceRefresh: true }))
export const fetchShipStationShipmentById = createAsyncThunk(
  'shipstation/fetchShipmentById',
  async (arg, { getState, rejectWithValue }) => {
    try {
      const shipmentId = typeof arg === 'string' ? arg : arg?.shipmentId;
      const forceRefresh = typeof arg === 'object' ? Boolean(arg?.forceRefresh) : false;

      if (!shipmentId) {
        return rejectWithValue('Shipment ID is required.');
      }

      const cached = getState().shipstation?.shipmentsById?.[shipmentId];
      if (!forceRefresh && cached) {
        return { shipmentId, shipment: cached, fromCache: true };
      }

      const response = await api.get(
        `/shipstation/shipments/${encodeURIComponent(shipmentId)}`,
      );
      const shipment = response.data?.data?.shipment || response.data?.data || null;
      return { shipmentId, shipment, fromCache: false };
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to fetch shipment'));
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
      const response = await api.post('/shipstation/checkout/rates', checkoutPayload);
      return response.data?.data?.rates || [];
    } catch (error) {
      return rejectWithValue(extractError(error, 'Failed to fetch checkout rates'));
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
      return rejectWithValue(extractError(error, 'Failed to fetch shipment rates'));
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
      const response = await api.put(`/shipstation/shipments/cancel/${orderId}`);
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
  stores: [],
  carriers: [],
  packagesByCarrierId: {},
  rateShoppers: [],
  freightProviders: [],

  shipmentsById: {},
  selectedShipment: null,

  rates: [],
  checkoutRates: [],
  lastLabel: null,

  warehousesStatus: 'idle',
  storesStatus: 'idle',
  carriersStatus: 'idle',
  packagesStatus: 'idle',
  rateShoppersStatus: 'idle',
  freightProvidersStatus: 'idle',
  shipmentStatus: 'idle',
  ratesStatus: 'idle',
  actionStatus: 'idle',

  error: null,
};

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
    invalidateShipStationShipmentCache: (state) => {
      state.shipmentsById = {};
    },
  },
  extraReducers: (builder) => {
    builder
      // --- Warehouses ---
      .addCase(fetchShipStationWarehouses.pending, (state) => {
        state.warehousesStatus = 'loading';
        state.error = null;
      })
      .addCase(fetchShipStationWarehouses.fulfilled, (state, action) => {
        state.warehousesStatus = 'succeeded';
        state.warehouses = action.payload;
      })
      .addCase(fetchShipStationWarehouses.rejected, (state, action) => {
        state.warehousesStatus = 'failed';
        state.error = action.payload;
      })

      // --- Stores ---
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

      // --- Carriers ---
      .addCase(fetchShipStationCarriers.pending, (state) => {
        state.carriersStatus = 'loading';
        state.error = null;
      })
      .addCase(fetchShipStationCarriers.fulfilled, (state, action) => {
        state.carriersStatus = 'succeeded';
        state.carriers = action.payload;
      })
      .addCase(fetchShipStationCarriers.rejected, (state, action) => {
        state.carriersStatus = 'failed';
        state.error = action.payload;
      })

      // --- Carrier Packages ---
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

      // --- Rate Shoppers ---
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

      // --- Freight Providers ---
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

      // --- Single Shipment By ID ---
      .addCase(fetchShipStationShipmentById.pending, (state, action) => {
        const arg = action.meta.arg;
        const shipmentId = typeof arg === 'string' ? arg : arg?.shipmentId;
        const forceRefresh = typeof arg === 'object' && Boolean(arg?.forceRefresh);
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

      // --- Rates (Live / Shipment ID / Checkout) ---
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

      // --- Fulfillment Actions (Create Shipment, Generate/Download/Void Label, Cancel Shipment) ---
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
      })
      .addCase(createShipStationShipment.rejected, (state, action) => {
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
        // Invalidate cached shipment since status/tracking changed
        const shipmentId = action.payload?.order?.shipstationDetails?.orderId;
        if (shipmentId) delete state.shipmentsById[shipmentId];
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
  invalidateShipStationShipmentCache,
} = shipStationSlice.actions;

export default shipStationSlice.reducer;