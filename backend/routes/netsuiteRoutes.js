import express from 'express';
import {
    syncAllOrdersBackground,
    getRecordMetadata,
    getSalesOrdersByLocation,
    getAllOrders,
    getOrderById,
    createOrder,
    updateOrderById,
    deleteOrderById,
    fulfillOrderById,
    getOrderFulfillments,
    getFulfillmentById,
    updateFulfillmentById,
    deleteFulfillmentById,
    getAllRecords,
    getRecordById,
    createRecord,
    updateRecord,
    deleteRecord,
} from '../controllers/netsuiteController.js';

const router = express.Router();

/**
 * @route   GET /api/netsuite/sync/sales-orders
 * @desc    Triggers a background process to sync all NetSuite Sales Orders to MongoDB
 * @access  Private
 */
router.get('/sync/sales-orders', syncAllOrdersBackground);

/**
 * @route   GET /api/netsuite/metadata/:recordType
 * @desc    Get OpenAPI/Swagger Schema mapping for a record type
 * @access  Private
 */
router.get('/metadata/:recordType', getRecordMetadata);

/**
 * @route   GET /api/netsuite/salesOrder/location/:locationId
 * @desc    Get all Sales Orders strictly filtered by a location/warehouse ID
 * @access  Private
 */
router.get('/salesOrder/location/:locationId', getSalesOrdersByLocation);

// =====================================================================
// SALES ORDER & TRANSFER ORDER CRUD + FULFILLMENT ROUTES
// =====================================================================

/**
 * @route   GET /api/netsuite/orders
 * @desc    Get combined Sales Orders and Transfer Orders (SuiteQL)
 * @access  Private
 */
router.get('/orders', getAllOrders);

/**
 * @route   POST /api/netsuite/orders
 * @desc    Create a new Sales Order or Transfer Order in NetSuite
 * @access  Private
 */
router.post('/orders', createOrder);

/**
 * @route   GET /api/netsuite/orders/:id
 * @desc    Dynamically determine order type (by internal ID or tranId) and fetch full expanded REST record
 * @access  Private
 */
router.get('/orders/:id', getOrderById);

/**
 * @route   PATCH /api/netsuite/orders/:id
 * @desc    Update an existing Sales Order or Transfer Order by its ID or tranId
 * @access  Private
 */
router.patch('/orders/:id', updateOrderById);

/**
 * @route   DELETE /api/netsuite/orders/:id
 * @desc    Delete a Sales Order or Transfer Order in NetSuite by its ID or tranId
 * @access  Private
 */
router.delete('/orders/:id', deleteOrderById);

/**
 * @route   POST /api/netsuite/orders/:id/fulfill
 * @desc    Transform a Sales Order or Transfer Order into an Item Fulfillment with tracking numbers
 * @access  Private
 */
router.post('/orders/:id/fulfill', fulfillOrderById);

/**
 * @route   GET /api/netsuite/orders/:id/fulfillments
 * @desc    List all Item Fulfillments linked to a Sales Order or Transfer Order
 * @access  Private
 */
router.get('/orders/:id/fulfillments', getOrderFulfillments);

// =====================================================================
// ITEM FULFILLMENT CRUD ROUTES
// =====================================================================

/**
 * @route   GET /api/netsuite/fulfillments/:fulfillmentId
 * @desc    Fetch a single expanded Item Fulfillment record from NetSuite
 * @access  Private
 */
router.get('/fulfillments/:fulfillmentId', getFulfillmentById);

/**
 * @route   PATCH /api/netsuite/fulfillments/:fulfillmentId
 * @desc    Update an existing Item Fulfillment (shipStatus, tracking, packages, cost, memo)
 * @access  Private
 */
router.patch('/fulfillments/:fulfillmentId', updateFulfillmentById);

/**
 * @route   DELETE /api/netsuite/fulfillments/:fulfillmentId
 * @desc    Delete/void an Item Fulfillment record in NetSuite
 * @access  Private
 */
router.delete('/fulfillments/:fulfillmentId', deleteFulfillmentById);

// =====================================================================
// GENERIC WILDCARD ROUTES (Must ALWAYS be at the bottom of the file)
// =====================================================================

router.get('/:recordType', getAllRecords);
router.get('/:recordType/:id', getRecordById);
router.post('/:recordType', createRecord);
router.patch('/:recordType/:id', updateRecord);
router.delete('/:recordType/:id', deleteRecord);

export default router;