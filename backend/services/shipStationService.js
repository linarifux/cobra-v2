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

const handleApiError = (error, context) => {
  const detailedError = error.response?.data?.errors?.[0]?.message;
  const genericMessage =
    error.response?.data?.Message || error.response?.data?.ExceptionMessage;
  const message =
    detailedError || genericMessage || error.message || 'Unknown ShipStation API Error';

  console.error(`[ShipStation] ${context} Error:`, message);
  throw new Error(message);
};

export const getWarehouses = async () => {
  try {
    const response = await shipStationAPI.get('/warehouses');
    return response.data;
  } catch (error) {
    handleApiError(error, 'getWarehouses');
  }
};

export const getCarriers = async () => {
  try {
    const response = await shipStationAPI.get('/carriers');
    return response.data;
  } catch (error) {
    handleApiError(error, 'getCarriers');
  }
};

export const getCarrierPackages = async (carrierId) => {
  try {
    const response = await shipStationAPI.get(`/carriers/${carrierId}/packages`);
    return response.data;
  } catch (error) {
    handleApiError(error, 'getCarrierPackages');
  }
};

export const getOrders = async (params = {}) => {
  try {
    const response = await shipStationAPI.get('/orders', { params });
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

export const getRateShoppers = async (params = {}) => {
  try {
    const queryParams = {
      sort_by: 'name',
      sort_dir: 'asc',
      ...params,
    };

    const response = await shipStationAPI.get('rate_shoppers', {
      params: queryParams,
    });
    return response.data;
  } catch (error) {
    handleApiError(error, 'getRateShoppers');
  }
};

// --- Fetch Freight Providers (LTL / Freight API) ---
export const getFreightProviders = async () => {
  try {
    const response = await shipStationAPI.get('/freight/provider_accounts');
    return response.data;
  } catch (error) {
    handleApiError(error, 'getFreightProviders');
  }
};

export const createLabel = async (labelPayload) => {
  try {
    const response = await shipStationAPI.post('/labels', labelPayload);
    return response.data;
  } catch (error) {
    handleApiError(error, 'createLabel');
  }
};

export const createLabelForShipment = async (shipmentId, labelPayload) => {
  try {
    const response = await shipStationAPI.post(
      `/labels/shipment/${shipmentId}`,
      labelPayload,
    );
    return response.data;
  } catch (error) {
    handleApiError(error, 'createLabelForShipment');
  }
};

export const createShipment = async (shipmentPayload) => {
  try {
    const response = await shipStationAPI.post('/shipments', shipmentPayload);
    return response.data;
  } catch (error) {
    handleApiError(error, 'createShipment');
  }
};

export const getShipmentById = async (shipmentId) => {
  try {
    const response = await shipStationAPI.get(
      `/shipments/${encodeURIComponent(shipmentId)}`,
    );
    return response.data;
  } catch (error) {
    handleApiError(error, 'getShipmentById');
  }
};

export const getShipments = async (params = {}) => {
  try {
    const response = await shipStationAPI.get('/shipments', { params });
    return response.data;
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
    ...restParams
  } = params;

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

      const response = await shipStationAPI.get('/shipments', {
        params: queryParams,
      });
      const data = response.data || {};
      const batch = Array.isArray(data.shipments) ? data.shipments : [];

      collected.push(...batch);
      totalPages = Number(data.pages) || 1;
      totalFromApi = Number(data.total) || collected.length;

      if (!shouldFetchAll || batch.length === 0) break;
      currentPage += 1;
    }

    return { collected, totalPages, totalFromApi };
  };

  try {
    let result;
    let filteredServerSide = true;

    // ShipStation API v2 expects `se-<id>` for store_id on /v2/shipments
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
    return response.data;
  } catch (error) {
    handleApiError(error, 'restoreShipment');
  }
};

export const getLabelByExternalId = async (externalShipmentId) => {
  try {
    const query = new URLSearchParams({ label_download_type: 'url' }).toString();
    const response = await shipStationAPI.get(
      `/labels/external_shipment_id/${encodeURIComponent(externalShipmentId)}?${query}`,
    );
    return response.data;
  } catch (error) {
    handleApiError(error, 'getLabelByExternalId');
  }
};

export const fetchLabelBufferAsBase64 = async (url) => {
  try {
    const response = await axios.get(url, {
      headers: { 'api-key': apiKey },
      responseType: 'arraybuffer',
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
    return response.data;
  } catch (error) {
    handleApiError(error, 'voidLabel');
  }
};

export const connectUpsCarrier = async (payload) => {
  try {
    const response = await shipStationAPI.post('/connections/carriers/ups', payload);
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
    const response = await shipStationAPI.get('/tags');
    return response.data;
  } catch (error) {
    handleApiError(error, 'getTags');
  }
};

// ShipStation API v2 uses POST /v2/tags/{tag_name} (accepts string or { name })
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
    const response = await shipStationAPI.get('/environment/webhooks');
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

// Fetches all shipments from a ShipStation v2 webhook `resource_url` (handles multi-page batches)
export const fetchWebhookShipments = async (resourceUrl) => {
  let parsedUrl;
  try {
    parsedUrl = new URL(resourceUrl);
  } catch {
    throw new Error('Invalid webhook resource_url.');
  }

  // SSRF guard: strictly allow ShipStation HTTPS hosts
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
      // Single shipment object response
      shipments.push(data);
      nextUrl = null;
    } else {
      nextUrl = null;
    }
  }

  return shipments;
};