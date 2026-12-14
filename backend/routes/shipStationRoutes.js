import express from 'express';
import {
  fetchLiveRates,
  getCheckoutRates,
  fetchWarehouses,
  // fetchStores,
  fetchShipmentsByStore,
  fetchShipmentById,
  syncActiveShipStationOrders,
  fetchCarriers,
  generateOrderLabel,
  createOrderShipment,
  updateOrderShipment,
  downloadOrderLabel,
  voidOrderLabel,
  cancelOrderShipment,
  fetchCarrierPackages,
  fetchRatesWithShipmentId,
  fetchRateShoppers,
  fetchFreightProviders,
  connectFreightProvider,
  updateFreightProviderCredentials,
  disconnectFreightProvider,
  fetchFreightQuotes,
  bookOrderFreightShipment,
  fetchFreightShipments,
  fetchFreightShipmentById,
  cancelOrderFreightShipment,
  fetchFreightShipmentDocuments,
  fetchFreightShipmentTracking,
  fetchFreightTrackingByNumber,
  splitOrderShipment,
} from '../controllers/shipStationController.js';
import {
  handleShipStationNewOrderWebhook,
  importSingleShipStationShipment,
  listShipStationWebhooks,
  registerThomasDamboWebhook,
  removeShipStationWebhook,
  importAllStoreShipments,
} from '../controllers/shipStationWebhookController.js';
import { protect, restrictTo } from '../middlewares/authMiddleware.js';

const router = express.Router();

// ==========================================
// PUBLIC WEBHOOK RECEIVER (NO JWT AUTH)
// Secured via SHIPSTATION_WEBHOOK_SECRET + *.shipstation.com URL check
// ==========================================
router.post('/webhooks/new-orders', handleShipStationNewOrderWebhook);

// All remaining ShipStation routes require COBRA authentication
router.use(protect);

// --- V2 Webhook Management (Admin Only) ---
router
  .route('/webhooks')
  .get(restrictTo('admin', 'super_admin'), listShipStationWebhooks);
router.post(
  '/webhooks/register',
  restrictTo('admin', 'super_admin'),
  registerThomasDamboWebhook,
);
router.delete(
  '/webhooks/:webhookId',
  restrictTo('admin', 'super_admin'),
  removeShipStationWebhook,
);

// --- Metadata & Lookups ---
router.route('/warehouses').get(fetchWarehouses);
// router.route('/stores').get(fetchStores);
router.get('/stores/:storeId/shipments', fetchShipmentsByStore);
router.post('/stores/:storeId/import-all', importAllStoreShipments);
router.route('/carriers').get(fetchCarriers);
router.route('/carriers/:carrierId/packages').get(fetchCarrierPackages);
router.route('/rate-shoppers').get(fetchRateShoppers);
router.route('/freight-providers').get(fetchFreightProviders); // Legacy alias

// --- V2 Freight (LTL) Provider Accounts, Quotes, Shipments, Documents & Tracking ---
router
  .route('/freight/provider-accounts')
  .get(fetchFreightProviders)
  .post(restrictTo('admin', 'super_admin'), connectFreightProvider);

router.put(
  '/freight/provider-accounts/:accountId/credentials',
  restrictTo('admin', 'super_admin'),
  updateFreightProviderCredentials,
);
router.delete(
  '/freight/provider-accounts/:accountId',
  restrictTo('admin', 'super_admin'),
  disconnectFreightProvider,
);

router.post('/freight/quotes', fetchFreightQuotes);
router.get('/freight/tracking', fetchFreightTrackingByNumber);

router
  .route('/freight/shipments')
  .get(fetchFreightShipments)
  .post(restrictTo('admin', 'super_admin', 'staff'), bookOrderFreightShipment);

router
  .route('/freight/shipments/:freightShipmentId')
  .get(fetchFreightShipmentById)
  .delete(
    restrictTo('admin', 'super_admin', 'staff'),
    cancelOrderFreightShipment,
  );

router.get(
  '/freight/shipments/:freightShipmentId/documents',
  fetchFreightShipmentDocuments,
);
router.get(
  '/freight/shipments/:freightShipmentId/tracking',
  fetchFreightShipmentTracking,
);

// --- Rate Fetching ---
router.post('/rates/live', fetchLiveRates);
router.post('/checkout/rates', getCheckoutRates);
router.post('/shipments/:shipmentId/get-rates', fetchRatesWithShipmentId);

// --- Two-Way Status Sync & Manual Import ---
router.post('/sync-orders', syncActiveShipStationOrders);
router.post(
  '/shipments/:shipmentId/import',
  restrictTo('admin', 'super_admin', 'staff'),
  importSingleShipStationShipment,
);

// --- Shipment Splitting ---
router.post('/shipments/:orderId/split', splitOrderShipment);

// --- Fulfillment & Logistics ---
router.get('/shipments/:shipmentId', fetchShipmentById);
router.post(
  '/label/:orderId',
  restrictTo('admin', 'super_admin', 'staff'),
  generateOrderLabel,
);
router.post(
  '/shipments/:orderId',
  restrictTo('admin', 'super_admin', 'staff'),
  createOrderShipment,
);
router.put(
  '/shipments/:orderId',
  restrictTo('admin', 'super_admin', 'staff'),
  updateOrderShipment,
);

// View/Download/Cancel/Void operations
router.get(
  '/labels/download/:orderId',
  restrictTo('admin', 'super_admin', 'staff'),
  downloadOrderLabel,
);
router.put(
  '/labels/void/:orderId',
  restrictTo('admin', 'super_admin', 'staff'),
  voidOrderLabel,
);
router.put(
  '/shipments/cancel/:orderId',
  restrictTo('admin', 'super_admin', 'staff'),
  cancelOrderShipment,
);

export default router;