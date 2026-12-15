import api from './api';

export const getRecords = async (recordType, query = '') => {
  const qs = query ? (query.startsWith('?') ? query : `?${query}`) : '';
  const response = await api.get(`/netsuite/${recordType}${qs}`);
  return response.data?.data ?? response.data;
};

export const getRecordById = async (recordType, id, forceRefresh = false) => {
  const qs = forceRefresh ? '?refresh=true' : '';
  const response = await api.get(`/netsuite/${recordType}/${encodeURIComponent(id)}${qs}`);
  return response.data?.data ?? response.data;
};

export const createRecord = async (recordType, payload) => {
  const response = await api.post(`/netsuite/${recordType}`, payload);
  return response.data?.data ?? response.data;
};

export const updateRecord = async (recordType, id, payload) => {
  const response = await api.patch(
    `/netsuite/${recordType}/${encodeURIComponent(id)}`,
    payload,
  );
  return response.data?.data ?? response.data;
};

export const deleteRecord = async (recordType, id) => {
  const response = await api.delete(
    `/netsuite/${recordType}/${encodeURIComponent(id)}`,
  );
  return response.data?.data ?? response.data;
};

export const fulfillOrder = async (orderIdOrTranId, fulfillmentPayload) => {
  const response = await api.post(
    `/netsuite/orders/${encodeURIComponent(orderIdOrTranId)}/fulfill`,
    fulfillmentPayload,
  );
  return response.data?.data ?? response.data;
};

export const getOrderFulfillments = async (orderIdOrTranId, forceRefresh = false) => {
  const qs = forceRefresh ? '?refresh=true' : '';
  const response = await api.get(
    `/netsuite/orders/${encodeURIComponent(orderIdOrTranId)}/fulfillments${qs}`,
  );
  return response.data?.data ?? response.data;
};

export const getFulfillmentById = async (fulfillmentId, forceRefresh = false) => {
  const qs = forceRefresh ? '?refresh=true' : '';
  const response = await api.get(
    `/netsuite/fulfillments/${encodeURIComponent(fulfillmentId)}${qs}`,
  );
  return response.data?.data ?? response.data;
};

export const updateFulfillment = async (fulfillmentId, payload) => {
  const response = await api.patch(
    `/netsuite/fulfillments/${encodeURIComponent(fulfillmentId)}`,
    payload,
  );
  return response.data?.data ?? response.data;
};

export const deleteFulfillment = async (fulfillmentId) => {
  const response = await api.delete(
    `/netsuite/fulfillments/${encodeURIComponent(fulfillmentId)}`,
  );
  return response.data?.data ?? response.data;
};