import dotenv from "dotenv";
dotenv.config();

import { executeNetSuiteOrderFulfillment } from "./netsuiteController.js";
import Order from "../models/Order.js";
import Division from "../models/Division.js";
import Inventory from "../models/Inventory.js";
import Carrier from "../models/Carrier.js";
import Shipment from "../models/Shipment.js";
import { catchAsync } from "../utils/catchAsync.js";
import AppError from "../utils/AppError.js";
import {
  getRates,
  getWarehouses,
  getCarriers,
  getCarrierPackages,
  createLabel,
  createShipment,
  updateShipment,
  restoreShipment,
  getLabelByExternalId,
  cancelShipment,
  voidLabel,
  createLabelForShipment,
  fetchLabelBufferAsBase64,
  addTagToShipment,
  removeTagFromShipment,
  getRateShoppers,
  getRatesWithShipmentId,
  getFreightProviders,
  getShipmentById,
  getShipmentsByStoreId,
} from "../services/shipStationService.js";

// Fallback to 08036 if not set in .env
const originZip =
  process.env.SHIPSTATION_ORIGIN_ZIP?.replace(/['"]/g, "").trim() || "08036";

// --- HELPER: Normalize Country to ISO-Alpha 2 ---
const normalizeCountry = (countryStr) => {
  if (!countryStr) return "US";
  const c = countryStr.toLowerCase().trim();
  if (c === "usa" || c === "united states" || c === "us") return "US";
  if (c === "canada" || c === "can" || c === "ca") return "CA";
  if (c === "mexico" || c === "mex" || c === "mx") return "MX";
  if (c === "united kingdom" || c === "uk" || c === "gb") return "GB";
  if (c === "australia" || c === "aus" || c === "au") return "AU";
  return countryStr.substring(0, 2).toUpperCase();
};

// --- HELPER: Strictly Pure Ship From Address (No Brand Names or c/o) ---
const getMIKROShipFrom = () => ({
  name: "MI-KRO Industries",
  company_name: "MI-KRO Industries",
  address_line1: "1509 RT 38",
  address_line2: "Unit 9",
  city_locality: "Hainesport",
  state_province: "NJ",
  postal_code: originZip,
  country_code: "US",
  phone: "6096940521",
  email: "mike@mi-krologistics.com",
  address_residential_indicator: "no",
});

// --- HELPER: Map Frontend Packages to ShipStation Format ---
const mapPackages = (packages, totalWeightInOunces = 16) => {
  if (packages && packages.length > 0) {
    return packages.map((pkg) => ({
      package_code: pkg.packageCode || "package",
      weight: {
        value: pkg.weightInOunces > 0 ? Math.ceil(pkg.weightInOunces) : 16,
        unit: "ounce",
      },
      dimensions: {
        unit: "inch",
        length: Number(pkg.length) || 10,
        width: Number(pkg.width) || 10,
        height: Number(pkg.height) || 10,
      },
    }));
  }
  return [
    {
      package_code: "package",
      weight: {
        value: totalWeightInOunces > 0 ? Math.ceil(totalWeightInOunces) : 16,
        unit: "ounce",
      },
      dimensions: { unit: "inch", length: 10, width: 10, height: 10 },
    },
  ];
};

// --- HELPER: Resolve Division Tag from MongoDB (Prioritizes Division.tagName) ---
const resolveDivisionTagInfo = async (order) => {
  const divObj =
    order?.division && typeof order.division === "object"
      ? order.division
      : null;
  const divisionId = divObj?._id || order?.division;

  let divisionDoc = divObj;

  // Always fetch fresh tagName from DB if missing or division is unpopulated
  if (divisionId && !divObj?.tagName) {
    const freshDivision = await Division.findById(divisionId).select(
      "tagName divisionCode divisionName",
    );
    if (freshDivision) {
      divisionDoc = freshDivision;
    }
  }

  const tagName = String(divisionDoc?.tagName || "").trim();
  const divisionCode = String(divisionDoc?.divisionCode || "").trim();
  const divisionName = String(divisionDoc?.divisionName || "").trim();

  const desiredTag = tagName || divisionCode || divisionName || "";

  // Collect fallback tags that should be cleaned up if a custom tagName is now set
  const staleCandidates = [divisionCode, divisionName].filter(
    (candidate) => candidate && candidate !== desiredTag,
  );

  return { desiredTag, staleCandidates };
};

// --- HELPER: Attach Division Tag via ShipStation v2 Tag Endpoints ---
export const syncShipmentDivisionTag = async (
  shipmentId,
  order,
  existingShipmentTags = [],
) => {
  if (!shipmentId || !order) return null;

  const { desiredTag, staleCandidates } = await resolveDivisionTagInfo(order);
  if (!desiredTag) return null;

  const existingTagNames = (Array.isArray(existingShipmentTags)
    ? existingShipmentTags
    : []
  )
    .map((t) => (typeof t === "string" ? t : t?.name))
    .filter(Boolean);

  // If the shipment currently carries an outdated fallback tag (e.g., divisionCode before tagName was added), remove it
  for (const staleTag of staleCandidates) {
    const hasStaleTag = existingTagNames.some(
      (name) => name.toLowerCase() === staleTag.toLowerCase(),
    );
    if (hasStaleTag) {
      try {
        await removeTagFromShipment(shipmentId, staleTag);
      } catch (removeErr) {
        console.warn(
          `[ShipStation Warning]: Failed to remove stale tag '${staleTag}' from shipment ${shipmentId}:`,
          removeErr.message,
        );
      }
    }
  }

  // Attach the current division tag (ShipStation v2 auto-creates the tag if it doesn't exist)
  const alreadyHasDesiredTag = existingTagNames.some(
    (name) => name.toLowerCase() === desiredTag.toLowerCase(),
  );

  if (!alreadyHasDesiredTag) {
    try {
      await addTagToShipment(shipmentId, desiredTag);
    } catch (tagError) {
      console.warn(
        `[ShipStation Warning]: Failed to assign tag '${desiredTag}' to shipment ${shipmentId}:`,
        tagError.message,
      );
      return null;
    }
  }

  return desiredTag;
};

// --- HELPER: Build Writable ShipStation v2 Shipment Body ---
// Note: `tags` is intentionally excluded because ShipStation API v2 treats `tags` as read-only
// on PUT /v2/shipments/{shipment_id} and manages tags via /v2/shipments/{shipment_id}/tags/{tag_name}.
const buildShipStationShipmentBody = ({
  order,
  displayId,
  carrier,
  finalServiceCode,
  isResidential,
  frontendPackages,
}) => {
  const {
    companyName,
    recipientName,
    line1,
    line2,
    city,
    state,
    zip,
    country,
    phone,
    email,
  } = order.shippingAddress || {};

  const shipToCountry = normalizeCountry(country);

  const totalWeight =
    order.items?.reduce(
      (acc, item) =>
        acc + Number(item.weight || 0) * Number(item.quantity || 1),
      0,
    ) || 16;

  const finalPackages =
    frontendPackages && frontendPackages.length > 0
      ? mapPackages(frontendPackages)
      : mapPackages([], totalWeight);

  const subtotal =
    order.items?.reduce(
      (acc, item) =>
        acc + Number(item.unitPrice || 0) * Number(item.quantity || 1),
      0,
    ) || 0;
  const shippingCost = Number(order.shippingDetails?.shippingCost || 0);
  const tax = subtotal * 0.08;

  return {
    validate_address: "no_validation",
    external_shipment_id: displayId,
    carrier_id: carrier.shipStationId,
    service_code: finalServiceCode,
    create_sales_order: true,
    is_gift: false,
    zone: 0,
    display_scheme: "paperless",
    requested_shipment_service: finalServiceCode,
    amount_paid: {
      currency: "usd",
      amount: Number((subtotal + shippingCost + tax).toFixed(2)),
    },
    shipping_paid: {
      currency: "usd",
      amount: Number(shippingCost.toFixed(2)),
    },
    tax_paid: {
      currency: "usd",
      amount: Number(tax.toFixed(2)),
    },
    ship_to: {
      name: recipientName,
      phone: phone || "",
      email: email || order.customer?.contactEmail || "",
      company_name: companyName || "",
      address_line1: line1,
      address_line2: line2 || "",
      city_locality: city,
      state_province: state,
      postal_code: zip,
      country_code: shipToCountry,
      address_residential_indicator: isResidential ? "yes" : "no",
    },
    ship_from: getMIKROShipFrom(),
    items:
      order.items?.map((item) => ({
        name: item.name ? item.name.substring(0, 200) : "Merchandise",
        sku: item.sku || "UNKNOWN",
        quantity: item.quantity || 1,
        weight: { value: item.weight || 0, unit: "ounce" },
      })) || [],
    packages: finalPackages,
  };
};

// =====================================================================
// SHARED HELPER: SYNC SHIPSTATION CANCELLATION -> COBRA ORDER
// =====================================================================

export const syncOrderCancellationFromShipStation = async (
  order,
  prefetchedShipment = null,
) => {
  if (!order) return { synced: false, order };

  const shipmentId = order.shipstationDetails?.orderId;
  const storedSsStatus = String(
    order.shipstationDetails?.orderStatus || "",
  ).toLowerCase();

  // Skip if no linked ShipStation shipment, already synced as cancelled, or order is finalized/cancelled
  if (
    !shipmentId ||
    storedSsStatus === "cancelled" ||
    ["Cancelled", "Delivered", "Billed"].includes(order.status)
  ) {
    return { synced: false, order };
  }

  let liveShipment = prefetchedShipment;
  if (!liveShipment) {
    try {
      liveShipment = await getShipmentById(shipmentId);
    } catch (err) {
      console.warn(
        `[ShipStation Sync] Could not check status for shipment ${shipmentId}:`,
        err.message,
      );
      return { synced: false, order };
    }
  }

  const liveStatus = String(
    liveShipment?.shipment_status || liveShipment?.shipmentStatus || "",
  ).toLowerCase();

  if (liveStatus !== "cancelled") {
    return { synced: false, order, shipment: liveShipment };
  }

  const now = new Date();

  // Atomic conditional update prevents duplicate cancellation / double inventory restock
  // if getOrder and fetchShipmentById execute concurrently
  const updatedOrder = await Order.findOneAndUpdate(
    {
      _id: order._id,
      status: { $ne: "Cancelled" },
      "shipstationDetails.orderStatus": { $ne: "cancelled" },
    },
    {
      $set: {
        status: "Cancelled",
        cancelledAt: order.cancelledAt || now,
        "shipstationDetails.orderStatus": "cancelled",
        "shipstationDetails.labelId": null,
      },
    },
    { new: true },
  );

  if (!updatedOrder) {
    return { synced: false, order, shipment: liveShipment };
  }

  // Restock inventory for the cancelled order
  if (Array.isArray(order.items) && order.items.length > 0) {
    const customerId = order.customer?._id || order.customer;
    try {
      await Promise.all(
        order.items.map(async (item) => {
          const restockQty = Number(item.quantity) || 1;
          await Inventory.findOneAndUpdate(
            {
              $or: [{ sku: item.sku }, { corporateSku: item.sku }],
              customer: customerId,
            },
            {
              $inc: { available: restockQty },
              $push: {
                auditLedger: {
                  event: "Order Cancellation Restock",
                  referenceId: order.orderNumber,
                  quantityDelta: restockQty,
                },
              },
            },
            { new: true, runValidators: true },
          );
        }),
      );
    } catch (invError) {
      console.error(
        `[Inventory Sync Warning] Failed to restock on ShipStation cancellation:`,
        invError.message,
      );
    }
  }

  // Update Shipment tracker record
  try {
    const shipmentTracker = await Shipment.findOne({ order: order._id });
    if (shipmentTracker) {
      shipmentTracker.isShipmentCreated = false;
      shipmentTracker.isLabelPurchased = false;
      shipmentTracker.currentStatus = "Shipment Cancelled";
      shipmentTracker.shipStationLabelId = "";
      shipmentTracker.statusHistory.push({
        status: "Shipment Cancelled",
        notes:
          "Shipment cancelled in ShipStation; COBRA order status synced to Cancelled.",
      });
      await shipmentTracker.save();
    }
  } catch (trackerErr) {
    console.warn(
      `[Shipment Tracker Warning] Failed to update tracker on ShipStation cancellation:`,
      trackerErr.message,
    );
  }

  // Reflect updated fields on the passed-in Mongoose document (preserves populated refs)
  order.status = updatedOrder.status;
  order.cancelledAt = updatedOrder.cancelledAt;
  if (order.shipstationDetails) {
    order.shipstationDetails.orderStatus = "cancelled";
    order.shipstationDetails.labelId = null;
  }

  return { synced: true, order, shipment: liveShipment };
};

// =====================================================================
// CENTRALIZED CORE LOGIC FOR CREATING / UPDATING / REACTIVATING SHIPMENTS
// =====================================================================

export const executeShipmentCreation = async (
  order,
  frontendPackages = [],
  isResidential = false,
  carrierCodeOverride = null,
  serviceCodeOverride = null,
  extraDetails = {},
) => {
  const displayId = order.orderNumber || order._id.toString();
  const { recipientName, line1, city, state, zip } = order.shippingAddress || {};

  if (!recipientName || !line1 || !city || !state || !zip)
    throw new Error("Incomplete destination address.");

  const finalCarrierType =
    carrierCodeOverride || order.shippingDetails?.carrierType;
  const finalServiceCode =
    serviceCodeOverride || order.shippingDetails?.serviceCode;

  if (!finalCarrierType || !finalServiceCode)
    throw new Error("Shipping carrier and service code must be selected.");

  const divisionId = order.division._id || order.division;
  const carrier = await Carrier.findOne({
    carrierType: finalCarrierType,
    division: divisionId,
    isActive: true,
  });
  if (!carrier)
    throw new Error(`Carrier configuration not found for ${finalCarrierType}.`);

  const baseShipmentBody = buildShipStationShipmentBody({
    order,
    displayId,
    carrier,
    finalServiceCode,
    isResidential,
    frontendPackages,
  });

  // Check live status & existing tags if a ShipStation shipment ID is already linked to this order
  const existingShipmentId = order.shipstationDetails?.orderId || null;
  let existingLiveShipment = null;
  let existingLiveStatus = String(
    order.shipstationDetails?.orderStatus || "",
  ).toLowerCase();

  if (existingShipmentId) {
    try {
      existingLiveShipment = await getShipmentById(existingShipmentId);
      existingLiveStatus = String(
        existingLiveShipment?.shipment_status ||
          existingLiveShipment?.shipmentStatus ||
          existingLiveStatus,
      ).toLowerCase();
    } catch (lookupErr) {
      console.warn(
        `[ShipStation] Could not fetch existing shipment ${existingShipmentId}:`,
        lookupErr.message,
      );
    }
  }

  const isRecreatingCancelled = existingLiveStatus === "cancelled";
  const isUpdatingPending =
    Boolean(existingShipmentId) && existingLiveStatus === "pending";

  let processedShipment = null;
  let wasUpdatedInPlace = false;
  let finalExternalShipmentId = displayId;

  // Case A: Updating an existing active pending shipment in place
  if (isUpdatingPending) {
    const updated = await updateShipment(existingShipmentId, baseShipmentBody);
    if (updated && (updated.shipment_id || updated.shipmentId)) {
      processedShipment = updated;
      wasUpdatedInPlace = true;
      finalExternalShipmentId =
        updated.external_shipment_id || displayId;
    }
  }

  // Case B: Existing shipment is cancelled on ShipStation while COBRA is Picked:
  // 1. Try restoring and updating the existing shipment in place.
  // 2. If ShipStation keeps it cancelled or rejects the update, fall back to creating a fresh pending shipment.
  if (!processedShipment && existingShipmentId && isRecreatingCancelled) {
    try {
      try {
        await restoreShipment(existingShipmentId);
      } catch (restoreErr) {
        console.warn(
          `[ShipStation] Restore skipped/rejected for cancelled shipment ${existingShipmentId}:`,
          restoreErr.message,
        );
      }

      const updated = await updateShipment(existingShipmentId, baseShipmentBody);
      const updatedStatus = String(
        updated?.shipment_status || updated?.shipmentStatus || "",
      ).toLowerCase();

      if (updated && updatedStatus && updatedStatus !== "cancelled") {
        processedShipment = updated;
        wasUpdatedInPlace = true;
        finalExternalShipmentId =
          updated.external_shipment_id || displayId;
      }
    } catch (updateErr) {
      console.warn(
        `[ShipStation] In-place update of cancelled shipment ${existingShipmentId} rejected (${updateErr.message}); creating a fresh pending shipment.`,
      );
    }
  }

  // Case C: Standard creation OR fallback creation if ShipStation refuses to un-cancel in place
  if (!processedShipment) {
    // Strip any previous -Rxxxx suffix so repeated recreations never chain suffixes
    const baseOrderNumber = displayId.replace(/-R\d+$/, "");
    finalExternalShipmentId = isRecreatingCancelled
      ? `${baseOrderNumber}-R${Date.now().toString().slice(-4)}`
      : displayId;

    const shipmentResponse = await createShipment({
      shipments: [
        {
          ...baseShipmentBody,
          external_shipment_id: finalExternalShipmentId,
          shipment_status: "pending",
        },
      ],
    });

    if (shipmentResponse?.hasErrors || shipmentResponse?.has_errors) {
      const failedItem =
        shipmentResponse.shipments?.[0] || shipmentResponse.results?.[0];
      const errorMessage =
        failedItem?.errors?.[0] ||
        failedItem?.errorMessage ||
        "ShipStation rejected the fulfillment criteria.";
      throw new Error(errorMessage);
    }

    processedShipment =
      shipmentResponse?.shipments?.[0] ||
      shipmentResponse?.results?.[0] ||
      shipmentResponse;
  }

  if (
    !processedShipment ||
    (!processedShipment.shipment_id && !processedShipment.shipmentId)
  ) {
    throw new Error("ShipStation failed to return a valid shipment ID.");
  }

  const resolvedShipmentId =
    processedShipment.shipment_id || processedShipment.shipmentId;
  const resolvedExternalId =
    processedShipment.external_shipment_id || finalExternalShipmentId;

  // ==========================================
  // SHIPSTATION INTEGRATION: Sync Division Tag (Create & Update)
  // ==========================================
  const existingTags = wasUpdatedInPlace
    ? processedShipment.tags || existingLiveShipment?.tags || []
    : processedShipment.tags || [];

  const appliedDivisionTag = await syncShipmentDivisionTag(
    resolvedShipmentId,
    order,
    existingTags,
  );

  // Sync COBRA orderNumber with the newly recreated ShipStation Order #
  const previousOrderNumber = order.orderNumber;
  if (
    !wasUpdatedInPlace &&
    isRecreatingCancelled &&
    resolvedExternalId &&
    resolvedExternalId !== order.orderNumber
  ) {
    order.orderNumber = resolvedExternalId;
  }

  // Update local Order model states
  order.shippingDetails.carrierType = finalCarrierType;
  order.shippingDetails.serviceCode = finalServiceCode;

  if (isRecreatingCancelled) {
    order.shippingDetails.trackingNumber = "";
    order.cancelledAt = null;
  }

  // Update internal metrics & fees payload
  if (extraDetails.cartoons !== undefined)
    order.shippingDetails.cartoons = extraDetails.cartoons;
  if (extraDetails.pallets !== undefined)
    order.shippingDetails.pallets = extraDetails.pallets;
  if (extraDetails.totalBoxes !== undefined)
    order.shippingDetails.totalBoxes = extraDetails.totalBoxes;
  if (extraDetails.totalWeightOunces !== undefined)
    order.shippingDetails.totalWeightOunces = extraDetails.totalWeightOunces;

  if (extraDetails.processingFees)
    order.processingFees = extraDetails.processingFees;

  if (frontendPackages && frontendPackages.length > 0) {
    order.shippingDetails.packages = frontendPackages.map((p) => ({
      packageCode: p.packageCode || "package",
      weightInOunces: Number(p.weightInOunces) || 16,
      length: Number(p.length) || 10,
      width: Number(p.width) || 10,
      height: Number(p.height) || 10,
    }));
  }

  order.shipstationDetails = {
    orderId: resolvedShipmentId,
    labelId: null,
    orderKey: resolvedExternalId || processedShipment.shipmentId || "",
    orderStatus:
      processedShipment.shipment_status ||
      processedShipment.shipmentStatus ||
      "pending",
    externalShipmentId: resolvedExternalId,
  };

  if (!order.shipmentCreatedAt) {
    order.shipmentCreatedAt = new Date();
  }

  await order.save();

  // Create or update the Shipment Tracker model
  const tagNoteSuffix = appliedDivisionTag ? ` [Tag: ${appliedDivisionTag}]` : "";
  const historyNote = isUpdatingPending
    ? `Updated existing pending ShipStation shipment.${tagNoteSuffix}`
    : wasUpdatedInPlace
      ? `Existing cancelled ShipStation shipment restored and updated to pending.${tagNoteSuffix}`
      : isRecreatingCancelled
        ? `Previous ShipStation shipment (${previousOrderNumber}) was cancelled; recreated as ${order.orderNumber} (pending).${tagNoteSuffix}`
        : `Pushed to fulfillment dashboard.${tagNoteSuffix}`;

  let shipmentTracker = await Shipment.findOne({ order: order._id });
  if (!shipmentTracker) {
    shipmentTracker = new Shipment({
      order: order._id,
      division: divisionId,
      currentStatus: "Shipment Created",
      isShipmentCreated: true,
      isLabelPurchased: false,
      statusHistory: [
        {
          status: "Shipment Created",
          notes: historyNote,
        },
      ],
    });
  } else {
    shipmentTracker.isShipmentCreated = true;
    shipmentTracker.isLabelPurchased = false;
    shipmentTracker.currentStatus = "Shipment Created";
    shipmentTracker.statusHistory.push({
      status: "Shipment Created",
      notes: historyNote,
    });
  }
  await shipmentTracker.save();

  return {
    shipment: processedShipment,
    order,
    wasUpdatedInPlace,
    appliedDivisionTag,
  };
};

// =====================================================================
// API ROUTE HANDLERS
// =====================================================================

export const fetchWarehouses = catchAsync(async (req, res, next) => {
  try {
    const warehouses = await getWarehouses();
    res.status(200).json({
      status: "success",
      results: warehouses?.length || 0,
      data: { warehouses },
    });
  } catch (error) {
    return next(new AppError(`ShipStation Error: ${error.message}`, 502));
  }
});

export const fetchCarriers = catchAsync(async (req, res, next) => {
  try {
    const carriers = await getCarriers();
    const filteredCarriers = await carriers?.carriers?.map((carrier) => ({
      code: carrier.carrier_code,
      id: carrier.carrier_id,
      accountNumber: carrier.account_number,
      name: carrier.friendly_name,
      services: carrier.services?.map((service) => ({
        code: service.service_code,
        name: service.name,
      })),
      packages: carrier?.packages?.map((p) => ({
        packageId: p.package_id,
        packageCode: p.package_code,
        packageName: p.name,
        packageDimensios: p.dimensions,
      })),
    }));
    res.status(200).json({
      status: "success",
      results: filteredCarriers?.length || 0,
      data: filteredCarriers,
    });
  } catch (error) {
    return next(new AppError(`ShipStation Error: ${error.message}`, 502));
  }
});

export const fetchCarrierPackages = catchAsync(async (req, res, next) => {
  const { carrierId } = req.params;
  if (!carrierId) return next(new AppError("Carrier ID is required.", 400));

  try {
    const packages = await getCarrierPackages(carrierId);
    res.status(200).json({ status: "success", data: packages });
  } catch (error) {
    return next(new AppError(`ShipStation Error: ${error.message}`, 502));
  }
});

// --- Fetch Rate Shoppers ---
export const fetchRateShoppers = catchAsync(async (req, res, next) => {
  try {
    const response = await getRateShoppers(req.query);
    const rateShoppers = response?.rate_shoppers || [];

    res.status(200).json({
      status: "success",
      results: rateShoppers.length,
      data: { rateShoppers },
    });
  } catch (error) {
    return next(new AppError(`ShipStation Error: ${error.message}`, 502));
  }
});

export const fetchRatesWithShipmentId = catchAsync(async (req, res, next) => {
  const { shipmentId } = req.params;
  const rateOptions = req.body.rate_options || {};

  if (!shipmentId) return next(new AppError("Shipment ID is required.", 400));

  try {
    const order = await Order.findOne({
      "shipstationDetails.orderId": shipmentId,
    });
    if (!order)
      return next(
        new AppError(
          "The active order for this shipment could not be located.",
          404,
        ),
      );

    const configuredCarriers = await Carrier.find({
      division: order.division,
      isActive: true,
    });
    rateOptions.carrier_ids = configuredCarriers
      .map((c) => c.shipStationId)
      .filter(Boolean);

    const response = await getRatesWithShipmentId(shipmentId, rateOptions);

    // Target nested rate list
    const rawRates = response?.rate_response?.rates || [];

    // Normalize into clean UI objects
    const normalizedRates = rawRates.map((r) => ({
      rateId: r.rate_id,
      serviceCode: r.service_code,
      serviceName: r.service_type || r.service_code,
      shipmentCost: r.shipping_amount?.amount || 0,
      transitDays: r.delivery_days || null,
      carrierFriendlyName: r.carrier_friendly_name || r.carrier_code,
    }));

    res.status(200).json({
      status: "success",
      results: normalizedRates.length,
      data: { rates: normalizedRates },
    });
  } catch (error) {
    return next(new AppError(`ShipStation Error: ${error.message}`, 502));
  }
});

export const fetchLiveRates = catchAsync(async (req, res, next) => {
  const { carrierCode, address, totalWeightInOunces, divisionId } = req.body;
  if (
    !address ||
    (!address.zipCode && !address.zip) ||
    (!address.state && !address.state_province) ||
    (!address.city && !address.city_locality)
  ) {
    return next(
      new AppError(
        "Missing required shipping address fields (City, State, Zip).",
        400,
      ),
    );
  }
  if (!carrierCode)
    return next(new AppError("Carrier Code is required to fetch rates.", 400));

  const carrier = await Carrier.findOne({
    carrierType: carrierCode,
    division: divisionId,
    isActive: true,
  });
  if (!carrier)
    return next(
      new AppError(
        `Carrier ${carrierCode} is not configured or disabled.`,
        404,
      ),
    );

  const ratePayload = {
    shipment: {
      validate_address: "no_validation",
      ship_to: {
        name: address.firstName
          ? `${address.firstName} ${address.lastName}`.trim()
          : address.name || "Customer",
        phone: address.contactPhone || address.phone || "",
        email: address.contactEmail || address.email || "",
        company_name: "",
        address_line1: address.street1 || address.line1 || "123 Main St",
        address_line2: address.street2 || address.line2 || "",
        city_locality: address.city || address.city_locality,
        state_province: address.state || address.state_province,
        postal_code: address.zipCode || address.zip || address.postal_code,
        country_code: normalizeCountry(address.country || address.country_code),
        address_residential_indicator: address.isResidential ? "yes" : "no",
      },
      ship_from: getMIKROShipFrom(),
      packages: mapPackages([], totalWeightInOunces),
    },
    rate_options: {
      carrier_ids: process.env.SHIPSTATION_CARRIERS
        ? JSON.parse(process.env.SHIPSTATION_CARRIERS)
        : [],
    },
  };

  try {
    const response = await getRates(ratePayload);
    const rates = response?.rate_response?.rates || [];
    const normalizedRates = rates.map((r) => ({
      serviceCode: r.service_code,
      serviceName: r.service_type || r.service_code,
      shipmentCost: r.shipping_amount?.amount || 0,
      transitDays: r.delivery_days || null,
    }));
    res.status(200).json({
      status: "success",
      results: normalizedRates?.length || 0,
      data: { rates: normalizedRates },
    });
  } catch (error) {
    return next(new AppError(`ShipStation Error: ${error.message}`, 502));
  }
});

export const getCheckoutRates = catchAsync(async (req, res, next) => {
  const { divisionId, address, totalWeightInOunces } = req.body;
  if (!divisionId)
    return next(new AppError("Division ID context is required.", 400));
  if (
    !address ||
    (!address.zipCode && !address.zip) ||
    !address.state ||
    !address.city
  ) {
    return next(new AppError("Missing required shipping address fields.", 400));
  }

  const configuredCarriers = await Carrier.find({
    division: divisionId,
    isActive: true,
  });
  if (!configuredCarriers || configuredCarriers.length === 0) {
    return res.status(200).json({ status: "success", data: { rates: [] } });
  }

  let unifiedRates = [];

  try {
    const rateRequests = configuredCarriers.map(async (carrier) => {
      const ratePayload = {
        shipment: {
          validate_address: "no_validation",
          ship_to: {
            name: address.firstName
              ? `${address.firstName} ${address.lastName}`.trim()
              : "Customer",
            phone: address.contactPhone || "",
            email: address.contactEmail || "",
            company_name: "",
            address_line1: address.street1 || address.street || "123 Main St",
            address_line2: address.street2 || "",
            city_locality: address.city,
            state_province: address.state,
            postal_code: address.zipCode || address.zip,
            country_code: normalizeCountry(address.country),
            address_residential_indicator: "yes",
          },
          ship_from: getMIKROShipFrom(),
          packages: mapPackages([], totalWeightInOunces),
        },
        rate_options: { carrier_ids: [carrier.shipStationId] },
      };

      try {
        const response = await getRates(ratePayload);
        const ssRates = response?.rate_response?.rates || [];
        if (!ssRates || ssRates.length === 0) return;

        const enabledServiceCodes = carrier.enabledServices
          .filter((s) => s.isActive)
          .map((s) => s.serviceCode);
        ssRates.forEach((rate) => {
          if (enabledServiceCodes.includes(rate.service_code)) {
            unifiedRates.push({
              code: rate.service_code,
              name: rate.service_type || rate.service_code,
              carrierCode: carrier.carrierType,
              carrierId: carrier._id,
              cost: rate.shipping_amount?.amount || 0,
              transitDays: rate.delivery_days || null,
            });
          }
        });
      } catch (carrierErr) {
        console.error(
          `[Rate Fetching] Failed to fetch rates for ${carrier.carrierType}:`,
          carrierErr.message,
        );
      }
    });

    await Promise.all(rateRequests);
    unifiedRates.sort((a, b) => a.cost - b.cost);

    res.status(200).json({
      status: "success",
      results: unifiedRates.length,
      data: { rates: unifiedRates },
    });
  } catch (error) {
    return next(
      new AppError(
        "Fulfillment system was unable to calculate shipping rates.",
        502,
      ),
    );
  }
});

export const createOrderShipment = catchAsync(async (req, res, next) => {
  const { orderId } = req.params;
  const {
    packages,
    isResidential,
    carrierCode,
    serviceCode,
    cartoons,
    pallets,
    totalBoxes,
    totalWeightOunces,
    processingFees,
  } = req.body;

  const order = await Order.findById(orderId).populate("division customer");
  if (!order) return next(new AppError("Order not found in database.", 404));

  // --- STRICT STATUS ENFORCEMENT ---
  if (order.status !== "Picked") {
    return next(
      new AppError(
        'Shipment creation is restricted. Order status must be "Picked".',
        400,
      ),
    );
  }

  try {
    const result = await executeShipmentCreation(
      order,
      packages,
      isResidential,
      carrierCode,
      serviceCode,
      { cartoons, pallets, totalBoxes, totalWeightOunces, processingFees },
    );
    res.status(200).json({
      status: "success",
      message: result.wasUpdatedInPlace
        ? "Existing ShipStation shipment updated and set to pending."
        : "Shipment successfully created in ShipStation.",
      data: result,
    });
  } catch (error) {
    return next(new AppError(`ShipStation Rejected: ${error.message}`, 400));
  }
});

export const updateOrderShipment = catchAsync(async (req, res, next) => {
  const { orderId } = req.params;
  const {
    packages,
    isResidential,
    carrierCode,
    serviceCode,
    cartoons,
    pallets,
    totalBoxes,
    totalWeightOunces,
    processingFees,
  } = req.body;

  const order = await Order.findById(orderId).populate("division customer");
  if (!order) return next(new AppError("Order not found in database.", 404));

  if (order.status !== "Picked") {
    return next(
      new AppError('Order status must be "Picked" to update the shipment.', 400),
    );
  }

  try {
    const result = await executeShipmentCreation(
      order,
      packages,
      isResidential,
      carrierCode,
      serviceCode,
      { cartoons, pallets, totalBoxes, totalWeightOunces, processingFees },
    );

    res.status(200).json({
      status: "success",
      message: result.wasUpdatedInPlace
        ? "Existing ShipStation shipment updated and set to pending."
        : `Shipment recreated as ${result.order.orderNumber} in ShipStation.`,
      data: result,
    });
  } catch (error) {
    return next(new AppError(`ShipStation Rejected: ${error.message}`, 400));
  }
});

export const generateOrderLabel = catchAsync(async (req, res, next) => {
  const { orderId } = req.params;
  const {
    packages,
    weightInOunces,
    carrierCode,
    serviceCode,
    cartoons,
    pallets,
    totalBoxes,
    totalWeightOunces,
    processingFees,
  } = req.body;

  const order = await Order.findById(orderId).populate("division customer");
  if (!order) return next(new AppError("Order not found", 404));

  const finalCarrierType = carrierCode;
  const finalServiceCode = serviceCode;

  if (!finalCarrierType || !finalServiceCode)
    return next(
      new AppError("Shipping carrier and service code must be selected.", 400),
    );

  // 1. EXTRACT EXISTING SHIPMENT ID (Prevents Duplication)
  const shipmentId = order.shipstationDetails?.orderId;
  if (!shipmentId)
    return next(
      new AppError("No active ShipStation shipment found for this order.", 400),
    );

  let totalWeight = weightInOunces;
  if (packages && packages.length > 0) {
    totalWeight = packages.reduce(
      (acc, p) => acc + Number(p.weightInOunces || 0),
      0,
    );
  }

  // Ensure the division tag is applied on ShipStation before purchasing the label
  await syncShipmentDivisionTag(shipmentId, order);

  // 2. SHIPSTATION LABEL PAYLOAD
  const labelPayload = {
    carrier_id: finalCarrierType,
    service_code: finalServiceCode,
    weight: {
      value: totalWeight,
      units: "ounces",
    },
    packages: mapPackages(packages, totalWeight),
    validate_address: "no_validation",
    label_layout: "4x6",
    label_format: "pdf",
    label_download_type: "url",
    display_scheme: "label",
  };

  try {
    // Generates the label directly on the existing Shipment ID
    const labelResponse = await createLabelForShipment(
      shipmentId,
      labelPayload,
    );

    if (labelResponse?.hasErrors) {
      const errorMsg =
        labelResponse.shipments?.[0]?.errorMessage ||
        labelResponse.results?.[0]?.errorMessage ||
        "Failed to generate label.";
      return next(new AppError(`ShipStation Error: ${errorMsg}`, 400));
    }

    // Extract all tracking numbers & per-package weights (supports multi-box ShipStation labels)
    const ssLabelPackages = Array.isArray(labelResponse.packages)
      ? labelResponse.packages
      : [];

    const netSuitePackages = ssLabelPackages
      .filter((pkg) => pkg.tracking_number || pkg.trackingNumber)
      .map((pkg, idx) => {
        const weightVal = Number(pkg.weight?.value || 0);
        const weightUnit = String(pkg.weight?.unit || "").toLowerCase();
        let weightLbs = 0;

        if (weightUnit.startsWith("pound") || weightUnit === "lb") {
          weightLbs = weightVal;
        } else if (weightUnit.startsWith("ounce") || weightUnit === "oz") {
          weightLbs = weightVal / 16;
        } else {
          weightLbs = Number(packages?.[idx]?.weightInOunces || 0) / 16;
        }

        return {
          trackingNumber: String(
            pkg.tracking_number || pkg.trackingNumber,
          ).trim(),
          weightLbs: Number(Math.max(weightLbs, 0.1).toFixed(2)),
          description: `Box ${idx + 1}`,
        };
      });

    const primaryTrackingNumber =
      labelResponse.tracking_number ||
      labelResponse.trackingNumber ||
      netSuitePackages[0]?.trackingNumber ||
      "";

    const allTrackingNumbers =
      netSuitePackages.length > 0
        ? netSuitePackages.map((p) => p.trackingNumber)
        : primaryTrackingNumber
          ? [primaryTrackingNumber]
          : [];

    const resolvedShippingCost = Number(
      labelResponse.shipment_cost?.amount ??
        order.shippingDetails?.shippingCost ??
        0,
    );

    order.status = "Shipped";
    order.shippingDetails.trackingNumber = allTrackingNumbers.join(", ");
    order.shippingDetails.shippingCost = resolvedShippingCost;

    // Update internal metrics payload
    if (cartoons !== undefined) order.shippingDetails.cartoons = cartoons;
    if (pallets !== undefined) order.shippingDetails.pallets = pallets;
    if (totalBoxes !== undefined) order.shippingDetails.totalBoxes = totalBoxes;
    if (totalWeightOunces !== undefined)
      order.shippingDetails.totalWeightOunces = totalWeightOunces;

    // Sync frontend processing fees explicitly
    if (processingFees) order.processingFees = processingFees;

    if (packages && packages.length > 0) {
      order.shippingDetails.packages = packages.map((p) => ({
        packageCode: p.packageCode || "package",
        weightInOunces: Number(p.weightInOunces) || 16,
        length: Number(p.length) || 10,
        width: Number(p.width) || 10,
        height: Number(p.height) || 10,
      }));
    }

    order.shipstationDetails = {
      ...order.shipstationDetails,
      labelId: labelResponse.label_id || labelResponse.labelId,
      orderStatus: "label_purchased",
    };

    if (!order.shippedAt) {
      order.shippedAt = new Date();
    }

    // Include subtotal + processing fees + shipping cost cleanly
    const subtotalVal = Number(order.subtotal || 0);
    const processingFeeVal = Number(
      order.processingFees?.totalProcessingFee || 0,
    );
    order.totalAmount =
      Math.round((subtotalVal + processingFeeVal + resolvedShippingCost) * 100) /
      100;

    await order.save();

    let shipmentTracker = await Shipment.findOne({ order: order._id });
    if (!shipmentTracker) {
      shipmentTracker = new Shipment({
        order: order._id,
        division: order.division._id,
        shipStationLabelId:
          labelResponse.label_id || labelResponse.labelId || "",
        currentStatus: "Label Purchased",
        isLabelPurchased: true,
        isShipmentCreated: true,
        statusHistory: [
          {
            status: "Label Purchased",
            notes: `Label generated via ${finalCarrierType}.`,
          },
        ],
      });
    } else {
      shipmentTracker.isLabelPurchased = true;
      shipmentTracker.currentStatus = "Label Purchased";
      shipmentTracker.shipStationLabelId =
        labelResponse.label_id || labelResponse.labelId || "";
      shipmentTracker.statusHistory.push({
        status: "Label Purchased",
        notes: `Label generated via ${finalCarrierType}.`,
      });
    }

    // 3. NETSUITE SYNC: Transform order into Shipped Item Fulfillment with tracking
    let netSuiteSync = {
      attempted: false,
      synced: false,
      data: null,
      error: null,
    };

    if (
      order.orderSource === "NETSUITE" &&
      order.legacyNumber &&
      allTrackingNumbers.length > 0
    ) {
      netSuiteSync.attempted = true;
      try {
        const shipDateStr = String(
          labelResponse.ship_date || new Date().toISOString(),
        ).split("T")[0];

        const nsResult = await executeNetSuiteOrderFulfillment(
          order.legacyNumber,
          {
            trackingNumber: primaryTrackingNumber,
            trackingNumbers: allTrackingNumbers,
            packages: netSuitePackages,
            totalWeightOunces:
              Number(totalWeightOunces) ||
              Number(totalWeight) ||
              Number(order.shippingDetails?.totalWeightOunces || 0),
            shippingCost: resolvedShippingCost,
            shipDate: shipDateStr,
            carrierType:
              labelResponse.carrier_code ||
              order.shippingDetails?.carrierType ||
              finalCarrierType ||
              "",
            memo: `Shipped via COBRA (${order.orderNumber})`,
            locationId: 586,
          },
        );

        netSuiteSync.synced = true;
        netSuiteSync.data = nsResult;

        shipmentTracker.statusHistory.push({
          status: "NetSuite Synced",
          notes: `NetSuite ${nsResult.tranId} marked Shipped (Tracking: ${allTrackingNumbers.join(", ")}).`,
        });
      } catch (nsError) {
        const nsErrMsg =
          nsError.response?.data?.["o:errorDetails"]?.[0]?.detail ||
          nsError.message ||
          "NetSuite fulfillment sync failed.";

        console.error(
          `[NetSuite Sync Error] Order ${order.orderNumber} (${order.legacyNumber}):`,
          nsErrMsg,
        );

        netSuiteSync.error = nsErrMsg;
        shipmentTracker.statusHistory.push({
          status: "NetSuite Sync Failed",
          notes: `Label purchased, but NetSuite update failed: ${nsErrMsg}`,
        });
      }
    }

    await shipmentTracker.save();

    let labelData = labelResponse.label_data || labelResponse.labelData;
    let labelUrl =
      labelResponse.label_download?.pdf ||
      labelResponse.label_download?.href ||
      labelResponse.download_url ||
      labelResponse.label_url;

    // 4. SECURE PROXY: Intercept authenticated API links to bypass frontend 404s
    if (!labelData && labelUrl && labelUrl.includes("api.shipstation.com")) {
      const proxyBase64 = await fetchLabelBufferAsBase64(labelUrl);
      if (proxyBase64) {
        labelData = proxyBase64;
        labelUrl = null;
      }
    }

    res.status(200).json({
      status: "success",
      data: {
        order,
        labelData,
        labelUrl,
        trackingNumber: primaryTrackingNumber,
        trackingNumbers: allTrackingNumbers,
        netSuiteSync,
      },
    });
  } catch (error) {
    return next(new AppError(`ShipStation Label Error: ${error.message}`, 502));
  }
});

export const downloadOrderLabel = catchAsync(async (req, res, next) => {
  const { orderId } = req.params;

  const order = await Order.findById(orderId);
  if (!order) return next(new AppError("Order not found", 400));

  const externalId =
    order.shipstationDetails?.externalShipmentId ||
    order.orderNumber ||
    order._id.toString();

  try {
    const labelResponse = await getLabelByExternalId(externalId);

    let pdfUrl =
      labelResponse?.label_download?.pdf ||
      labelResponse?.label_download?.href ||
      labelResponse?.download_url;
    let labelData = labelResponse?.label_data || labelResponse?.labelData;

    // SECURE PROXY: Intercept authenticated API links to bypass frontend 404s
    if (!labelData && pdfUrl && pdfUrl.includes("api.shipstation.com")) {
      const proxyBase64 = await fetchLabelBufferAsBase64(pdfUrl);
      if (proxyBase64) {
        labelData = proxyBase64;
        pdfUrl = null;
      }
    }

    if (labelData) {
      return res.status(200).json({ status: "success", data: { labelData } });
    }

    if (pdfUrl) {
      return res
        .status(200)
        .json({ status: "success", data: { labelUrl: pdfUrl } });
    }

    return next(
      new AppError("Label data could not be retrieved from ShipStation.", 400),
    );
  } catch (error) {
    return next(new AppError(`ShipStation API Error: ${error.message}`, 502));
  }
});

export const voidOrderLabel = catchAsync(async (req, res, next) => {
  const { orderId } = req.params;
  const order = await Order.findById(orderId);
  if (!order) return next(new AppError("Order not found", 404));

  const labelId = order.shipstationDetails?.labelId;
  if (!labelId)
    return next(
      new AppError("No active label found for this order to void.", 400),
    );

  try {
    await voidLabel(labelId);

    order.status = "Pending";
    order.shippingDetails.trackingNumber = "";
    order.shippingDetails.shippingCost = 0;
    order.shippedAt = null;

    order.shipstationDetails.labelId = null;
    order.shipstationDetails.orderStatus = "pending";
    await order.save();

    let shipmentTracker = await Shipment.findOne({ order: order._id });
    if (shipmentTracker) {
      shipmentTracker.isLabelPurchased = false;
      shipmentTracker.currentStatus = "Label Voided";
      shipmentTracker.shipStationLabelId = "";
      shipmentTracker.statusHistory.push({
        status: "Label Voided",
        notes: "Label was manually voided.",
      });
      await shipmentTracker.save();
    }

    res.status(200).json({
      status: "success",
      message: "Label successfully voided.",
      data: { order },
    });
  } catch (error) {
    return next(
      new AppError(`ShipStation Void Label Error: ${error.message}`, 502),
    );
  }
});

export const cancelOrderShipment = catchAsync(async (req, res, next) => {
  const { orderId } = req.params;
  const order = await Order.findById(orderId);
  if (!order) return next(new AppError("Order not found", 404));

  const shipmentId = order.shipstationDetails?.orderId;
  if (!shipmentId)
    return next(
      new AppError("No shipment found for this order to cancel.", 400),
    );

  try {
    await cancelShipment(shipmentId);

    const shouldRestock = !["Cancelled", "Delivered", "Billed"].includes(
      order.status,
    );

    order.status = "Cancelled";
    order.cancelledAt = order.cancelledAt || new Date();
    order.shippedAt = null;
    order.shipstationDetails.orderId = null;
    order.shipstationDetails.labelId = null;
    order.shipstationDetails.orderStatus = "cancelled";
    await order.save();

    if (shouldRestock && Array.isArray(order.items) && order.items.length > 0) {
      const customerId = order.customer?._id || order.customer;
      try {
        await Promise.all(
          order.items.map(async (item) => {
            const restockQty = Number(item.quantity) || 1;
            await Inventory.findOneAndUpdate(
              {
                $or: [{ sku: item.sku }, { corporateSku: item.sku }],
                customer: customerId,
              },
              {
                $inc: { available: restockQty },
                $push: {
                  auditLedger: {
                    event: "Order Cancellation Restock",
                    referenceId: order.orderNumber,
                    quantityDelta: restockQty,
                  },
                },
              },
              { new: true, runValidators: true },
            );
          }),
        );
      } catch (invError) {
        console.error(
          `[Inventory Sync Warning] Failed to restock:`,
          invError.message,
        );
      }
    }

    let shipmentTracker = await Shipment.findOne({ order: order._id });
    if (shipmentTracker) {
      shipmentTracker.isShipmentCreated = false;
      shipmentTracker.isLabelPurchased = false;
      shipmentTracker.currentStatus = "Shipment Cancelled";
      shipmentTracker.shipStationLabelId = "";
      shipmentTracker.statusHistory.push({
        status: "Shipment Cancelled",
        notes:
          "Shipment cancelled in ShipStation; COBRA order marked as Cancelled.",
      });
      await shipmentTracker.save();
    }

    res.status(200).json({
      status: "success",
      message: "Shipment cancelled in ShipStation and order marked as Cancelled.",
      data: { order },
    });
  } catch (error) {
    return next(
      new AppError(`ShipStation Cancel Shipment Error: ${error.message}`, 502),
    );
  }
});

// --- Fetch Freight Provider Accounts ---
export const fetchFreightProviders = catchAsync(async (req, res, next) => {
  try {
    const response = await getFreightProviders();
    const providers = response?.freight_provider_accounts || [];

    res.status(200).json({
      status: "success",
      results: providers.length,
      data: { providers },
    });
  } catch (error) {
    return next(new AppError(`ShipStation Error: ${error.message}`, 502));
  }
});

export const fetchShipmentById = catchAsync(async (req, res, next) => {
  const { shipmentId } = req.params;
  if (!shipmentId) return next(new AppError("Shipment ID is required.", 400));

  try {
    const shipment = await getShipmentById(shipmentId);
    const liveStatus = String(
      shipment?.shipment_status || shipment?.shipmentStatus || "",
    ).toLowerCase();

    let syncedCancellation = false;
    let syncedOrder = null;

    // If cancelled on ShipStation, automatically sync the linked COBRA order to Cancelled
    if (liveStatus === "cancelled") {
      const linkedOrder = await Order.findOne({
        "shipstationDetails.orderId": shipmentId,
      });

      if (linkedOrder) {
        const syncResult = await syncOrderCancellationFromShipStation(
          linkedOrder,
          shipment,
        );
        syncedCancellation = syncResult.synced;
        if (syncResult.synced) {
          syncedOrder = syncResult.order;
        }
      }
    }

    res.status(200).json({
      status: "success",
      data: {
        shipment,
        syncedCancellation,
        ...(syncedOrder ? { order: syncedOrder } : {}),
      },
    });
  } catch (error) {
    return next(new AppError(`ShipStation Error: ${error.message}`, 502));
  }
});

export const THOMAS_DAMBO_WOO_STORE_ID = process.env.THOMAS_DAMBO_WOO_STORE_ID;

export const fetchShipmentsByStore = catchAsync(async (req, res, next) => {
  const storeId =
    req.params.storeId || req.query.storeId || THOMAS_DAMBO_WOO_STORE_ID;

  if (!storeId) {
    return next(new AppError("Store ID is required.", 400));
  }

  try {
    const result = await getShipmentsByStoreId(storeId, req.query);

    res.status(200).json({
      status: "success",
      results: result.shipments.length,
      data: {
        storeId: result.storeId,
        pagesFetched: result.pagesFetched,
        shipments: result.shipments,
      },
    });
  } catch (error) {
    return next(new AppError(`ShipStation Error: ${error.message}`, 502));
  }
});