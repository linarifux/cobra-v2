import axios from 'axios';
import { configDotenv } from 'dotenv';
configDotenv();

const baseURL = (process.env.SHIPSTATION_API_URL || '').replace(/\/+$/, '');
const apiKey = process.env.SHIPSTATION_API_KEY;

if (!apiKey) {
  console.warn('⚠️ WARNING: SHIPSTATION_API_KEY is missing from environment variables.');
}

export const shipStationAPI = axios.create({
  baseURL,
  headers: {
    'api-key': apiKey,
    'Content-Type': 'application/json',
  },
  timeout: 30000,
});

// ==========================================
// IN-MEMORY TTL CACHE + IN-FLIGHT COALESCING
// ==========================================
const responseCache = new Map(); // key -> { value, expiresAt }
const inFlightRequests = new Map(); // key -> Promise
const MAX_CACHE_ENTRIES = 120;

const TTL = {
  METADATA: 5 * 60 * 1000, // 5 min (warehouses, carriers, packages, freight accounts, rate shoppers)
  STORE_SHIPMENTS: 30 * 1000, // 30 sec
  FREIGHT_SHIPMENTS: 30 * 1000, // 30 sec
  RECENT_SHIPMENTS: 15 * 1000, // 15 sec
};

const stableStringify = (obj = {}) => {
  if (!obj || typeof obj !== 'object') return String(obj ?? '');
  return JSON.stringify(
    Object.keys(obj)
      .sort()
      .reduce((acc, k) => {
        if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') {
          acc[k] = obj[k];
        }
        return acc;
      }, {}),
  );
};

export const clearShipStationServiceCache = (prefix = '') => {
  if (!prefix) {
    responseCache.clear();
    return;
  }
  for (const key of responseCache.keys()) {
    if (key.startsWith(prefix)) {
      responseCache.delete(key);
    }
  }
};

const cachedRequest = async (key, ttlMs, fetcher, { force = false } = {}) => {
  const now = Date.now();

  if (!force) {
    const cached = responseCache.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
    if (cached) responseCache.delete(key);

    if (inFlightRequests.has(key)) {
      return inFlightRequests.get(key);
    }
  }

  const promise = (async () => {
    try {
      const value = await fetcher();
      if (ttlMs > 0) {
        if (responseCache.size >= MAX_CACHE_ENTRIES) {
          const oldestKey = responseCache.keys().next().value;
          if (oldestKey) responseCache.delete(oldestKey);
        }
        responseCache.set(key, { value, expiresAt: Date.now() + ttlMs });
      }
      return value;
    } finally {
      inFlightRequests.delete(key);
    }
  })();

  inFlightRequests.set(key, promise);
  return promise;
};

// Retry helper for idempotent GET calls on ShipStation 429 / 5xx hiccups
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const getWithRetry = async (url, config = {}, retries = 2) => {
  let attempt = 0;
  while (true) {
    try {
      return await shipStationAPI.get(url, config);
    } catch (error) {
      const status = error?.response?.status;
      const isRetryable =
        status === 429 || (status >= 500 && status < 600) || error.code === 'ECONNABORTED';

      if (!isRetryable || attempt >= retries) {
        throw error;
      }

      const retryAfterSec = Number(error?.response?.headers?.['retry-after']);
      const delayMs =
        !Number.isNaN(retryAfterSec) && retryAfterSec > 0
          ? Math.min(retryAfterSec * 1000, 5000)
          : 500 * 2 ** attempt;

      attempt += 1;
      await sleep(delayMs);
    }
  }
};

const handleApiError = (error, context) => {
  const errData = error.response?.data;
  const detailedError =
    errData?.errors?.[0]?.message ||
    errData?.errors?.[0]?.detail ||
    errData?.detail ||
    errData?.message;
  const genericMessage = errData?.Message || errData?.ExceptionMessage;
  const message =
    detailedError || genericMessage || error.message || 'Unknown ShipStation API Error';

  console.error(`[ShipStation] ${context} Error:`, message);
  throw new Error(message);
};

// ==========================================
// V2 FREIGHT PAYLOAD NORMALIZATION HELPERS
// ==========================================

const getNextBusinessDateStr = (baseDate = new Date()) => {
  const d = new Date(baseDate);
  const day = d.getDay();
  if (day === 6) d.setDate(d.getDate() + 2); // Sat -> Mon
  else if (day === 0) d.setDate(d.getDate() + 1); // Sun -> Mon
  return d.toISOString().split('T')[0];
};

const toPoundsScalar = (weightVal, fallbackUnit = 'pound') => {
  if (weightVal && typeof weightVal === 'object') {
    const num = Number(weightVal.value ?? weightVal.amount ?? 0);
    const unit = String(weightVal.unit || fallbackUnit).toLowerCase();
    if (!Number.isFinite(num) || num <= 0) return 1;
    if (unit.startsWith('ounce') || unit === 'oz') {
      return Math.max(1, Math.ceil(num / 16));
    }
    if (unit.startsWith('kilo') || unit === 'kg') {
      return Math.max(1, Math.ceil(num * 2.20462));
    }
    if (unit.startsWith('gram') || unit === 'g') {
      return Math.max(1, Math.ceil(num / 453.592));
    }
    return Math.max(1, Math.ceil(num));
  }
  const num = Number(weightVal);
  if (!Number.isFinite(num) || num <= 0) return 1;
  const unit = String(fallbackUnit || 'pound').toLowerCase();
  if (unit.startsWith('ounce') || unit === 'oz') {
    return Math.max(1, Math.ceil(num / 16));
  }
  return Math.max(1, Math.ceil(num));
};

// Ensures POST /v2/freight/quotes conforms strictly to ShipStation V2 Freight OpenAPI schema
const normalizeFreightQuotePayload = (rawPayload = {}) => {
  const payload = { ...rawPayload };

  // Replace legacy ship_date with required pickup_details
  const fallbackDate = payload.ship_date || getNextBusinessDateStr();
  delete payload.ship_date;

  if (!payload.pickup_details || typeof payload.pickup_details !== 'object') {
    payload.pickup_details = {
      pickup_date: fallbackDate,
      ready_time: '09:00',
      close_time: '16:30',
    };
  } else {
    payload.pickup_details = {
      pickup_date: payload.pickup_details.pickup_date || fallbackDate,
      ready_time: payload.pickup_details.ready_time || '09:00',
      close_time: payload.pickup_details.close_time || '16:30',
    };
  }

  // Strip parcel-only address_residential_indicator if accidentally passed
  ['ship_from', 'ship_to'].forEach((addrKey) => {
    if (payload[addrKey] && typeof payload[addrKey] === 'object') {
      const { address_residential_indicator, ...cleanAddr } = payload[addrKey];
      if (!cleanAddr.location_type && address_residential_indicator) {
        cleanAddr.location_type =
          address_residential_indicator === 'yes' ? 'residential' : 'commercial';
      }
      payload[addrKey] = cleanAddr;
    }
  });

  // Normalize handling_units and commodities to flat numeric V2 schema
  if (Array.isArray(payload.handling_units)) {
    payload.handling_units = payload.handling_units.map((unit) => {
      const dims = unit.dimensions || {};
      const length = Math.max(1, Math.round(Number(unit.length ?? dims.length) || 48));
      const width = Math.max(1, Math.round(Number(unit.width ?? dims.width) || 40));
      const height = Math.max(1, Math.round(Number(unit.height ?? dims.height) || 48));
      const unitFallbackLbs = toPoundsScalar(unit.weight, unit.weight_unit || 'pound');

      const rawCommodities = Array.isArray(unit.commodities) ? unit.commodities : [];
      const normalizedCommodities = (
        rawCommodities.length > 0
          ? rawCommodities
          : [{ description: 'Commercial Freight Goods', quantity: 1, weight: unitFallbackLbs }]
      ).map((c) => {
        const weightLbs = toPoundsScalar(
          c.weight !== undefined ? c.weight : unitFallbackLbs,
          c.weight_unit || 'pound',
        );
        return {
          description: String(c.description || 'Commercial Freight Goods').slice(0, 200),
          quantity: Math.max(1, parseInt(c.quantity, 10) || 1),
          weight: weightLbs,
          weight_unit: 'pound',
          packaging_type: c.packaging_type || 'carton',
          freight_class: String(c.freight_class || '70'),
          ...(c.nmfc_code ? { nmfc_code: String(c.nmfc_code) } : {}),
          ...(c.hazardous_materials ? { hazardous_materials: c.hazardous_materials } : {}),
        };
      });

      return {
        type: unit.type || unit.packaging_type || 'pallet',
        quantity: Math.max(1, parseInt(unit.quantity, 10) || 1),
        length,
        width,
        height,
        dimension_unit: 'inch',
        stackable: unit.stackable !== undefined ? Boolean(unit.stackable) : true,
        commodities: normalizedCommodities,
      };
    });
  }

  return payload;
};

// ==========================================
// METADATA & LOOKUPS (TTL CACHED)
// ==========================================

export const getWarehouses = async ({ force = false } = {}) => {
  try {
    return await cachedRequest(
      'meta:warehouses',
      TTL.METADATA,
      async () => (await getWithRetry('/warehouses')).data,
      { force },
    );
  } catch (error) {
    handleApiError(error, 'getWarehouses');
  }
};

export const getCarriers = async ({ force = false } = {}) => {
  try {
    return await cachedRequest(
      'meta:carriers',
      TTL.METADATA,
      async () => (await getWithRetry('/carriers')).data,
      { force },
    );
  } catch (error) {
    handleApiError(error, 'getCarriers');
  }
};

export const getCarrierPackages = async (carrierId, { force = false } = {}) => {
  try {
    return await cachedRequest(
      `meta:carrier_packages:${carrierId}`,
      TTL.METADATA,
      async () =>
        (await getWithRetry(`/carriers/${encodeURIComponent(carrierId)}/packages`)).data,
      { force },
    );
  } catch (error) {
    handleApiError(error, 'getCarrierPackages');
  }
};

export const getOrders = async (params = {}) => {
  try {
    const response = await getWithRetry('/orders', { params });
    return response.data;
  } catch (error) {
    handleApiError(error, 'getOrders');
  }
};

export const getRates = async (ratePayload) => {
  try {
    const response = await shipStationAPI.post('/rates', ratePayload);
    return response.data;
  } catch (error) {
    handleApiError(error, 'getRates');
  }
};

export const getRatesWithShipmentId = async (shipmentId, rateOptions = {}) => {
  try {
    const payload = {
      shipment_id: String(shipmentId),
      rate_options: rateOptions,
    };
    const response = await shipStationAPI.post('/rates', payload);
    return response.data;
  } catch (error) {
    handleApiError(error, 'getRatesWithShipmentId');
  }
};

export const getRateShoppers = async (params = {}, { force = false } = {}) => {
  try {
    const queryParams = {
      sort_by: 'name',
      sort_dir: 'asc',
      ...params,
    };
    return await cachedRequest(
      `meta:rate_shoppers:${stableStringify(queryParams)}`,
      TTL.METADATA,
      async () => (await getWithRetry('/rate_shoppers', { params: queryParams })).data,
      { force },
    );
  } catch (error) {
    handleApiError(error, 'getRateShoppers');
  }
};

// ==========================================
// V2 FREIGHT (LTL) PROVIDER ACCOUNTS, QUOTES, SHIPMENTS & TRACKING
// ==========================================

export const getFreightProviders = async ({ force = false } = {}) => {
  try {
    return await cachedRequest(
      'meta:freight_providers',
      TTL.METADATA,
      async () => (await getWithRetry('/freight/provider_accounts')).data,
      { force },
    );
  } catch (error) {
    handleApiError(error, 'getFreightProviders');
  }
};

export const listFreightProviderAccounts = getFreightProviders;

export const connectFreightProviderAccount = async (payload) => {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Freight provider connection payload is required.');
  }
  try {
    const response = await shipStationAPI.post('/freight/provider_accounts', payload);
    clearShipStationServiceCache('meta:freight_providers');
    return response.data;
  } catch (error) {
    handleApiError(error, 'connectFreightProviderAccount');
  }
};

export const updateFreightProviderAccountCredentials = async (
  freightProviderAccountId,
  credentialsPayload,
) => {
  const accountId = String(freightProviderAccountId || '').trim();
  if (!accountId) {
    throw new Error('Freight provider account ID is required.');
  }
  try {
    const response = await shipStationAPI.put(
      `/freight/provider_accounts/${encodeURIComponent(accountId)}/credentials`,
      credentialsPayload,
    );
    clearShipStationServiceCache('meta:freight_providers');
    return response.data;
  } catch (error) {
    handleApiError(error, 'updateFreightProviderAccountCredentials');
  }
};

export const disconnectFreightProviderAccount = async (freightProviderAccountId) => {
  const accountId = String(freightProviderAccountId || '').trim();
  if (!accountId) {
    throw new Error('Freight provider account ID is required.');
  }
  try {
    const response = await shipStationAPI.delete(
      `/freight/provider_accounts/${encodeURIComponent(accountId)}`,
    );
    clearShipStationServiceCache('meta:freight_providers');
    return response.data;
  } catch (error) {
    handleApiError(error, 'disconnectFreightProviderAccount');
  }
};

export const getFreightQuotes = async (quotePayload) => {
  if (!quotePayload || typeof quotePayload !== 'object') {
    throw new Error('Freight quote payload is required.');
  }
  try {
    const normalizedPayload = normalizeFreightQuotePayload(quotePayload);
    const response = await shipStationAPI.post('/freight/quotes', normalizedPayload);
    return response.data;
  } catch (error) {
    handleApiError(error, 'getFreightQuotes');
  }
};

export const bookFreightShipment = async (shipmentPayload) => {
  if (!shipmentPayload || typeof shipmentPayload !== 'object') {
    throw new Error('Freight shipment payload is required.');
  }
  try {
    const response = await shipStationAPI.post('/freight/shipments', shipmentPayload);
    clearShipStationServiceCache('freight:shipments:');
    return response.data;
  } catch (error) {
    handleApiError(error, 'bookFreightShipment');
  }
};

export const listFreightShipments = async (params = {}, { force = false } = {}) => {
  try {
    return await cachedRequest(
      `freight:shipments:list:${stableStringify(params)}`,
      TTL.FREIGHT_SHIPMENTS,
      async () => (await getWithRetry('/freight/shipments', { params })).data,
      { force },
    );
  } catch (error) {
    handleApiError(error, 'listFreightShipments');
  }
};

export const getFreightShipmentById = async (freightShipmentId) => {
  const shipmentId = String(freightShipmentId || '').trim();
  if (!shipmentId) {
    throw new Error('Freight shipment ID is required.');
  }
  try {
    const response = await getWithRetry(
      `/freight/shipments/${encodeURIComponent(shipmentId)}`,
    );
    return response.data;
  } catch (error) {
    handleApiError(error, 'getFreightShipmentById');
  }
};

export const cancelFreightShipment = async (freightShipmentId) => {
  const shipmentId = String(freightShipmentId || '').trim();
  if (!shipmentId) {
    throw new Error('Freight shipment ID is required.');
  }
  try {
    const response = await shipStationAPI.delete(
      `/freight/shipments/${encodeURIComponent(shipmentId)}`,
    );
    clearShipStationServiceCache('freight:shipments:');
    return response.data;
  } catch (error) {
    handleApiError(error, 'cancelFreightShipment');
  }
};

export const listFreightShipmentDocuments = async (freightShipmentId, params = {}) => {
  const shipmentId = String(freightShipmentId || '').trim();
  if (!shipmentId) {
    throw new Error('Freight shipment ID is required.');
  }
  try {
    const response = await getWithRetry(
      `/freight/shipments/${encodeURIComponent(shipmentId)}/documents`,
      { params },
    );
    return response.data;
  } catch (error) {
    handleApiError(error, 'listFreightShipmentDocuments');
  }
};

export const getFreightShipmentTracking = async (freightShipmentId) => {
  const shipmentId = String(freightShipmentId || '').trim();
  if (!shipmentId) {
    throw new Error('Freight shipment ID is required.');
  }
  try {
    const response = await getWithRetry(
      `/freight/shipments/${encodeURIComponent(shipmentId)}/tracking`,
    );
    return response.data;
  } catch (error) {
    handleApiError(error, 'getFreightShipmentTracking');
  }
};

export const getFreightTrackingByNumber = async (params = {}) => {
  try {
    const queryParams = { ...params };
    if (queryParams.scac && !queryParams.carrier_scac) {
      queryParams.carrier_scac = queryParams.scac;
      delete queryParams.scac;
    }
    const response = await getWithRetry('/freight/tracking', {
      params: queryParams,
    });
    return response.data;
  } catch (error) {
    handleApiError(error, 'getFreightTrackingByNumber');
  }
};

// ==========================================
// SHIPMENTS & LABELS
// ==========================================

export const createLabel = async (labelPayload) => {
  try {
    const response = await shipStationAPI.post('/labels', labelPayload);
    clearShipStationServiceCache('shipments:');
    return response.data;
  } catch (error) {
    handleApiError(error, 'createLabel');
  }
};

export const createLabelForShipment = async (shipmentId, labelPayload) => {
  try {
    const response = await shipStationAPI.post(
      `/labels/shipment/${encodeURIComponent(shipmentId)}`,
      labelPayload,
    );
    clearShipStationServiceCache('shipments:');
    return response.data;
  } catch (error) {
    handleApiError(error, 'createLabelForShipment');
  }
};

export const createShipment = async (shipmentPayload) => {
  try {
    const response = await shipStationAPI.post('/shipments', shipmentPayload);
    clearShipStationServiceCache('shipments:');
    return response.data;
  } catch (error) {
    handleApiError(error, 'createShipment');
  }
};

export const getShipmentById = async (shipmentId) => {
  try {
    const response = await getWithRetry(
      `/shipments/${encodeURIComponent(shipmentId)}`,
    );
    return response.data;
  } catch (error) {
    handleApiError(error, 'getShipmentById');
  }
};

export const getShipments = async (params = {}, { force = false } = {}) => {
  try {
    return await cachedRequest(
      `shipments:list:${stableStringify(params)}`,
      TTL.RECENT_SHIPMENTS,
      async () => (await getWithRetry('/shipments', { params })).data,
      { force },
    );
  } catch (error) {
    handleApiError(error, 'getShipments');
  }
};

export const getShipmentsByStoreId = async (storeId, params = {}) => {
  const normalizedTarget = String(storeId).trim().replace(/^se-/i, '');
  const seStoreId = `se-${normalizedTarget}`;
  const {
    fetchAll = true,
    page: requestedPage,
    page_size,
    store_id,
    storeId: _ignoredStoreId,
    slim,
    force,
    ...restParams
  } = params;

  const isForce = force === true || force === 'true';
  const cacheKey = `shipments:store:${normalizedTarget}:${stableStringify({
    fetchAll,
    requestedPage: requestedPage || null,
    page_size: page_size || null,
    ...restParams,
  })}`;

  const pageSize = Math.min(Number(page_size) || 500, 500);
  const shouldFetchAll =
    fetchAll !== false && fetchAll !== 'false' && !requestedPage;

  const normalizeId = (val) =>
    String(val ?? '')
      .trim()
      .replace(/^se-/i, '');

  const extractStoreId = (shipment) =>
    shipment?.store_id ??
    shipment?.storeId ??
    shipment?.advanced_options?.store_id;

  const fetchPages = async (storeParamValue) => {
    const collected = [];
    let currentPage = Number(requestedPage) || 1;
    let totalPages = 1;
    let totalFromApi = 0;
    const MAX_PAGES = 50;

    while (currentPage <= totalPages && currentPage <= MAX_PAGES) {
      const queryParams = {
        sort_by: 'created_at',
        sort_dir: 'desc',
        ...restParams,
        page: currentPage,
        page_size: pageSize,
        ...(storeParamValue ? { store_id: storeParamValue } : {}),
      };

      const response = await getWithRetry('/shipments', {
        params: queryParams,
      });
      const data = response.data || {};
      const batch = Array.isArray(data.shipments) ? data.shipments : [];

      collected.push(...batch);
      totalPages = Number(data.pages) || 1;
      totalFromApi = Number(data.total) || collected.length;

      if (!shouldFetchAll || batch.length === 0 || batch.length < pageSize) {
        break;
      }
      currentPage += 1;
    }

    return { collected, totalPages, totalFromApi };
  };

  try {
    return await cachedRequest(
      cacheKey,
      TTL.STORE_SHIPMENTS,
      async () => {
        let result;
        let filteredServerSide = true;

        try {
          result = await fetchPages(seStoreId);
        } catch (firstErr) {
          if (firstErr?.response?.status === 400) {
            console.warn(
              `[ShipStation] /shipments rejected store_id=${seStoreId}; scanning without store_id filter for ${normalizedTarget}.`,
            );
            filteredServerSide = false;
            result = await fetchPages(null);
          } else {
            throw firstErr;
          }
        }

        const hasStoreField = result.collected.some(
          (s) => extractStoreId(s) !== undefined && extractStoreId(s) !== null,
        );

        const shipments =
          hasStoreField || !filteredServerSide
            ? result.collected.filter(
                (s) => normalizeId(extractStoreId(s)) === normalizedTarget,
              )
            : result.collected;

        return {
          storeId: normalizedTarget,
          shipments,
          total: shipments.length,
          pagesFetched: shouldFetchAll ? result.totalPages : 1,
          totalScanned: result.totalFromApi,
        };
      },
      { force: isForce },
    );
  } catch (error) {
    handleApiError(error, 'getShipmentsByStoreId');
  }
};

export const updateShipment = async (shipmentId, shipmentPayload) => {
  try {
    const response = await shipStationAPI.put(
      `/shipments/${encodeURIComponent(shipmentId)}`,
      shipmentPayload,
    );
    clearShipStationServiceCache('shipments:');
    return response.data;
  } catch (error) {
    handleApiError(error, 'updateShipment');
  }
};

export const restoreShipment = async (shipmentId) => {
  try {
    const response = await shipStationAPI.put(
      `/shipments/${encodeURIComponent(shipmentId)}/restore`,
      {},
    );
    clearShipStationServiceCache('shipments:');
    return response.data;
  } catch (error) {
    handleApiError(error, 'restoreShipment');
  }
};

export const splitShipment = async (shipmentId, splitPayload) => {
  try {
    const response = await shipStationAPI.post(
      `/shipments/${encodeURIComponent(shipmentId)}/split`,
      splitPayload,
    );
    clearShipStationServiceCache('shipments:');
    return response.data;
  } catch (error) {
    handleApiError(error, 'splitShipment');
  }
};

export const getLabelById = async (labelId) => {
  try {
    const response = await getWithRetry(`/labels/${encodeURIComponent(labelId)}`);
    return response.data;
  } catch (error) {
    handleApiError(error, 'getLabelById');
  }
};

export const getLabelByExternalId = async (externalShipmentId) => {
  try {
    const query = new URLSearchParams({ label_download_type: 'url' }).toString();
    const response = await getWithRetry(
      `/labels/external_shipment_id/${encodeURIComponent(externalShipmentId)}?${query}`,
    );
    return response.data;
  } catch (error) {
    handleApiError(error, 'getLabelByExternalId');
  }
};

export const getLabelsByShipmentId = async (shipmentId) => {
  try {
    const response = await getWithRetry('/labels', {
      params: {
        shipment_id: String(shipmentId),
        label_download_type: 'url',
      },
    });
    return response.data;
  } catch (error) {
    handleApiError(error, 'getLabelsByShipmentId');
  }
};

export const fetchLabelBufferAsBase64 = async (url) => {
  try {
    const response = await axios.get(url, {
      headers: { 'api-key': apiKey },
      responseType: 'arraybuffer',
      timeout: 30000,
    });
    return Buffer.from(response.data, 'binary').toString('base64');
  } catch (error) {
    console.error(
      `[ShipStation Proxy Error]: Failed to download authenticated label buffer`,
      error.message,
    );
    return null;
  }
};

export const cancelShipment = async (shipmentId) => {
  try {
    const response = await shipStationAPI.put(
      `/shipments/${encodeURIComponent(shipmentId)}/cancel`,
      {},
    );
    clearShipStationServiceCache('shipments:');
    return response.data;
  } catch (error) {
    handleApiError(error, 'cancelShipment');
  }
};

export const voidLabel = async (labelId) => {
  try {
    const response = await shipStationAPI.put(
      `/labels/${encodeURIComponent(labelId)}/void`,
      {},
    );
    clearShipStationServiceCache('shipments:');
    return response.data;
  } catch (error) {
    handleApiError(error, 'voidLabel');
  }
};

export const connectUpsCarrier = async (payload) => {
  try {
    const response = await shipStationAPI.post('/connections/carriers/ups', payload);
    clearShipStationServiceCache('meta:carriers');
    return response.data;
  } catch (error) {
    handleApiError(error, 'connectUpsCarrier');
  }
};

// ==========================================
// V2 TAG MANAGEMENT
// ==========================================

export const getTags = async () => {
  try {
    const response = await getWithRetry('/tags');
    return response.data;
  } catch (error) {
    handleApiError(error, 'getTags');
  }
};

export const createTag = async (tagInput) => {
  try {
    const tagName =
      typeof tagInput === 'string'
        ? tagInput.trim()
        : String(tagInput?.name || '').trim();

    if (!tagName) {
      throw new Error('Tag name is required.');
    }

    const response = await shipStationAPI.post(
      `/tags/${encodeURIComponent(tagName)}`,
      {},
    );
    return response.data;
  } catch (error) {
    handleApiError(error, 'createTag');
  }
};

export const addTagToShipment = async (shipmentId, tagName) => {
  try {
    const cleanedTag = String(tagName || '').trim();
    if (!cleanedTag) {
      throw new Error('Tag name is required.');
    }

    const response = await shipStationAPI.post(
      `/shipments/${encodeURIComponent(shipmentId)}/tags/${encodeURIComponent(cleanedTag)}`,
      {},
    );
    return response.data;
  } catch (error) {
    handleApiError(error, 'addTagToShipment');
  }
};

export const removeTagFromShipment = async (shipmentId, tagName) => {
  try {
    const cleanedTag = String(tagName || '').trim();
    if (!cleanedTag) return;

    const response = await shipStationAPI.delete(
      `/shipments/${encodeURIComponent(shipmentId)}/tags/${encodeURIComponent(cleanedTag)}`,
    );
    return response.data;
  } catch (error) {
    handleApiError(error, 'removeTagFromShipment');
  }
};

// ==========================================
// V2 WEBHOOK MANAGEMENT & RESOURCE FETCHING
// ==========================================

export const listWebhooks = async () => {
  try {
    const response = await getWithRetry('/environment/webhooks');
    return response.data;
  } catch (error) {
    handleApiError(error, 'listWebhooks');
  }
};

export const createWebhook = async (webhookPayload) => {
  try {
    const response = await shipStationAPI.post(
      '/environment/webhooks',
      webhookPayload,
    );
    return response.data;
  } catch (error) {
    handleApiError(error, 'createWebhook');
  }
};

export const deleteWebhook = async (webhookId) => {
  try {
    const response = await shipStationAPI.delete(
      `/environment/webhooks/${encodeURIComponent(webhookId)}`,
    );
    return response.data;
  } catch (error) {
    handleApiError(error, 'deleteWebhook');
  }
};

export const fetchWebhookShipments = async (resourceUrl) => {
  let parsedUrl;
  try {
    parsedUrl = new URL(resourceUrl);
  } catch {
    throw new Error('Invalid webhook resource_url.');
  }

  const allowedHost =
    parsedUrl.protocol === 'https:' &&
    (parsedUrl.hostname === 'api.shipstation.com' ||
      parsedUrl.hostname.endsWith('.shipstation.com'));

  if (!allowedHost) {
    throw new Error(`Disallowed webhook resource host: ${parsedUrl.hostname}`);
  }

  const shipments = [];
  let nextUrl = parsedUrl.toString();
  let pageGuard = 0;
  const MAX_PAGES = 20;

  while (nextUrl && pageGuard < MAX_PAGES) {
    pageGuard += 1;
    const response = await axios.get(nextUrl, {
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
      },
      timeout: 30000,
    });

    const data = response.data || {};

    if (Array.isArray(data.shipments)) {
      shipments.push(...data.shipments);

      const currentPage = Number(data.page) || pageGuard;
      const totalPages = Number(data.pages) || 1;
      const nextHref = data.links?.next?.href;

      if (nextHref) {
        nextUrl = nextHref.startsWith('http')
          ? nextHref
          : `${parsedUrl.origin}${nextHref}`;
      } else if (currentPage < totalPages) {
        const nextParsed = new URL(nextUrl);
        nextParsed.searchParams.set('page', String(currentPage + 1));
        nextUrl = nextParsed.toString();
      } else {
        nextUrl = null;
      }
    } else if (data.shipment_id || data.shipmentId) {
      shipments.push(data);
      nextUrl = null;
    } else {
      nextUrl = null;
    }
  }

  return shipments;
};