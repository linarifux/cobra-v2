import mongoose from 'mongoose';
import Order from '../models/Order.js';
import Customer from '../models/Customer.js';
import Division from '../models/Division.js';
import Inventory from '../models/Inventory.js';
import Carrier from '../models/Carrier.js';
import ProcessingCharge from '../models/ProcessingCharge.js';
import Shipment from '../models/Shipment.js';
import { catchAsync } from '../utils/catchAsync.js';
import AppError from '../utils/AppError.js';
import {
  clearShipStationServiceCache,
  listWebhooks,
  createWebhook,
  deleteWebhook,
  fetchWebhookShipments,
  getShipmentById,
  getShipmentsByStoreId,
  getLabelsByShipmentId,
} from '../services/shipStationService.js';
import { syncShipmentDivisionTag } from './shipStationController.js';
import {
  getOwnerEmail,
  sendOwnerNewOrderEmail,
} from '../utils/emailService.js';

const DEFAULT_STORE_ID = '5008728';
const BACKORDER_SKUS = new Set(['TD-1200']);

// Prevents duplicate concurrent full-store backfills from colliding
const activeStoreBackfills = new Map();

const cleanEnvValue = (val) =>
  String(val ?? '')
    .replace(/^['"]|['"]$/g, '')
    .trim();

const getTargetStoreId = () =>
  cleanEnvValue(process.env.THOMAS_DAMBO_WOO_STORE_ID || DEFAULT_STORE_ID);

const normalizeStoreId = (val) =>
  cleanEnvValue(val).replace(/^se-/i, '');

const normalizeOrderRef = (val) =>
  String(val || '')
    .trim()
    .replace(/^#+/, '')
    .toLowerCase();

const hasBackorderSku = (items = []) =>
  Array.isArray(items) &&
  items.some((item) =>
    BACKORDER_SKUS.has(String(item?.sku || '').trim().toUpperCase()),
  );

// Safely checks whether Order.status schema enum accepts 'Backorder' before writing it
const supportsBackorderOrderStatus = () => {
  const enumValues = Order.schema?.path('status')?.enumValues;
  return (
    !Array.isArray(enumValues) ||
    enumValues.length === 0 ||
    enumValues.includes('Backorder')
  );
};

// Safely parses ShipStation v2 monetary objects ({ currency, amount }) or numeric primitives
const parseMoneyValue = (val) => {
  if (val === undefined || val === null) return 0;
  if (typeof val === 'object') {
    const nested = Number(val.amount ?? val.value ?? 0);
    return Number.isFinite(nested) ? nested : 0;
  }
  const num = Number(val);
  return Number.isFinite(num) ? num : 0;
};

const checkIfInternational = (countryStr) => {
  if (!countryStr) return false;
  const normalized = String(countryStr).trim().toUpperCase();
  return ![
    'US',
    'USA',
    'UNITED STATES',
    'UNITED STATES OF AMERICA',
  ].includes(normalized);
};

const convertWeightToOunces = (weightObj) => {
  if (!weightObj) return 0;
  const val = Number(weightObj.value ?? weightObj.amount ?? 0);
  if (!val || Number.isNaN(val)) return 0;

  const unit = String(weightObj.unit || weightObj.units || 'ounce')
    .toLowerCase()
    .trim();

  if (unit.startsWith('pound') || unit === 'lb' || unit === 'lbs') {
    return val * 16;
  }
  if (unit.startsWith('kilogram') || unit === 'kg' || unit === 'kgs') {
    return val * 35.274;
  }
  if (unit.startsWith('gram') || unit === 'g') {
    return val * 0.035274;
  }
  return val; // ounce / oz
};

const mapShipStationStatusToCobra = (rawStatus) => {
  const s = String(rawStatus || 'pending').toLowerCase().trim();
  if (s === 'cancelled' || s === 'canceled') return 'Cancelled';
  if (s === 'delivered') return 'Delivered';
  if (s === 'label_purchased' || s === 'shipped') return 'Shipped';
  if (s === 'on_hold' || s === 'hold') return 'Hold';
  return 'New';
};

// Derive default package dimensions (in inches) from matched inventory item dimensions
const deriveDefaultPackageDimensions = (mappedItems = []) => {
  let maxLength = 0;
  let maxWidth = 0;
  let stackedHeight = 0;

  mappedItems.forEach((item) => {
    const l = Number(item._length) || 0;
    const w = Number(item._width) || 0;
    const h = Number(item._height) || 0;
    const qty = Math.max(1, Number(item.quantity) || 1);

    if (l > maxLength) maxLength = l;
    if (w > maxWidth) maxWidth = w;
    if (h > 0) stackedHeight += h * qty;
  });

  return {
    length: maxLength > 0 ? Number(maxLength.toFixed(2)) : 10,
    width: maxWidth > 0 ? Number(maxWidth.toFixed(2)) : 10,
    height: stackedHeight > 0 ? Number(stackedHeight.toFixed(2)) : 10,
  };
};

// Collision-safe sequential orderNumber generator (safe for backdated/backorder imports)
const generateOrderNumber = async () => {
  const currentYear = new Date().getFullYear();
  const prefix = `COB-${currentYear}-`;

  const latestOrder = await Order.findOne({
    orderNumber: { $regex: `^COB-${currentYear}-\\d+` },
  })
    .select('orderNumber')
    .sort({ orderNumber: -1 })
    .lean();

  let nextSequence = 135051;

  if (latestOrder?.orderNumber) {
    const match = latestOrder.orderNumber.match(/^COB-\d{4}-(\d+)/);
    const latestSequenceStr = match ? match[1] : null;

    if (latestSequenceStr && !isNaN(latestSequenceStr)) {
      const currentSerial = parseInt(latestSequenceStr, 10);
      nextSequence =
        currentSerial < 135000 ? 135000 + currentSerial + 1 : currentSerial + 1;
    }
  }

  let candidate = `${prefix}${String(nextSequence).padStart(6, '0')}`;
  while (await Order.exists({ orderNumber: candidate })) {
    nextSequence += 1;
    candidate = `${prefix}${String(nextSequence).padStart(6, '0')}`;
  }

  return candidate;
};

// Dynamic COBRA processing fee calculator (accepts optional preloaded config for batch speed)
const calculateProcessingFeesForCustomer = async ({
  customerId,
  totalWeightOunces,
  items,
  totalBoxes,
  isRushOrder = false,
  isInternational = false,
  preloadedConfig = null,
}) => {
  let config = preloadedConfig || {};
  if (!preloadedConfig && customerId) {
    const dbConfig = await ProcessingCharge.findOne({
      customer: customerId,
      isActive: true,
    }).lean();
    if (dbConfig) config = dbConfig;
  }

  const cfgBaseUpTo10 = Number(config.baseFeeUpTo10lbs) || 0;
  const cfgBase11To20 = Number(config.baseFee11To20lbs) || 0;
  const cfgWeight = Number(config.weightSurcharge) || 0;
  const cfgLineItem = Number(config.lineItemSurcharge) || 0;
  const cfgPackage = Number(config.packageSurcharge) || 0;
  const cfgPiece = Number(config.pieceSurcharge) || 0;
  const cfgCarton = Number(config.cartonSurcharge) || 0;
  const cfgPallet = Number(config.palletProcessingFee) || 0;
  const cfgRush = Number(config.rushSurcharge) || 0;
  const cfgIntl = Number(config.internationalSurcharge) || 0;

  const weightLbs = (Number(totalWeightOunces) || 0) / 16;
  const lineItemsCount = Array.isArray(items) ? items.length : 0;
  const packageCount = Number(totalBoxes) || 1;
  const totalPieces = Array.isArray(items)
    ? items.reduce((sum, i) => sum + (Number(i.quantity) || 0), 0)
    : 0;

  const round2 = (n) => Math.round(n * 100) / 100;

  const baseFee = round2(weightLbs <= 10 ? cfgBaseUpTo10 : cfgBase11To20);
  const weightSurcharge = round2(
    weightLbs > 20 ? (weightLbs - 20) * cfgWeight : 0,
  );
  const lineItemSurcharge = round2(
    lineItemsCount > 3 ? (lineItemsCount - 3) * cfgLineItem : 0,
  );
  const packageSurcharge = round2(
    packageCount > 1 ? (packageCount - 1) * cfgPackage : 0,
  );
  const pieceSurcharge = round2(totalPieces * cfgPiece);
  const cartonSurcharge = round2(0 * cfgCarton);
  const palletFee = round2(0 * cfgPallet);
  const rushFee = round2(isRushOrder ? cfgRush : 0);
  const internationalFee = round2(isInternational ? cfgIntl : 0);

  const totalProcessingFee = round2(
    baseFee +
      weightSurcharge +
      lineItemSurcharge +
      packageSurcharge +
      pieceSurcharge +
      cartonSurcharge +
      palletFee +
      rushFee +
      internationalFee,
  );

  return {
    baseFee,
    weightSurcharge,
    lineItemSurcharge,
    packageSurcharge,
    pieceSurcharge,
    cartonSurcharge,
    palletFee,
    rushFee,
    internationalFee,
    totalProcessingFee,
  };
};

// Match ShipStation carrier/service against the division's active COBRA carriers
const resolveDivisionCarrier = async (
  divisionId,
  shipment,
  preloadedCarriers = null,
) => {
  const divisionCarriers =
    preloadedCarriers ||
    (await Carrier.find({
      division: divisionId,
      isActive: true,
    })
      .sort({ orderOfServices: 1, carrierType: 1 })
      .lean());

  const ssCarrierId = shipment.carrier_id || '';
  const ssServiceCode =
    shipment.service_code || shipment.requested_shipment_service || '';

  let matchedCarrier = divisionCarriers.find(
    (c) => ssCarrierId && String(c.shipStationId) === String(ssCarrierId),
  );

  if (!matchedCarrier && ssServiceCode) {
    matchedCarrier = divisionCarriers.find((c) =>
      (c.enabledServices || []).some(
        (s) => s.isActive && s.serviceCode === ssServiceCode,
      ),
    );
  }

  if (!matchedCarrier && divisionCarriers.length > 0) {
    matchedCarrier = divisionCarriers[0];
  }

  const matchedService =
    matchedCarrier?.enabledServices?.find(
      (s) => s.isActive && s.serviceCode === ssServiceCode,
    ) || matchedCarrier?.enabledServices?.find((s) => s.isActive);

  return {
    carrierId: matchedCarrier?._id || undefined,
    carrierType: matchedCarrier?.carrierType || shipment.carrier_code || 'ups',
    serviceCode:
      matchedService?.serviceCode || ssServiceCode || 'ups_ground',
    shipStationId: matchedCarrier?.shipStationId || ssCarrierId || '',
  };
};

// Extract tracking, label ID & billed cost when backfilling already-shipped orders
const resolveShippedLabelDetails = async (shipment) => {
  const shipmentId = shipment.shipment_id || shipment.shipmentId;
  const pkgTracking = Array.isArray(shipment.packages)
    ? shipment.packages
        .map((p) => p?.tracking_number || p?.trackingNumber)
        .filter(Boolean)
    : [];
  const directTracking =
    shipment.tracking_number || shipment.trackingNumber || '';

  let trackingNumbers =
    pkgTracking.length > 0
      ? pkgTracking
      : directTracking
        ? [String(directTracking).trim()]
        : [];
  let labelId = shipment.label_id || shipment.labelId || null;
  let shippingCost =
    parseMoneyValue(shipment.shipment_cost ?? shipment.shipping_cost ?? 0) +
    parseMoneyValue(shipment.insurance_cost ?? 0);
  let shipDate = shipment.ship_date || null;

  if (shipmentId && (trackingNumbers.length === 0 || !labelId || shippingCost <= 0)) {
    try {
      const resp = await getLabelsByShipmentId(shipmentId);
      const list = Array.isArray(resp?.labels) ? resp.labels : [];
      const activeLabel = list.find((l) => l && l.voided !== true) || null;
      if (activeLabel) {
        if (!labelId) labelId = activeLabel.label_id || activeLabel.labelId || null;
        if (trackingNumbers.length === 0) {
          const lblPkgTracking = Array.isArray(activeLabel.packages)
            ? activeLabel.packages
                .map((p) => p?.tracking_number || p?.trackingNumber)
                .filter(Boolean)
            : [];
          const lblDirect =
            activeLabel.tracking_number || activeLabel.trackingNumber || '';
          trackingNumbers =
            lblPkgTracking.length > 0
              ? lblPkgTracking
              : lblDirect
                ? [String(lblDirect).trim()]
                : [];
        }
        if (shippingCost <= 0) {
          shippingCost =
            parseMoneyValue(activeLabel.shipment_cost ?? 0) +
            parseMoneyValue(activeLabel.insurance_cost ?? 0);
        }
        if (!shipDate && activeLabel.ship_date) {
          shipDate = activeLabel.ship_date;
        }
      }
    } catch {
      // Non-fatal: still import the order even if label lookup fails
    }
  }

  return {
    labelId,
    trackingNumber: [...new Set(trackingNumbers.map((t) => String(t).trim()))].join(', '),
    shippingCost: Math.round(shippingCost * 100) / 100,
    shipDate,
  };
};

// Core import routine for a single ShipStation v2 shipment (tags TD-1200 WooCommerce orders as Backorders & alerts OWNER_EMAIL)
const importShipStationShipmentToCobra = async (
  shipment,
  options = {},
  batchContext = null,
) => {
  const customerId = cleanEnvValue(process.env.THOMAS_DAMBO_CUSTOMER_ID);
  const envDivisionId = cleanEnvValue(process.env.THOMAS_DAMBO_DIVISION_ID);
  const divisionId =
    options?.divisionId && mongoose.Types.ObjectId.isValid(options.divisionId)
      ? String(options.divisionId).trim()
      : envDivisionId;
  const overrideTagName = String(options?.tagName || '').trim();
  const includeCancelled = Boolean(options?.includeCancelled);
  const targetStoreId = normalizeStoreId(options?.storeId || getTargetStoreId());

  if (!customerId || !divisionId) {
    throw new AppError(
      'THOMAS_DAMBO_CUSTOMER_ID and THOMAS_DAMBO_DIVISION_ID must be configured in .env.',
      500,
    );
  }

  if (
    !mongoose.Types.ObjectId.isValid(customerId) ||
    !mongoose.Types.ObjectId.isValid(divisionId)
  ) {
    throw new AppError(
      'THOMAS_DAMBO_CUSTOMER_ID or THOMAS_DAMBO_DIVISION_ID is not a valid MongoDB ObjectId.',
      500,
    );
  }

  const shipmentId = shipment.shipment_id || shipment.shipmentId;
  if (!shipmentId) {
    return { status: 'skipped', reason: 'Missing shipment_id' };
  }

  const ssStatus = String(
    shipment.shipment_status || shipment.shipmentStatus || 'pending',
  ).toLowerCase();

  if ((ssStatus === 'cancelled' || ssStatus === 'canceled') && !includeCancelled) {
    return { status: 'skipped', shipmentId, reason: 'Shipment is cancelled' };
  }

  // Verify store ID when exposed on the shipment payload
  const rawStoreId =
    shipment.store_id ??
    shipment.storeId ??
    shipment.advanced_options?.store_id;

  if (
    rawStoreId !== undefined &&
    rawStoreId !== null &&
    rawStoreId !== '' &&
    normalizeStoreId(rawStoreId) !== targetStoreId
  ) {
    return {
      status: 'skipped',
      shipmentId,
      reason: `Store mismatch (${rawStoreId} !== ${targetStoreId})`,
    };
  }

  const legacyNumber = String(
    shipment.shipment_number ||
      shipment.external_shipment_id ||
      shipmentId,
  ).trim();
  const normLegacy = normalizeOrderRef(legacyNumber);
  const normShipmentId = String(shipmentId).trim().toLowerCase();

  // Fast-path O(1) duplicate check when running inside a batch backfill
  if (batchContext) {
    const existingHit =
      batchContext.existingBySsId.get(normShipmentId) ||
      (normLegacy ? batchContext.existingByLegacy.get(normLegacy) : null);

    if (existingHit) {
      return {
        status: 'duplicate',
        shipmentId,
        orderId: existingHit._id,
        orderNumber: existingHit.orderNumber,
        legacyNumber: existingHit.legacyNumber || legacyNumber,
      };
    }
  } else {
    // Single-import idempotency check (matches with or without leading `#`)
    const legacyVariants = [
      ...new Set([
        legacyNumber,
        legacyNumber.replace(/^#+/, ''),
        `#${legacyNumber.replace(/^#+/, '')}`,
      ]),
    ];
    const existingOrder = await Order.findOne({
      $or: [
        { 'shipstationDetails.orderId': shipmentId },
        {
          legacyNumber: { $in: legacyVariants },
          customer: customerId,
          orderSource: 'WOOCOMMERCE',
        },
      ],
    }).populate('division', 'divisionName divisionCode tagName');

    if (existingOrder) {
      let appliedDivisionTag = null;
      try {
        appliedDivisionTag = await syncShipmentDivisionTag(
          shipmentId,
          existingOrder,
          shipment.tags || [],
          overrideTagName,
        );
      } catch (tagErr) {
        console.warn(
          `[WooCommerce Tag Sync Warning] Existing Order ${existingOrder.orderNumber}:`,
          tagErr.message,
        );
      }

      return {
        status: 'duplicate',
        shipmentId,
        orderId: existingOrder._id,
        orderNumber: existingOrder.orderNumber,
        legacyNumber: existingOrder.legacyNumber || legacyNumber,
        appliedDivisionTag,
      };
    }
  }

  const customer =
    batchContext?.customer || (await Customer.findById(customerId).lean());
  if (!customer) {
    throw new AppError(
      `Customer not found for THOMAS_DAMBO_CUSTOMER_ID (${customerId}).`,
      500,
    );
  }

  const division =
    batchContext?.division ||
    (await Division.findById(divisionId)
      .select('divisionName divisionCode tagName')
      .lean());

  const divisionInventory =
    batchContext?.divisionInventory ||
    (await Inventory.find({
      customer: customerId,
      division: divisionId,
    }).lean());

  const findInventoryMatch = (sku) => {
    if (!sku) return null;
    const norm = String(sku).trim().toLowerCase();
    if (batchContext?.inventoryBySku) {
      return batchContext.inventoryBySku.get(norm) || null;
    }
    return divisionInventory.find(
      (inv) =>
        String(inv.sku || '').trim().toLowerCase() === norm ||
        String(inv.corporateSku || '').trim().toLowerCase() === norm ||
        String(inv.productCode || '').trim().toLowerCase() === norm,
    );
  };

  // Map line items safely
  const rawItems = Array.isArray(shipment.items) ? shipment.items : [];
  const enrichedItems = rawItems.map((item) => {
    const rawSku = String(
      item.sku || item.external_order_item_id || 'UNKNOWN',
    ).trim();
    const matchedStock = findInventoryMatch(rawSku);

    const quantity = Number(item.quantity) || 1;
    const unitPrice =
      matchedStock?.unitCost !== undefined && matchedStock?.unitCost !== null
        ? parseMoneyValue(matchedStock.unitCost)
        : parseMoneyValue(item.unit_price ?? item.price ?? 0);
    const weightOz =
      matchedStock?.weight !== undefined && matchedStock?.weight !== null
        ? Number(matchedStock.weight) || 0
        : convertWeightToOunces(item.weight);

    return {
      sku: matchedStock?.sku || rawSku,
      name: matchedStock?.itemName || item.name || 'WooCommerce Item',
      quantity,
      unitPrice,
      totalPrice: Math.round(unitPrice * quantity * 100) / 100,
      weight: Number.isFinite(weightOz) ? weightOz : 0,
      _length: Number(matchedStock?.length) || 0,
      _width: Number(matchedStock?.width) || 0,
      _height: Number(matchedStock?.height) || 0,
    };
  });

  const defaultDims = deriveDefaultPackageDimensions(enrichedItems);

  const mappedItems = enrichedItems.map(
    ({ _length, _width, _height, ...orderItem }) => orderItem,
  );

  // Backorder check: WooCommerce order containing SKU TD-1200
  const containsBackorderSku =
    hasBackorderSku(rawItems) || hasBackorderSku(mappedItems);

  // Map packages & compute operational weight in ounces
  const rawPackages = Array.isArray(shipment.packages) ? shipment.packages : [];
  const derivedItemWeightOz = mappedItems.reduce(
    (sum, i) => sum + Number(i.weight || 0) * Number(i.quantity || 1),
    0,
  );

  const mappedPackages =
    rawPackages.length > 0
      ? rawPackages.map((pkg) => {
          const pkgWeightOz = convertWeightToOunces(pkg.weight);
          const pkgLength = Number(pkg.dimensions?.length);
          const pkgWidth = Number(pkg.dimensions?.width);
          const pkgHeight = Number(pkg.dimensions?.height);

          return {
            packageCode: pkg.package_code || 'package',
            weightInOunces:
              pkgWeightOz > 0
                ? Number(pkgWeightOz.toFixed(2))
                : Number((derivedItemWeightOz || 16).toFixed(2)),
            length: pkgLength > 0 ? pkgLength : defaultDims.length,
            width: pkgWidth > 0 ? pkgWidth : defaultDims.width,
            height: pkgHeight > 0 ? pkgHeight : defaultDims.height,
          };
        })
      : [
          {
            packageCode: 'package',
            weightInOunces: Number((derivedItemWeightOz || 16).toFixed(2)),
            length: defaultDims.length,
            width: defaultDims.width,
            height: defaultDims.height,
          },
        ];

  const totalPackageWeightOz = mappedPackages.reduce(
    (sum, p) => sum + Number(p.weightInOunces || 0),
    0,
  );
  const totalWeightOunces =
    derivedItemWeightOz > 0 ? derivedItemWeightOz : totalPackageWeightOz;

  // Map shipping address
  const shipTo = shipment.ship_to || {};
  const countryCode = shipTo.country_code || 'US';
  const isInternational = checkIfInternational(countryCode);

  const shippingAddress = {
    recipientName: shipTo.name || shipTo.company_name || 'WooCommerce Customer',
    companyName: shipTo.company_name || '',
    email: shipTo.email || '',
    phone: shipTo.phone || '',
    line1: shipTo.address_line1 || '',
    line2: shipTo.address_line2 || '',
    city: shipTo.city_locality || '',
    state: String(shipTo.state_province || '').toUpperCase().trim(),
    zip: shipTo.postal_code || '',
    country: countryCode,
  };

  // Resolve division carrier & service
  const resolvedCarrier = await resolveDivisionCarrier(
    divisionId,
    shipment,
    batchContext?.divisionCarriers || null,
  );

  // Map accurate COBRA status (sets 'Backorder' for unfulfilled TD-1200 orders if supported by Order schema enum)
  let cobraStatus = mapShipStationStatusToCobra(ssStatus);
  const isAlreadyShipped = ['Shipped', 'Delivered'].includes(cobraStatus);
  const isBackorder =
    containsBackorderSku && !isAlreadyShipped && cobraStatus !== 'Cancelled';

  if (isBackorder && supportsBackorderOrderStatus()) {
    cobraStatus = 'Backorder';
  }

  let shippedLabelInfo = {
    labelId: null,
    trackingNumber: '',
    shippingCost: 0,
    shipDate: null,
  };
  if (isAlreadyShipped) {
    shippedLabelInfo = await resolveShippedLabelDetails(shipment);
  }

  // Calculate subtotal, processing fees, and grand total
  const subtotal =
    Math.round(
      mappedItems.reduce((sum, i) => sum + Number(i.totalPrice || 0), 0) * 100,
    ) / 100;

  const processingFees = await calculateProcessingFeesForCustomer({
    customerId,
    totalWeightOunces,
    items: mappedItems,
    totalBoxes: mappedPackages.length,
    isRushOrder: false,
    isInternational,
    preloadedConfig: batchContext?.processingChargeConfig || null,
  });

  const shippingCost = isAlreadyShipped ? shippedLabelInfo.shippingCost : 0;
  const totalAmount =
    Math.round(
      (subtotal +
        Number(processingFees.totalProcessingFee || 0) +
        shippingCost) *
        100,
    ) / 100;

  const orderNumber = await generateOrderNumber();

  const noteParts = [
    shipment.notes_from_buyer,
    shipment.notes_for_gift,
    shipment.internal_notes,
    ssStatus === 'on_hold' && shipment.hold_until
      ? `Hold Until: ${shipment.hold_until}`
      : null,
  ].filter(Boolean);

  // Preserve original WooCommerce / ShipStation order timestamp for accurate backorder sorting
  const rawCreatedDate = shipment.created_at || shipment.ship_date;
  const parsedCreatedAt = rawCreatedDate ? new Date(rawCreatedDate) : null;
  const validCreatedAt =
    parsedCreatedAt && !Number.isNaN(parsedCreatedAt.getTime())
      ? parsedCreatedAt
      : new Date();

  const shippedAtDate = isAlreadyShipped
    ? shippedLabelInfo.shipDate
      ? new Date(shippedLabelInfo.shipDate)
      : validCreatedAt
    : null;

  const orderDoc = new Order({
    orderNumber,
    legacyNumber,
    orderType: 'WEBORD',
    orderSource: 'WOOCOMMERCE',
    status: cobraStatus,
    customer: customerId,
    division: divisionId,
    isRushOrder: false,
    isInternational,
    notes: noteParts.join(' | '),
    createdAt: validCreatedAt,
    ...(isAlreadyShipped
      ? {
          shipmentCreatedAt: validCreatedAt,
          shippedAt: shippedAtDate,
          ...(cobraStatus === 'Delivered' ? { deliveredAt: shippedAtDate } : {}),
        }
      : {}),
    shippingAddress,
    shippingDetails: {
      carrierId: resolvedCarrier.carrierId,
      carrierType: resolvedCarrier.carrierType,
      serviceCode: resolvedCarrier.serviceCode,
      shipStationId: resolvedCarrier.shipStationId,
      trackingNumber: shippedLabelInfo.trackingNumber,
      shippingCost,
      cartoons: 0,
      pallets: 0,
      totalBoxes: mappedPackages.length,
      totalWeightOunces: Number(totalWeightOunces.toFixed(2)),
      manuallyAdjustedWeightOunces: 0,
      packages: mappedPackages,
    },
    shipstationDetails: {
      orderId: shipmentId,
      labelId: shippedLabelInfo.labelId,
      orderKey: legacyNumber,
      orderStatus: ssStatus || 'pending',
      externalShipmentId:
        shipment.external_shipment_id || legacyNumber || orderNumber,
    },
    items: mappedItems,
    subtotal,
    processingFees,
    totalAmount,
  });

  await orderDoc.save();

  // Keep in-memory batch index updated immediately
  if (batchContext) {
    const summaryRef = {
      _id: orderDoc._id,
      orderNumber: orderDoc.orderNumber,
      legacyNumber,
    };
    batchContext.existingBySsId.set(normShipmentId, summaryRef);
    if (normLegacy) batchContext.existingByLegacy.set(normLegacy, summaryRef);
  }

  // Notify OWNER_EMAIL for newly imported active orders (skips already-shipped/cancelled historical orders)
  let ownerNotified = false;
  const shouldNotifyOwner =
    options?.notifyOwner !== false &&
    !isAlreadyShipped &&
    cobraStatus !== 'Cancelled' &&
    Boolean(getOwnerEmail());

  if (shouldNotifyOwner) {
    try {
      const emailOrderPayload = {
        ...orderDoc.toObject(),
        customer: {
          _id: customer._id,
          customerName: customer.customerName,
          contactEmail: customer.contactEmail,
        },
        division: division
          ? {
              _id: division._id,
              divisionName: division.divisionName,
              divisionCode: division.divisionCode,
              tagName: division.tagName,
            }
          : {
              _id: divisionId,
              divisionName: 'Unassigned Division',
            },
      };
      await sendOwnerNewOrderEmail(emailOrderPayload);
      ownerNotified = true;
    } catch (ownerEmailErr) {
      console.error(
        `[WooCommerce Owner Email Error] Order ${orderDoc.orderNumber}:`,
        ownerEmailErr.message,
      );
    }
  }

  // Tag the imported shipment in ShipStation with the division's tagName (skip if already cancelled)
  let appliedDivisionTag = null;
  if (cobraStatus !== 'Cancelled') {
    try {
      appliedDivisionTag = await syncShipmentDivisionTag(
        shipmentId,
        orderDoc,
        shipment.tags || [],
        overrideTagName,
      );
    } catch (tagErr) {
      console.warn(
        `[WooCommerce Tag Warning] Order ${orderDoc.orderNumber}:`,
        tagErr.message,
      );
    }
  }

  // Deduct COBRA inventory ONLY for active unshipped orders
  if (!isAlreadyShipped && cobraStatus !== 'Cancelled' && mappedItems.length > 0) {
    try {
      await Promise.all(
        mappedItems.map(async (item) => {
          const deduction = Number(item.quantity) || 1;
          await Inventory.findOneAndUpdate(
            {
              $or: [{ sku: item.sku }, { corporateSku: item.sku }],
              customer: customerId,
            },
            {
              $inc: { available: -deduction },
              $push: {
                auditLedger: {
                  event: options?.sourceLabel || 'Order Placed (WooCommerce Sync)',
                  referenceId: orderDoc.orderNumber,
                  quantityDelta: -deduction,
                },
              },
            },
            { returnDocument: 'after', runValidators: true },
          );
        }),
      );
    } catch (invError) {
      console.error(
        `[WooCommerce Inventory Warning] Order ${orderDoc.orderNumber}:`,
        invError.message,
      );
    }
  }

  // Create Shipment tracker record so COBRA tracks this existing ShipStation shipment
  const tagNoteSuffix = appliedDivisionTag ? ` [Tag: ${appliedDivisionTag}]` : '';
  const backorderNoteSuffix = isBackorder ? ' [Backorder: TD-1200]' : '';
  try {
    await Shipment.create({
      order: orderDoc._id,
      division: divisionId,
      shipStationLabelId: shippedLabelInfo.labelId || '',
      currentStatus: isAlreadyShipped ? 'Label Purchased' : 'Shipment Created',
      isShipmentCreated: true,
      isLabelPurchased: isAlreadyShipped,
      statusHistory: [
        {
          status: isAlreadyShipped ? 'Label Purchased' : 'Shipment Created',
          notes: `Imported from ShipStation WooCommerce store ${targetStoreId} (Order #${legacyNumber}, Status: ${ssStatus}).${backorderNoteSuffix}${tagNoteSuffix}`,
        },
      ],
    });
  } catch (trackerErr) {
    console.warn(
      `[WooCommerce Tracker Warning] Order ${orderDoc.orderNumber}:`,
      trackerErr.message,
    );
  }

  return {
    status: 'created',
    shipmentId,
    orderId: orderDoc._id,
    orderNumber: orderDoc.orderNumber,
    legacyNumber,
    cobraStatus,
    isBackorder,
    ownerNotified,
    appliedDivisionTag,
  };
};

// Build reusable batch context to make full-store backfill fast and O(1) on duplicate checks
const buildStoreBatchContext = async ({ customerId, divisionId }) => {
  const [
    customer,
    division,
    divisionInventory,
    divisionCarriers,
    processingChargeConfig,
    existingOrders,
  ] = await Promise.all([
    Customer.findById(customerId).lean(),
    Division.findById(divisionId)
      .select('divisionName divisionCode tagName')
      .lean(),
    Inventory.find({ customer: customerId, division: divisionId }).lean(),
    Carrier.find({ division: divisionId, isActive: true })
      .sort({ orderOfServices: 1, carrierType: 1 })
      .lean(),
    ProcessingCharge.findOne({ customer: customerId, isActive: true }).lean(),
    Order.find({
      $or: [
        { orderSource: 'WOOCOMMERCE', customer: customerId },
        { 'shipstationDetails.orderId': { $exists: true, $nin: [null, ''] } },
      ],
    })
      .select('_id orderNumber legacyNumber orderSource shipstationDetails.orderId')
      .lean(),
  ]);

  const inventoryBySku = new Map();
  divisionInventory.forEach((inv) => {
    [inv.sku, inv.corporateSku, inv.productCode].forEach((code) => {
      const norm = String(code || '').trim().toLowerCase();
      if (norm && !inventoryBySku.has(norm)) inventoryBySku.set(norm, inv);
    });
  });

  const existingBySsId = new Map();
  const existingByLegacy = new Map();

  existingOrders.forEach((o) => {
    const ssId = String(o.shipstationDetails?.orderId || '').trim().toLowerCase();
    if (ssId) existingBySsId.set(ssId, o);

    if (o.orderSource === 'WOOCOMMERCE' && o.legacyNumber) {
      const normLeg = normalizeOrderRef(o.legacyNumber);
      if (normLeg) existingByLegacy.set(normLeg, o);
    }
  });

  return {
    customer,
    division,
    divisionInventory,
    inventoryBySku,
    divisionCarriers,
    processingChargeConfig,
    existingBySsId,
    existingByLegacy,
  };
};

// Process all shipments from a webhook resource_url
const processWebhookBatch = async (resourceUrl) => {
  const shipments = await fetchWebhookShipments(resourceUrl);
  const summary = {
    fetched: shipments.length,
    created: [],
    duplicates: [],
    skipped: [],
    errors: [],
  };

  for (const shipment of shipments) {
    try {
      const result = await importShipStationShipmentToCobra(shipment, {
        sourceLabel: 'Order Placed (WooCommerce Webhook)',
        notifyOwner: true,
      });
      if (result.status === 'created') summary.created.push(result);
      else if (result.status === 'duplicate') summary.duplicates.push(result);
      else summary.skipped.push(result);
    } catch (err) {
      console.error(
        `[ShipStation Webhook Import Error] Shipment ${shipment?.shipment_id}:`,
        err.message,
      );
      summary.errors.push({
        shipmentId: shipment?.shipment_id || null,
        error: err.message,
      });
    }
  }

  console.log(
    `[ShipStation V2 Webhook] Processed batch: ${summary.created.length} created, ${summary.duplicates.length} duplicates, ${summary.skipped.length} skipped, ${summary.errors.length} errors.`,
  );

  return summary;
};

// =====================================================================
// FULL STORE BACKFILL / IMPORT ALL ORDERS (INCLUDING TD-1200 BACKORDERS)
// POST /api/v1/shipstation/stores/:storeId/import-all
// =====================================================================

export const importAllStoreShipments = catchAsync(async (req, res, next) => {
  const storeId = normalizeStoreId(
    req.params.storeId || req.body?.storeId || req.query?.storeId || getTargetStoreId(),
  );
  const {
    divisionId: bodyDivisionId,
    tagName = '',
    includeCancelled = false,
    force = false,
    notifyOwner = true,
  } = req.body || {};

  const customerId = cleanEnvValue(process.env.THOMAS_DAMBO_CUSTOMER_ID);
  const envDivisionId = cleanEnvValue(process.env.THOMAS_DAMBO_DIVISION_ID);
  const divisionId =
    bodyDivisionId && mongoose.Types.ObjectId.isValid(bodyDivisionId)
      ? String(bodyDivisionId).trim()
      : envDivisionId;

  if (!customerId || !divisionId) {
    return next(
      new AppError(
        'THOMAS_DAMBO_CUSTOMER_ID and THOMAS_DAMBO_DIVISION_ID must be configured in .env.',
        500,
      ),
    );
  }

  if (force || req.query?.force === 'true') {
    clearShipStationServiceCache(`shipments:store:${storeId}`);
  }

  if (!activeStoreBackfills.has(storeId)) {
    const backfillPromise = (async () => {
      const storeResult = await getShipmentsByStoreId(storeId, {
        fetchAll: true,
        force: Boolean(force || req.query?.force === 'true'),
      });

      const shipments = Array.isArray(storeResult?.shipments)
        ? storeResult.shipments
        : [];

      const chronologicalShipments = [...shipments].sort(
        (a, b) =>
          new Date(a.created_at || a.ship_date || 0).getTime() -
          new Date(b.created_at || b.ship_date || 0).getTime(),
      );

      const batchContext = await buildStoreBatchContext({
        customerId,
        divisionId,
      });

      const summary = {
        storeId,
        fetched: chronologicalShipments.length,
        pagesFetched: storeResult?.pagesFetched || 1,
        createdCount: 0,
        backorderCount: 0,
        ownerNotifiedCount: 0,
        duplicateCount: 0,
        skippedCount: 0,
        errorCount: 0,
        created: [],
        errors: [],
      };

      for (const shipment of chronologicalShipments) {
        try {
          const result = await importShipStationShipmentToCobra(
            shipment,
            {
              storeId,
              divisionId,
              tagName,
              includeCancelled: Boolean(includeCancelled),
              notifyOwner: notifyOwner !== false,
              sourceLabel: 'Order Imported (WooCommerce Store Sync)',
            },
            batchContext,
          );

          if (result.status === 'created') {
            summary.createdCount += 1;
            if (result.isBackorder) summary.backorderCount += 1;
            if (result.ownerNotified) summary.ownerNotifiedCount += 1;
            summary.created.push({
              orderId: result.orderId,
              orderNumber: result.orderNumber,
              legacyNumber: result.legacyNumber,
              status: result.cobraStatus,
              isBackorder: result.isBackorder,
              ownerNotified: result.ownerNotified,
            });
          } else if (result.status === 'duplicate') {
            summary.duplicateCount += 1;
          } else {
            summary.skippedCount += 1;
          }
        } catch (err) {
          summary.errorCount += 1;
          summary.errors.push({
            shipmentId: shipment?.shipment_id || null,
            legacyNumber:
              shipment?.shipment_number || shipment?.external_shipment_id || null,
            error: err.message,
          });
        }
      }

      console.log(
        `[ShipStation Store Backfill ${storeId}] Scanned ${summary.fetched} shipments: ${summary.createdCount} imported (${summary.backorderCount} backorders, ${summary.ownerNotifiedCount} owner alerts sent), ${summary.duplicateCount} already in COBRA, ${summary.skippedCount} skipped, ${summary.errorCount} errors.`,
      );

      return summary;
    })().finally(() => {
      activeStoreBackfills.delete(storeId);
    });

    activeStoreBackfills.set(storeId, backfillPromise);
  }

  try {
    const summary = await activeStoreBackfills.get(storeId);
    res.status(200).json({
      status: 'success',
      data: summary,
    });
  } catch (error) {
    return next(new AppError(`Store Sync Error: ${error.message}`, 502));
  }
});

// =====================================================================
// PUBLIC WEBHOOK RECEIVER (POST /api/v1/shipstation/webhooks/new-orders)
// =====================================================================

export const handleShipStationNewOrderWebhook = catchAsync(
  async (req, res, next) => {
    const expectedSecret = cleanEnvValue(process.env.SHIPSTATION_WEBHOOK_SECRET);
    if (expectedSecret) {
      const providedSecret =
        req.query.secret || req.headers['x-cobra-webhook-secret'];
      if (providedSecret !== expectedSecret) {
        return next(new AppError('Unauthorized webhook request.', 401));
      }
    }

    const { resource_url: resourceUrl, resource_type: resourceType } =
      req.body || {};

    if (!resourceUrl) {
      return res.status(400).json({
        status: 'fail',
        message: 'Missing resource_url in webhook payload.',
      });
    }

    if (
      resourceType &&
      String(resourceType).toUpperCase() !== 'SHIPMENT_CREATED_V2'
    ) {
      return res.status(200).json({
        status: 'ignored',
        message: `Ignored event type: ${resourceType}`,
      });
    }

    if (req.query.sync === 'true') {
      const summary = await processWebhookBatch(resourceUrl);
      return res.status(200).json({
        status: 'success',
        data: summary,
      });
    }

    res.status(200).json({
      status: 'received',
      message: 'Webhook accepted for processing.',
    });

    processWebhookBatch(resourceUrl).catch((err) => {
      console.error('[ShipStation V2 Webhook Fatal Error]:', err.message);
    });
  },
);

// =====================================================================
// ONE-CLICK MANUAL IMPORT (POST /api/v1/shipstation/shipments/:shipmentId/import)
// =====================================================================

export const importSingleShipStationShipment = catchAsync(
  async (req, res, next) => {
    const { shipmentId } = req.params;
    const {
      divisionId,
      tagName,
      includeCancelled = false,
      notifyOwner = true,
    } = req.body || {};

    if (!shipmentId) {
      return next(new AppError('Shipment ID is required.', 400));
    }

    let shipment;
    try {
      shipment = await getShipmentById(shipmentId);
    } catch (error) {
      return next(new AppError(`ShipStation Error: ${error.message}`, 502));
    }

    if (!shipment) {
      return next(new AppError('Shipment not found in ShipStation.', 404));
    }

    let result;
    try {
      result = await importShipStationShipmentToCobra(shipment, {
        divisionId,
        tagName,
        includeCancelled: Boolean(includeCancelled),
        notifyOwner: notifyOwner !== false,
        sourceLabel: 'Order Placed (WooCommerce Manual Import)',
      });
    } catch (error) {
      console.error(
        `[Manual WooCommerce Import Error] Shipment ${shipmentId}:`,
        error,
      );
      if (error instanceof AppError) return next(error);
      if (error.name === 'ValidationError' || error.name === 'CastError') {
        return next(
          new AppError(`Order Validation Error: ${error.message}`, 400),
        );
      }
      return next(new AppError(`Import Error: ${error.message}`, 500));
    }

    if (result.status === 'skipped') {
      return next(
        new AppError(
          result.reason || 'Shipment cannot be imported into COBRA.',
          400,
        ),
      );
    }

    res.status(result.status === 'created' ? 201 : 200).json({
      status: 'success',
      data: result,
    });
  },
);

// =====================================================================
// ADMIN WEBHOOK MANAGEMENT ENDPOINTS
// =====================================================================

export const listShipStationWebhooks = catchAsync(async (req, res, next) => {
  try {
    const webhooks = await listWebhooks();
    const list = Array.isArray(webhooks) ? webhooks : webhooks?.webhooks || [];
    res.status(200).json({
      status: 'success',
      results: list.length,
      data: { webhooks: list },
    });
  } catch (error) {
    return next(new AppError(`ShipStation Error: ${error.message}`, 502));
  }
});

export const registerThomasDamboWebhook = catchAsync(async (req, res, next) => {
  const { url, name, storeId } = req.body || {};

  if (!url) {
    return next(
      new AppError(
        'Public HTTPS webhook `url` is required (e.g., https://api.yourdomain.com/api/v1/shipstation/webhooks/new-orders).',
        400,
      ),
    );
  }

  let targetUrl;
  try {
    targetUrl = new URL(url);
  } catch {
    return next(new AppError('Invalid webhook URL format.', 400));
  }

  const webhookSecret = cleanEnvValue(process.env.SHIPSTATION_WEBHOOK_SECRET);
  if (webhookSecret && !targetUrl.searchParams.has('secret')) {
    targetUrl.searchParams.set('secret', webhookSecret);
  }

  const resolvedStoreId = Number(
    normalizeStoreId(storeId || getTargetStoreId()),
  );

  const payload = {
    event: 'shipment_created_v2',
    url: targetUrl.toString(),
    name: name || 'COBRA - New Thomas Dambo WooCommerce Orders',
    ...(Number.isFinite(resolvedStoreId) ? { store_id: resolvedStoreId } : {}),
  };

  try {
    const webhook = await createWebhook(payload);
    res.status(201).json({
      status: 'success',
      message: 'ShipStation V2 webhook registered successfully.',
      data: { webhook },
    });
  } catch (error) {
    return next(new AppError(`ShipStation Error: ${error.message}`, 502));
  }
});

export const removeShipStationWebhook = catchAsync(async (req, res, next) => {
  const { webhookId } = req.params;
  if (!webhookId) {
    return next(new AppError('Webhook ID is required.', 400));
  }

  try {
    await deleteWebhook(webhookId);
    res.status(204).json({ status: 'success', data: null });
  } catch (error) {
    return next(new AppError(`ShipStation Error: ${error.message}`, 502));
  }
});