import Order from '../models/Order.js';
import Customer from '../models/Customer.js';
import Inventory from '../models/Inventory.js';
import Carrier from '../models/Carrier.js';
import ProcessingCharge from '../models/ProcessingCharge.js';
import Shipment from '../models/Shipment.js';
import { catchAsync } from '../utils/catchAsync.js';
import AppError from '../utils/AppError.js';
import {
  listWebhooks,
  createWebhook,
  deleteWebhook,
  fetchWebhookShipments,
  getShipmentById,
} from '../services/shipStationService.js';
import { syncShipmentDivisionTag } from './shipStationController.js';

const DEFAULT_STORE_ID = '5008728';

const getTargetStoreId = () =>
  String(process.env.THOMAS_DAMBO_WOO_STORE_ID || DEFAULT_STORE_ID).trim();

const normalizeStoreId = (val) =>
  String(val ?? '')
    .trim()
    .replace(/^se-/i, '');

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

// Matches the sequential orderNumber format in orderController.js
const generateOrderNumber = async () => {
  const currentYear = new Date().getFullYear();

  const latestOrder = await Order.findOne({
    createdAt: {
      $gte: new Date(`${currentYear}-01-01T00:00:00.000Z`),
      $lt: new Date(`${currentYear + 1}-01-01T00:00:00.000Z`),
    },
    orderNumber: { $regex: `^COB-${currentYear}-\\d+` },
  }).sort({ createdAt: -1 });

  let nextSequence = 135051;

  if (latestOrder && latestOrder.orderNumber) {
    const match = latestOrder.orderNumber.match(/^COB-\d{4}-(\d+)/);
    const latestSequenceStr = match ? match[1] : null;

    if (latestSequenceStr && !isNaN(latestSequenceStr)) {
      const currentSerial = parseInt(latestSequenceStr, 10);
      nextSequence =
        currentSerial < 135000 ? 135000 + currentSerial + 1 : currentSerial + 1;
    }
  }

  return `COB-${currentYear}-${String(nextSequence).padStart(6, '0')}`;
};

// Dynamic COBRA processing fee calculator (mirrors orderController.js)
const calculateProcessingFeesForCustomer = async ({
  customerId,
  totalWeightOunces,
  items,
  totalBoxes,
  isRushOrder = false,
  isInternational = false,
}) => {
  let config = {};
  if (customerId) {
    const dbConfig = await ProcessingCharge.findOne({
      customer: customerId,
      isActive: true,
    });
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
const resolveDivisionCarrier = async (divisionId, shipment) => {
  const divisionCarriers = await Carrier.find({
    division: divisionId,
    isActive: true,
  });

  const ssCarrierId = shipment.carrier_id || '';
  const ssServiceCode =
    shipment.service_code || shipment.requested_shipment_service || '';

  // 1. Exact ShipStation carrier_id match
  let matchedCarrier = divisionCarriers.find(
    (c) => ssCarrierId && String(c.shipStationId) === String(ssCarrierId),
  );

  // 2. Service code match across active division carriers
  if (!matchedCarrier && ssServiceCode) {
    matchedCarrier = divisionCarriers.find((c) =>
      (c.enabledServices || []).some(
        (s) => s.isActive && s.serviceCode === ssServiceCode,
      ),
    );
  }

  // 3. Fallback to first active division carrier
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

// Core import routine for a single ShipStation v2 shipment
const importShipStationShipmentToCobra = async (shipment) => {
  const customerId = process.env.THOMAS_DAMBO_CUSTOMER_ID?.trim();
  const divisionId = process.env.THOMAS_DAMBO_DIVISION_ID?.trim();
  const targetStoreId = normalizeStoreId(getTargetStoreId());

  if (!customerId || !divisionId) {
    throw new Error(
      'THOMAS_DAMBO_CUSTOMER_ID and THOMAS_DAMBO_DIVISION_ID must be configured in .env.',
    );
  }

  const shipmentId = shipment.shipment_id || shipment.shipmentId;
  if (!shipmentId) {
    return { status: 'skipped', reason: 'Missing shipment_id' };
  }

  // Skip already-cancelled shipments
  const ssStatus = String(
    shipment.shipment_status || shipment.shipmentStatus || 'pending',
  ).toLowerCase();
  if (ssStatus === 'cancelled') {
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

  // Idempotency check: prevent duplicates on webhook retries or repeated manual imports
  const existingOrder = await Order.findOne({
    $or: [
      { 'shipstationDetails.orderId': shipmentId },
      {
        legacyNumber,
        customer: customerId,
        orderSource: 'WOOCOMMERCE',
      },
    ],
  });

  if (existingOrder) {
    return {
      status: 'duplicate',
      shipmentId,
      orderId: existingOrder._id,
      orderNumber: existingOrder.orderNumber,
    };
  }

  const customer = await Customer.findById(customerId);
  if (!customer) {
    throw new Error(
      `Customer not found for THOMAS_DAMBO_CUSTOMER_ID (${customerId}).`,
    );
  }

  // Load division inventory once for SKU / weight / unitCost matching
  const divisionInventory = await Inventory.find({
    customer: customerId,
    division: divisionId,
  });

  const findInventoryMatch = (sku) => {
    if (!sku) return null;
    const norm = String(sku).trim().toLowerCase();
    return divisionInventory.find(
      (inv) =>
        String(inv.sku || '').trim().toLowerCase() === norm ||
        String(inv.corporateSku || '').trim().toLowerCase() === norm,
    );
  };

  // Map line items
  const rawItems = Array.isArray(shipment.items) ? shipment.items : [];
  const mappedItems = rawItems.map((item) => {
    const rawSku = String(
      item.sku || item.external_order_item_id || 'UNKNOWN',
    ).trim();
    const matchedStock = findInventoryMatch(rawSku);

    const quantity = Number(item.quantity) || 1;
    const unitPrice =
      matchedStock?.unitCost !== undefined && matchedStock?.unitCost !== null
        ? Number(matchedStock.unitCost)
        : Number(item.unit_price ?? item.price ?? 0);
    const weightOz =
      matchedStock?.weight !== undefined && matchedStock?.weight !== null
        ? Number(matchedStock.weight)
        : convertWeightToOunces(item.weight);

    return {
      sku: matchedStock?.sku || rawSku,
      name: matchedStock?.itemName || item.name || 'WooCommerce Item',
      quantity,
      unitPrice,
      totalPrice: Math.round(unitPrice * quantity * 100) / 100,
      weight: weightOz,
    };
  });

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
          return {
            packageCode: pkg.package_code || 'package',
            weightInOunces:
              pkgWeightOz > 0
                ? Number(pkgWeightOz.toFixed(2))
                : Number((derivedItemWeightOz || 16).toFixed(2)),
            length: Number(pkg.dimensions?.length) || 10,
            width: Number(pkg.dimensions?.width) || 10,
            height: Number(pkg.dimensions?.height) || 10,
          };
        })
      : [
          {
            packageCode: 'package',
            weightInOunces: Number((derivedItemWeightOz || 16).toFixed(2)),
            length: 10,
            width: 10,
            height: 10,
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
    recipientName: shipTo.name || 'WooCommerce Customer',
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
  const resolvedCarrier = await resolveDivisionCarrier(divisionId, shipment);

  // Calculate subtotal, processing fees, and grand total (shippingCost stays 0 until label purchase)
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
  });

  const shippingCost = 0;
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
  ].filter(Boolean);

  const orderDoc = new Order({
    orderNumber,
    legacyNumber,
    orderType: 'WEBORD',
    orderSource: 'WOOCOMMERCE',
    status: 'New',
    customer: customerId,
    division: divisionId,
    isRushOrder: false,
    isInternational,
    notes: noteParts.join(' | '),
    shippingAddress,
    shippingDetails: {
      carrierId: resolvedCarrier.carrierId,
      carrierType: resolvedCarrier.carrierType,
      serviceCode: resolvedCarrier.serviceCode,
      shipStationId: resolvedCarrier.shipStationId,
      trackingNumber: '',
      shippingCost: 0, // Stays $0 until ShipStation label is purchased on COBRA
      cartoons: 0,
      pallets: 0,
      totalBoxes: mappedPackages.length,
      totalWeightOunces: Number(totalWeightOunces.toFixed(2)),
      manuallyAdjustedWeightOunces: 0,
      packages: mappedPackages,
    },
    shipstationDetails: {
      orderId: shipmentId,
      labelId: null,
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

  // Tag the imported shipment in ShipStation with the division's tagName
  let appliedDivisionTag = null;
  try {
    appliedDivisionTag = await syncShipmentDivisionTag(
      shipmentId,
      orderDoc,
      shipment.tags || [],
    );
  } catch (tagErr) {
    console.warn(
      `[WooCommerce Webhook Tag Warning] Order ${orderDoc.orderNumber}:`,
      tagErr.message,
    );
  }

  // Deduct COBRA inventory (matches both native SKU and corporateSku)
  if (mappedItems.length > 0) {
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
                  event: 'Order Placed (WooCommerce Webhook)',
                  referenceId: orderDoc.orderNumber,
                  quantityDelta: -deduction,
                },
              },
            },
            { new: true, runValidators: true },
          );
        }),
      );
    } catch (invError) {
      console.error(
        `[WooCommerce Webhook Inventory Warning] Order ${orderDoc.orderNumber}:`,
        invError.message,
      );
    }
  }

  // Create Shipment tracker record so COBRA tracks this existing ShipStation shipment
  const tagNoteSuffix = appliedDivisionTag ? ` [Tag: ${appliedDivisionTag}]` : '';
  try {
    await Shipment.create({
      order: orderDoc._id,
      division: divisionId,
      currentStatus: 'Shipment Created',
      isShipmentCreated: true,
      isLabelPurchased: false,
      statusHistory: [
        {
          status: 'Shipment Created',
          notes: `Imported from ShipStation WooCommerce store ${targetStoreId} (Order #${legacyNumber}).${tagNoteSuffix}`,
        },
      ],
    });
  } catch (trackerErr) {
    console.warn(
      `[WooCommerce Webhook Tracker Warning] Order ${orderDoc.orderNumber}:`,
      trackerErr.message,
    );
  }

  return {
    status: 'created',
    shipmentId,
    orderId: orderDoc._id,
    orderNumber: orderDoc.orderNumber,
    legacyNumber,
    appliedDivisionTag,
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
      const result = await importShipStationShipmentToCobra(shipment);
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
// PUBLIC WEBHOOK RECEIVER (POST /api/v1/shipstation/webhooks/new-orders)
// =====================================================================

export const handleShipStationNewOrderWebhook = catchAsync(
  async (req, res, next) => {
    // 1. Verify shared webhook secret (query param or custom header)
    const expectedSecret = process.env.SHIPSTATION_WEBHOOK_SECRET?.trim();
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

    // Only act on SHIPMENT_CREATED_V2 (acknowledge other types cleanly so ShipStation doesn't retry)
    if (
      resourceType &&
      String(resourceType).toUpperCase() !== 'SHIPMENT_CREATED_V2'
    ) {
      return res.status(200).json({
        status: 'ignored',
        message: `Ignored event type: ${resourceType}`,
      });
    }

    // Optional `?sync=true` query param lets you test synchronously from Postman and inspect the full import summary
    if (req.query.sync === 'true') {
      const summary = await processWebhookBatch(resourceUrl);
      return res.status(200).json({
        status: 'success',
        data: summary,
      });
    }

    // Acknowledge immediately (200 OK) so ShipStation never times out on larger import batches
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

    const result = await importShipStationShipmentToCobra(shipment);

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
// ADMIN WEBHOOK MANAGEMENT ENDPOINTS (FOR POSTMAN REGISTRATION)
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

  // Append shared secret to webhook URL automatically if configured in .env
  const webhookSecret = process.env.SHIPSTATION_WEBHOOK_SECRET?.trim();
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