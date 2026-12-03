import express from 'express';
import { 
    fetchLiveRates, 
    getCheckoutRates,
    fetchWarehouses, 
    fetchCarriers, 
    generateOrderLabel,
    createOrderShipment,
    downloadOrderLabel,
    voidOrderLabel,
    cancelOrderShipment,
    fetchCarrierPackages,
    fetchRatesWithShipmentId,
    fetchRateShoppers,
    fetchFreightProviders,
    fetchShipmentById,
    updateOrderShipment
} from '../controllers/shipStationController.js';
import { protect, restrictTo } from '../middlewares/authMiddleware.js';

const router = express.Router();


// All ShipStation routes require authentication
router.use(protect);


// Get all warehouses, carriers & rate shoppers
router.route('/warehouses').get(fetchWarehouses);
router.route('/carriers').get(fetchCarriers);
router.route('/carriers/:carrierId/packages').get(fetchCarrierPackages);
router.route('/rate-shoppers').get(fetchRateShoppers); 


router.route('/freight-providers').get(fetchFreightProviders);

// --- Rate Fetching ---
// POST route to accept live frontend data
router.post('/rates/live', fetchLiveRates);
router.post('/checkout/rates', getCheckoutRates);


// NEW: POST rate explicitly by shipmentId matching v2 rate_options specification
router.post('/shipments/:shipmentId/get-rates', fetchRatesWithShipmentId);

// --- Fulfillment & Logistics ---
// Restrict to admins and staff members
router.post('/label/:orderId', restrictTo('admin', 'super_admin', 'staff'), generateOrderLabel);

router.post('/shipments/:orderId', restrictTo('admin', 'super_admin', 'staff'), createOrderShipment);

router.get('/shipments/:shipmentId', restrictTo('admin', 'super_admin', 'staff'), fetchShipmentById);
router.put(
  '/shipments/:orderId',
  restrictTo('admin', 'super_admin', 'staff'),
  updateOrderShipment,
);

// View/Download/Cancel/Void operations
router.get('/labels/download/:orderId', restrictTo('admin', 'super_admin', 'staff'), downloadOrderLabel);
router.put('/labels/void/:orderId', restrictTo('admin', 'super_admin', 'staff'), voidOrderLabel);
router.put('/shipments/cancel/:orderId', restrictTo('admin', 'super_admin', 'staff'), cancelOrderShipment);

export default router;