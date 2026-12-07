import Inventory from '../models/Inventory.js';
import { catchAsync } from '../utils/catchAsync.js';
import AppError from '../utils/AppError.js';

// Helper: sanitize and validate ShipStation dimensions (in inches)
const normalizeDimensions = (body) => {
  const dimensionFields = ['length', 'width', 'height'];

  for (const field of dimensionFields) {
    if (Object.prototype.hasOwnProperty.call(body, field)) {
      const raw = body[field];

      if (raw === '' || raw === null || raw === undefined) {
        body[field] = 0;
      } else {
        const parsed = Number(raw);
        if (!Number.isFinite(parsed) || parsed < 0) {
          throw new AppError(
            `Invalid ${field} value. Dimensions must be a non-negative number in inches.`,
            400
          );
        }
        body[field] = parsed;
      }
    }
  }
};

// @desc    Create new inventory item
// @route   POST /api/v1/inventory
// @route   POST /api/v1/customers/:customerId/inventory
export const createInventory = catchAsync(async (req, res, next) => {
  // Support nested routing for specific customers
  if (!req.body.customer && req.params.customerId) {
    req.body.customer = req.params.customerId;
  }

  // PROACTIVE ERROR HANDLING: Prevent Duplicate Product Codes
  if (req.body.productCode) {
    const existingAsset = await Inventory.findOne({ productCode: req.body.productCode.trim() });
    if (existingAsset) {
      return next(new AppError(`The Product Code '${req.body.productCode}' is already in use. Please choose a unique identifier.`, 400));
    }
  }

  // Normalize length, width, and height before creation
  normalizeDimensions(req.body);

  // Automatically inject the initial baseline ledger entry if stock is provided
  if (req.body.available > 0 && (!req.body.auditLedger || req.body.auditLedger.length === 0)) {
    req.body.auditLedger = [{
      event: 'Baseline Audit Intake',
      referenceId: `SYS-REC-${req.body.productCode || req.body.sku || 'NEW'}`,
      quantityDelta: req.body.available
    }];
  }

  const inventory = await Inventory.create(req.body);

  // Populate relational data (including locations array)
  await inventory.populate([
    { path: 'customer', select: 'customerName' },
    { path: 'division', select: 'divisionName divisionCode' },
    { path: 'category1', select: 'categoryName hierarchyDepth' },
    { path: 'category2', select: 'categoryName hierarchyDepth' },
    { path: 'category3', select: 'categoryName hierarchyDepth' },
    { path: 'locations', select: 'designation storageCategory level' }
  ]);

  res.status(201).json({
    status: 'success',
    data: { inventory }
  });
});

// @desc    Get all inventory
// @route   GET /api/v1/inventory
// @route   GET /api/v1/customers/:customerId/inventory
export const getAllInventory = catchAsync(async (req, res, next) => {
  let filter = {};
  if (req.params.customerId) {
    filter = { customer: req.params.customerId };
  }

  const inventory = await Inventory.find(filter)
    .populate('customer', 'customerName')
    .populate('division', 'divisionName')
    .populate('category1', 'categoryName')
    .populate('category2', 'categoryName')
    .populate('category3', 'categoryName')
    .populate('locations', 'designation storageCategory level')
    .sort('-createdAt');

  res.status(200).json({
    status: 'success',
    results: inventory.length,
    data: { inventory }
  });
});

// @desc    Get single inventory item by ID
// @route   GET /api/v1/inventory/:id
export const getInventoryById = catchAsync(async (req, res, next) => {
  const inventory = await Inventory.findById(req.params.id)
    .populate('customer', 'customerName contactEmail')
    .populate('division', 'divisionName divisionCode')
    .populate('category1', 'categoryName')
    .populate('category2', 'categoryName')
    .populate('category3', 'categoryName')
    .populate('locations', 'designation storageCategory level');

  if (!inventory) {
    return next(new AppError('No inventory item found with that ID', 404));
  }

  res.status(200).json({
    status: 'success',
    data: { inventory }
  });
});

// @desc    Update inventory item
// @route   PUT /api/v1/inventory/:id
export const updateInventory = catchAsync(async (req, res, next) => {
  // PROACTIVE ERROR HANDLING: Prevent stealing another item's Product Code
  if (req.body.productCode) {
    const duplicate = await Inventory.findOne({ 
      productCode: req.body.productCode.trim(), 
      _id: { $ne: req.params.id }
    });

    if (duplicate) {
      return next(new AppError(`The Product Code '${req.body.productCode}' is already assigned to a different inventory asset.`, 400));
    }
  }

  const inventoryToUpdate = await Inventory.findById(req.params.id);
  if (!inventoryToUpdate) {
    return next(new AppError('No inventory item found with that ID', 404));
  }

  // Normalize length, width, and height before applying updates
  normalizeDimensions(req.body);

  // Handle manual stock adjustments pushing to the ledger
  if (req.body.available !== undefined && req.body.available !== inventoryToUpdate.available) {
    const delta = req.body.available - inventoryToUpdate.available;

    inventoryToUpdate.auditLedger.push({
      event: req.body.updateReason || 'Manual Adjustment',
      referenceId: req.body.updateReference || `ADJ-${Date.now().toString().slice(-6)}`,
      quantityDelta: delta
    });

    inventoryToUpdate.lastAuditedAt = Date.now();
    if (req.user && req.user.name) {
      inventoryToUpdate.lastAuditedBy = req.user.name;
    }
  }

  // Update other fields natively
  Object.assign(inventoryToUpdate, req.body);
  await inventoryToUpdate.save();

  await inventoryToUpdate.populate([
    { path: 'customer', select: 'customerName' },
    { path: 'division', select: 'divisionName' },
    { path: 'category1', select: 'categoryName' },
    { path: 'category2', select: 'categoryName' },
    { path: 'category3', select: 'categoryName' },
    { path: 'locations', select: 'designation storageCategory level' }
  ]);

  res.status(200).json({
    status: 'success',
    data: { inventory: inventoryToUpdate }
  });
});

// @desc    Delete inventory item
// @route   DELETE /api/v1/inventory/:id
export const deleteInventory = catchAsync(async (req, res, next) => {
  const inventory = await Inventory.findByIdAndDelete(req.params.id);

  if (!inventory) {
    return next(new AppError('No inventory item found with that ID', 404));
  }

  res.status(204).json({
    status: 'success',
    data: null
  });
});

// @desc    Get single inventory item by Division ID and Corporate SKU
// @route   GET /api/v1/inventory/lookup/division/:divisionId/sku/:corporateSku
export const getInventoryByDivisionAndCorporateSku = catchAsync(async (req, res, next) => {
  const { divisionId, corporateSku } = req.params;

  if (!divisionId || !corporateSku) {
    return next(new AppError('Please provide both division ID and Corporate SKU', 400));
  }

  // Use case-insensitive regex for the SKU to prevent mismatch errors
  const inventory = await Inventory.findOne({ 
    division: divisionId, 
    corporateSku: { $regex: new RegExp(`^${corporateSku.trim()}$`, 'i') } 
  })
    .populate('customer', 'customerName contactEmail')
    .populate('division', 'divisionName divisionCode')
    .populate('category1', 'categoryName')
    .populate('category2', 'categoryName')
    .populate('category3', 'categoryName')
    .populate('locations', 'designation storageCategory level');

  if (!inventory) {
    return next(new AppError(`No inventory item found for Corporate SKU '${corporateSku}' in the specified division.`, 404));
  }

  res.status(200).json({
    status: 'success',
    data: { inventory }
  });
});