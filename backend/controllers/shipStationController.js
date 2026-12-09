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
  clearShipStationServiceCache,
  getRates,
  getWarehouses,
  getCarriers,
  getCarrierPackages,
  createLabel,
  createShipment,
  updateShipment,
  restoreShipment,
  getLabelById,
  getLabelByExternalId,
  getLabelsByShipmentId,
  cancelShipment,
  voidLabel,
  createLabelForShipment,
  fetchLabelBufferAsBase64,
  createTag,
  addTagToShipment,
  removeTagFromShipment,
  getRateShoppers,
  getRatesWithShipmentId,
  getFreightProviders,
  getShipmentById,
  getShipments,
  getShipmentsByStoreId,
} from "../services/shipStationService.js";

const originZip =
  process.env.SHIPSTATION_ORIGIN_ZIP?.replace(/['"]/g, "").trim() || "08036";

// Single-flight deduplication + cooldown for batch sync
let activeBatchSyncPromise = null;
let lastBatchSyncResult = null;
let lastBatchSyncAt = 0;
const BATCH_SYNC_COOLDOWN_MS = 20 * 1000;

// Bounded concurrency helper to prevent ShipStation 429 bursts
const runWithConcurrency = async (items, limit, worker) => {
  if (!Array.isArray(items) || items.length === 0) return [];
  const results = new Array(items.length);
  let cursor = 0;

  const runner = async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx], idx);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => runner()),
  );
  return results;
};

// Lightweight projection for OrdersPage list view (~95% payload reduction)
const toSlimStoreShipment = (sh) => {
  const shipTo = sh?.ship_to || {};
  return {
    shipment_id: sh?.shipment_id || sh?.shipmentId || "",
    shipment_number: sh?.shipment_number || "",
    external_shipment_id: sh?.external_shipment_id || "",
    shipment_status: sh?.shipment_status || sh?.shipmentStatus || "pending",
    created_at: sh?.created_at || sh?.ship_date || null,
    ship_date: sh?.ship_date || null,
    carrier_code: sh?.carrier_code || "",
    service_code: sh?.service_code || "",
    ship_to: {
      name: shipTo.name || "",
      company_name: shipTo.company_name || "",
      email: shipTo.email || "",
      phone: shipTo.phone || "",
      address_line1: shipTo.address_line1 || "",
      address_line2: shipTo.address_line2 || "",
      city_locality: shipTo.city_locality || "",
      state_province: shipTo.state_province || "",
      postal_code: shipTo.postal_code || "",
      country_code: shipTo.country_code || "US",
    },
    items: Array.isArray(sh?.items)
      ? sh.items.map((item) => ({
          sku: item.sku || "UNKNOWN",
          name: item.name || "WooCommerce Item",
          quantity: Number(item.quantity) || 1,
        }))
      : [],
  };
};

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

// --- HELPER: Strictly Pure Ship From Address ---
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

// --- HELPER: Resolve Division Tag from MongoDB ---
const resolveDivisionTagInfo = async (order) => {
  const divObj =
    order?.division && typeof order.division === "object"
      ? order.division
      : null;
  const divisionId = divObj?._id || order?.division;

  let divisionDoc = divObj;

  if (divisionId && !divObj?.tagName) {
    const freshDivision = await Division.findById(divisionId)
      .select("tagName divisionCode divisionName")
      .lean();
    if (freshDivision) {
      divisionDoc = freshDivision;
    }
  }

  const tagName = String(divisionDoc?.tagName || "").trim();
  const divisionCode = String(divisionDoc?.divisionCode || "").trim();
  const divisionName = String(divisionDoc?.divisionName || "").trim();

  const desiredTag = tagName || divisionCode || divisionName || "";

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
  overrideTagName = "",
) => {
  if (!shipmentId || !order) return null;

  const { desiredTag: resolvedTag, staleCandidates } =
    await resolveDivisionTagInfo(order);
  const desiredTag = String(resolvedTag || overrideTagName || "").trim();
  if (!desiredTag) return null;

  const existingTagNames = (
    Array.isArray(existingShipmentTags) ? existingShipmentTags : []
  )
    .map((t) => (typeof t === "string" ? t : t?.name))
    .filter(Boolean);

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

  const alreadyHasDesiredTag = existingTagNames.some(
    (name) => name.toLowerCase() === desiredTag.toLowerCase(),
  );

  if (!alreadyHasDesiredTag) {
    try {
      await addTagToShipment(shipmentId, desiredTag);
    } catch (tagError) {
      try {
        await createTag(desiredTag);
        await addTagToShipment(shipmentId, desiredTag);
      } catch (retryError) {
        console.warn(
          `[ShipStation Warning]: Failed to assign tag '${desiredTag}' to shipment ${shipmentId}:`,
          retryError.message || tagError.message,
        );
        return null;
      }
    }
  }

  return desiredTag;
};

// --- HELPER: Build Writable ShipStation v2 Shipment Body ---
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
// SHARED HELPER: TWO-WAY INBOUND SYNC (SHIPSTATION -> COBRA ORDER)
// Syncs Shipped (label_purchased), Label Voided -> Pending, Delivered, Hold, and Cancelled
// =====================================================================

const extractLabelDetailsFromShipStation = async (order, liveShipment) => {
  const pkgTracking = Array.isArray(liveShipment?.packages)
    ? liveShipment.packages
        .map((p) => p?.tracking_number || p?.trackingNumber)
        .filter(Boolean)
    : [];

  const directTracking =
    liveShipment?.tracking_number || liveShipment?.trackingNumber || "";

  let trackingNumbers =
    pkgTracking.length > 0
      ? pkgTracking
      : directTracking
        ? [String(directTracking).trim()]
        : [];

  let labelId =
    liveShipment?.label_id ||
    liveShipment?.labelId ||
    order.shipstationDetails?.labelId ||
    null;

  let shippingCost = Number(
    liveShipment?.shipment_cost?.amount ??
      liveShipment?.shipping_cost?.amount ??
      0,
  );

  let shipDate = liveShipment?.ship_date || null;

  if (trackingNumbers.length === 0 || !labelId || shippingCost <= 0) {
    let labelObj = null;

    const shipmentId =
      liveShipment?.shipment_id ||
      liveShipment?.shipmentId ||
      order.shipstationDetails?.orderId;

    if (shipmentId) {
      try {
        const byShipmentResp = await getLabelsByShipmentId(shipmentId);
        const labelsList = Array.isArray(byShipmentResp?.labels)
          ? byShipmentResp.labels
          : [];
        labelObj = labelsList.find((l) => l && l.voided !== true) || null;
      } catch {
        // Fallback below
      }
    }

    if (!labelObj) {
      const externalId =
        liveShipment?.external_shipment_id ||
        order.shipstationDetails?.externalShipmentId ||
        order.orderNumber ||
        order._id.toString();

      try {
        const labelResp = await getLabelByExternalId(externalId);
        const candidate = Array.isArray(labelResp?.labels)
          ? labelResp.labels.find((l) => l && l.voided !== true)
          : labelResp;
        if (candidate && candidate.voided !== true) {
          labelObj = candidate;
        }
      } catch {
        // Non-fatal
      }
    }

    if (labelObj) {
      if (!labelId) {
        labelId = labelObj.label_id || labelObj.labelId || null;
      }
      if (trackingNumbers.length === 0) {
        const lblPkgTracking = Array.isArray(labelObj.packages)
          ? labelObj.packages
              .map((p) => p?.tracking_number || p?.trackingNumber)
              .filter(Boolean)
          : [];
        const lblDirectTracking =
          labelObj.tracking_number || labelObj.trackingNumber || "";

        trackingNumbers =
          lblPkgTracking.length > 0
            ? lblPkgTracking
            : lblDirectTracking
              ? [String(lblDirectTracking).trim()]
              : [];
      }
      if (shippingCost <= 0) {
        shippingCost = Number(labelObj.shipment_cost?.amount ?? 0);
      }
      if (!shipDate && labelObj.ship_date) {
        shipDate = labelObj.ship_date;
      }
    }
  }

  return {
    labelId,
    trackingNumbers: [...new Set(trackingNumbers.map((t) => String(t).trim()))],
    shippingCost,
    shipDate,
  };
};

const applyLabelVoidedToCobraOrder = async (order, liveShipment) => {
  const subtotalVal = Number(order.subtotal || 0);
  const processingFeeVal = Number(
    order.processingFees?.totalProcessingFee || 0,
  );
  const resetTotalAmount =
    Math.round((subtotalVal + processingFeeVal) * 100) / 100;

  const updatedOrder = await Order.findOneAndUpdate(
    {
      _id: order._id,
      status: { $nin: ["Delivered", "Billed", "Cancelled"] },
      $or: [
        { status: "Shipped" },
        { "shipstationDetails.orderStatus": "label_purchased" },
        { "shipstationDetails.labelId": { $nin: [null, ""] } },
      ],
    },
    {
      $set: {
        status: "Pending",
        shippedAt: null,
        "shippingDetails.trackingNumber": "",
        "shippingDetails.shippingCost": 0,
        "shipstationDetails.labelId": null,
        "shipstationDetails.orderStatus": "pending",
        totalAmount: resetTotalAmount,
      },
    },
    { returnDocument: "after" },
  );

  if (!updatedOrder) {
    return { synced: false, order, shipment: liveShipment };
  }

  try {
    const shipmentTracker = await Shipment.findOne({ order: order._id });
    if (shipmentTracker) {
      shipmentTracker.isLabelPurchased = false;
      shipmentTracker.currentStatus = "Label Voided";
      shipmentTracker.shipStationLabelId = "";
      shipmentTracker.statusHistory.push({
        status: "Label Voided",
        notes:
          "Label voided in ShipStation; COBRA order status reverted to Pending.",
      });
      await shipmentTracker.save();
    }
  } catch (trackerErr) {
    console.warn(
      `[Shipment Tracker Warning] Failed to update tracker on ShipStation label void:`,
      trackerErr.message,
    );
  }

  order.status = updatedOrder.status;
  order.shippedAt = null;
  order.totalAmount = updatedOrder.totalAmount;
  if (order.shippingDetails) {
    order.shippingDetails.trackingNumber = "";
    order.shippingDetails.shippingCost = 0;
  }
  if (order.shipstationDetails) {
    order.shipstationDetails.labelId = null;
    order.shipstationDetails.orderStatus = "pending";
  }

  return {
    synced: true,
    action: "label_voided",
    order,
    shipment: liveShipment,
  };
};

export const syncOrderFromShipStation = async (
  order,
  prefetchedShipment = null,
  { allowRemoteLookup = true, verifyLabelApi = true } = {},
) => {
  if (!order) return { synced: false, order };

  const shipmentId = order.shipstationDetails?.orderId;
  const storedSsStatus = String(
    order.shipstationDetails?.orderStatus || "",
  ).toLowerCase();
  const storedLabelId = order.shipstationDetails?.labelId || null;

  if (!shipmentId || ["Delivered", "Billed"].includes(order.status)) {
    return { synced: false, order };
  }

  let liveShipment = prefetchedShipment;
  if (!liveShipment) {
    if (!allowRemoteLookup) {
      return { synced: false, order };
    }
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

  if (!liveStatus) {
    return { synced: false, order, shipment: liveShipment };
  }

  const now = new Date();

  // 1. LABEL VOIDED ON SHIPSTATION -> REVERT COBRA TO "Pending"
  const hadPurchasedLabelInCobra =
    storedSsStatus === "label_purchased" || Boolean(storedLabelId);

  if (liveStatus === "pending" && hadPurchasedLabelInCobra) {
    return applyLabelVoidedToCobraOrder(order, liveShipment);
  }

  if (
    verifyLabelApi &&
    storedLabelId &&
    (liveStatus === "label_purchased" || liveStatus === "processing")
  ) {
    try {
      const labelDoc = await getLabelById(storedLabelId);
      if (labelDoc?.voided === true) {
        return applyLabelVoidedToCobraOrder(order, liveShipment);
      }
    } catch {
      // Non-fatal
    }
  }

  // 2. SHIPPED / LABEL PURCHASED ON SHIPSTATION -> SYNC TO COBRA "Shipped"
  if (liveStatus === "label_purchased" || liveStatus === "shipped") {
    const alreadySyncedShipped =
      order.status === "Shipped" &&
      storedSsStatus === "label_purchased" &&
      Boolean(order.shippingDetails?.trackingNumber);

    if (alreadySyncedShipped) {
      return { synced: false, order, shipment: liveShipment };
    }

    const { labelId, trackingNumbers, shippingCost, shipDate } =
      await extractLabelDetailsFromShipStation(order, liveShipment);

    const finalTracking =
      trackingNumbers.join(", ") ||
      order.shippingDetails?.trackingNumber ||
      "";
    const finalShippingCost =
      shippingCost > 0
        ? shippingCost
        : Number(order.shippingDetails?.shippingCost || 0);
    const subtotalVal = Number(order.subtotal || 0);
    const processingFeeVal = Number(
      order.processingFees?.totalProcessingFee || 0,
    );
    const newTotalAmount =
      Math.round((subtotalVal + processingFeeVal + finalShippingCost) * 100) /
      100;

    const shippedTimestamp =
      order.shippedAt || (shipDate ? new Date(shipDate) : now);
    const createdTimestamp = order.shipmentCreatedAt || shippedTimestamp;

    const updatedOrder = await Order.findOneAndUpdate(
      {
        _id: order._id,
        status: { $nin: ["Delivered", "Billed", "Cancelled"] },
        $or: [
          { status: { $ne: "Shipped" } },
          { "shipstationDetails.orderStatus": { $ne: "label_purchased" } },
        ],
      },
      {
        $set: {
          status: "Shipped",
          shipmentCreatedAt: createdTimestamp,
          shippedAt: shippedTimestamp,
          "shippingDetails.trackingNumber": finalTracking,
          "shippingDetails.shippingCost": finalShippingCost,
          "shipstationDetails.orderStatus": "label_purchased",
          ...(labelId ? { "shipstationDetails.labelId": labelId } : {}),
          totalAmount: newTotalAmount,
        },
      },
      { returnDocument: "after" },
    );

    if (!updatedOrder) {
      return { synced: false, order, shipment: liveShipment };
    }

    try {
      const shipmentTracker = await Shipment.findOne({ order: order._id });
      const trackingNote = finalTracking
        ? ` (Tracking: ${finalTracking})`
        : "";
      if (shipmentTracker) {
        shipmentTracker.isShipmentCreated = true;
        shipmentTracker.isLabelPurchased = true;
        shipmentTracker.currentStatus = "Label Purchased";
        if (labelId) shipmentTracker.shipStationLabelId = labelId;
        shipmentTracker.statusHistory.push({
          status: "Label Purchased",
          notes: `Label purchased in ShipStation; COBRA order status synced to Shipped.${trackingNote}`,
        });
        await shipmentTracker.save();
      }
    } catch (trackerErr) {
      console.warn(
        `[Shipment Tracker Warning] Failed to update tracker on ShipStation label purchase:`,
        trackerErr.message,
      );
    }

    order.status = updatedOrder.status;
    order.shipmentCreatedAt = updatedOrder.shipmentCreatedAt;
    order.shippedAt = updatedOrder.shippedAt;
    order.totalAmount = updatedOrder.totalAmount;
    if (order.shippingDetails) {
      order.shippingDetails.trackingNumber = finalTracking;
      order.shippingDetails.shippingCost = finalShippingCost;
    }
    if (order.shipstationDetails) {
      order.shipstationDetails.orderStatus = "label_purchased";
      if (labelId) order.shipstationDetails.labelId = labelId;
    }

    return {
      synced: true,
      action: "shipped",
      order,
      shipment: liveShipment,
    };
  }

  // 3. DELIVERED ON SHIPSTATION -> SYNC TO COBRA "Delivered"
  if (liveStatus === "delivered") {
    if (order.status === "Delivered" || order.status === "Cancelled") {
      return { synced: false, order, shipment: liveShipment };
    }

    const deliveredTimestamp = order.deliveredAt || now;
    const shippedTimestamp = order.shippedAt || deliveredTimestamp;

    const updatedOrder = await Order.findOneAndUpdate(
      {
        _id: order._id,
        status: { $nin: ["Delivered", "Billed", "Cancelled"] },
      },
      {
        $set: {
          status: "Delivered",
          shippedAt: shippedTimestamp,
          deliveredAt: deliveredTimestamp,
          "shipstationDetails.orderStatus": "delivered",
        },
      },
      { returnDocument: "after" },
    );

    if (!updatedOrder) {
      return { synced: false, order, shipment: liveShipment };
    }

    try {
      const shipmentTracker = await Shipment.findOne({ order: order._id });
      if (shipmentTracker) {
        shipmentTracker.currentStatus = "Delivered";
        shipmentTracker.statusHistory.push({
          status: "Delivered",
          notes: "Shipment marked Delivered in ShipStation; COBRA order synced.",
        });
        await shipmentTracker.save();
      }
    } catch (trackerErr) {
      console.warn(
        `[Shipment Tracker Warning] Failed to update tracker on delivery:`,
        trackerErr.message,
      );
    }

    order.status = updatedOrder.status;
    order.shippedAt = updatedOrder.shippedAt;
    order.deliveredAt = updatedOrder.deliveredAt;
    if (order.shipstationDetails) {
      order.shipstationDetails.orderStatus = "delivered";
    }

    return {
      synced: true,
      action: "delivered",
      order,
      shipment: liveShipment,
    };
  }

  // 4. ON HOLD ON SHIPSTATION -> SYNC TO COBRA "Hold"
  if (liveStatus === "on_hold") {
    if (!["New", "Pending", "Picked"].includes(order.status)) {
      return { synced: false, order, shipment: liveShipment };
    }

    const updatedOrder = await Order.findOneAndUpdate(
      {
        _id: order._id,
        status: { $in: ["New", "Pending", "Picked"] },
      },
      {
        $set: {
          status: "Hold",
          "shipstationDetails.orderStatus": "on_hold",
        },
      },
      { returnDocument: "after" },
    );

    if (!updatedOrder) {
      return { synced: false, order, shipment: liveShipment };
    }

    order.status = updatedOrder.status;
    if (order.shipstationDetails) {
      order.shipstationDetails.orderStatus = "on_hold";
    }

    return {
      synced: true,
      action: "hold",
      order,
      shipment: liveShipment,
    };
  }

  // 5. RELEASED FROM HOLD ON SHIPSTATION ("pending") -> RESTORE COBRA FROM "Hold"
  if (
    liveStatus === "pending" &&
    order.status === "Hold" &&
    storedSsStatus === "on_hold"
  ) {
    const restoredStatus = order.shipmentCreatedAt ? "Picked" : "New";
    const updatedOrder = await Order.findOneAndUpdate(
      {
        _id: order._id,
        status: "Hold",
      },
      {
        $set: {
          status: restoredStatus,
          "shipstationDetails.orderStatus": "pending",
        },
      },
      { returnDocument: "after" },
    );

    if (!updatedOrder) {
      return { synced: false, order, shipment: liveShipment };
    }

    order.status = updatedOrder.status;
    if (order.shipstationDetails) {
      order.shipstationDetails.orderStatus = "pending";
    }

    return {
      synced: true,
      action: "unhold",
      order,
      shipment: liveShipment,
    };
  }

  // 6. CANCELLED ON SHIPSTATION -> SYNC TO COBRA "Cancelled"
  if (
    liveStatus === "cancelled" &&
    order.status !== "Cancelled" &&
    !(order.status === "Picked" && storedSsStatus === "cancelled")
  ) {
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
      { returnDocument: "after" },
    );

    if (!updatedOrder) {
      return { synced: false, order, shipment: liveShipment };
    }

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
              { returnDocument: "after", runValidators: true },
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

    order.status = updatedOrder.status;
    order.cancelledAt = updatedOrder.cancelledAt;
    if (order.shipstationDetails) {
      order.shipstationDetails.orderStatus = "cancelled";
      order.shipstationDetails.labelId = null;
    }

    return {
      synced: true,
      action: "cancelled",
      order,
      shipment: liveShipment,
    };
  }

  return { synced: false, order, shipment: liveShipment };
};

export const syncOrderCancellationFromShipStation = syncOrderFromShipStation;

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

  if (existingLiveStatus === "label_purchased") {
    throw new Error(
      "Cannot update a ShipStation shipment after a shipping label has already been purchased.",
    );
  }

  const isRecreatingCancelled = existingLiveStatus === "cancelled";
  const isUpdatingPending =
    Boolean(existingShipmentId) && existingLiveStatus === "pending";

  let processedShipment = null;
  let wasUpdatedInPlace = false;
  let finalExternalShipmentId = displayId;

  if (isUpdatingPending) {
    const { create_sales_order, ...writableUpdateBody } = baseShipmentBody;
    const updatePayload = {
      ...writableUpdateBody,
      external_shipment_id:
        existingLiveShipment?.external_shipment_id ||
        order.shipstationDetails?.externalShipmentId ||
        displayId,
      ...(existingLiveShipment?.shipment_number
        ? { shipment_number: existingLiveShipment.shipment_number }
        : {}),
    };

    const updated = await updateShipment(existingShipmentId, updatePayload);
    if (updated && (updated.shipment_id || updated.shipmentId)) {
      processedShipment = updated;
      wasUpdatedInPlace = true;
      finalExternalShipmentId =
        updated.external_shipment_id || updatePayload.external_shipment_id;
    }
  }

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

      const { create_sales_order, ...writableUpdateBody } = baseShipmentBody;
      const updated = await updateShipment(
        existingShipmentId,
        writableUpdateBody,
      );
      const updatedStatus = String(
        updated?.shipment_status || updated?.shipmentStatus || "",
      ).toLowerCase();

      if (updated && updatedStatus && updatedStatus !== "cancelled") {
        processedShipment = updated;
        wasUpdatedInPlace = true;
        finalExternalShipmentId = updated.external_shipment_id || displayId;
      }
    } catch (updateErr) {
      console.warn(
        `[ShipStation] In-place update of cancelled shipment ${existingShipmentId} rejected (${updateErr.message}); creating a fresh pending shipment.`,
      );
    }
  }

  if (!processedShipment) {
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

  const existingTags = wasUpdatedInPlace
    ? processedShipment.tags || existingLiveShipment?.tags || []
    : processedShipment.tags || [];

  const appliedDivisionTag = await syncShipmentDivisionTag(
    resolvedShipmentId,
    order,
    existingTags,
  );

  const previousOrderNumber = order.orderNumber;
  if (
    !wasUpdatedInPlace &&
    isRecreatingCancelled &&
    resolvedExternalId &&
    resolvedExternalId !== order.orderNumber
  ) {
    order.orderNumber = resolvedExternalId;
  }

  order.shippingDetails.carrierId = carrier._id;
  order.shippingDetails.carrierType = finalCarrierType;
  order.shippingDetails.serviceCode = finalServiceCode;
  order.shippingDetails.shipStationId = carrier.shipStationId || "";

  if (isRecreatingCancelled) {
    order.shippingDetails.trackingNumber = "";
    order.cancelledAt = null;
  }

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

  const preservedOrderKey =
    wasUpdatedInPlace && order.shipstationDetails?.orderKey
      ? order.shipstationDetails.orderKey
      : resolvedExternalId || processedShipment.shipmentId || "";

  order.shipstationDetails = {
    orderId: resolvedShipmentId,
    labelId: null,
    orderKey: preservedOrderKey,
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
  lastBatchSyncAt = 0;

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
      statusHistory: [{ status: "Shipment Created", notes: historyNote }],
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
    const warehouses = await getWarehouses({ force: req.query.force === "true" });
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
    const carriers = await getCarriers({ force: req.query.force === "true" });
    const filteredCarriers = (carriers?.carriers || []).map((carrier) => ({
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
      results: filteredCarriers.length,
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
    const packages = await getCarrierPackages(carrierId, {
      force: req.query.force === "true",
    });
    res.status(200).json({ status: "success", data: packages });
  } catch (error) {
    return next(new AppError(`ShipStation Error: ${error.message}`, 502));
  }
});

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
    })
      .select("division")
      .lean();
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
    })
      .select("shipStationId")
      .lean();
    rateOptions.carrier_ids = configuredCarriers
      .map((c) => c.shipStationId)
      .filter(Boolean);

    const response = await getRatesWithShipmentId(shipmentId, rateOptions);
    const rawRates = response?.rate_response?.rates || [];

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
  }).lean();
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
      results: normalizedRates.length,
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
  }).lean();
  if (!configuredCarriers || configuredCarriers.length === 0) {
    return res.status(200).json({ status: "success", data: { rates: [] } });
  }

  const unifiedRates = [];

  try {
    await Promise.all(
      configuredCarriers.map(async (carrier) => {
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
          if (ssRates.length === 0) return;

          const enabledServiceCodes = new Set(
            (carrier.enabledServices || [])
              .filter((s) => s.isActive)
              .map((s) => s.serviceCode),
          );
          ssRates.forEach((rate) => {
            if (enabledServiceCodes.has(rate.service_code)) {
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
      }),
    );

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

  if (["Cancelled", "Shipped", "Delivered", "Billed"].includes(order.status)) {
    return next(
      new AppError(
        `Cannot update ShipStation shipment when order status is "${order.status}".`,
        400,
      ),
    );
  }

  const hasExistingShipment = Boolean(order.shipstationDetails?.orderId);
  const isStoredCancelled =
    String(order.shipstationDetails?.orderStatus || "").toLowerCase() ===
    "cancelled";

  if (order.status !== "Picked" && (!hasExistingShipment || isStoredCancelled)) {
    return next(
      new AppError(
        'Order status must be "Picked" to create or recreate the shipment.',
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
        ? "Existing ShipStation shipment updated."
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

  await syncShipmentDivisionTag(shipmentId, order);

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

    if (cartoons !== undefined) order.shippingDetails.cartoons = cartoons;
    if (pallets !== undefined) order.shippingDetails.pallets = pallets;
    if (totalBoxes !== undefined) order.shippingDetails.totalBoxes = totalBoxes;
    if (totalWeightOunces !== undefined)
      order.shippingDetails.totalWeightOunces = totalWeightOunces;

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
    lastBatchSyncAt = 0;

    let labelData = labelResponse.label_data || labelResponse.labelData;
    let labelUrl =
      labelResponse.label_download?.pdf ||
      labelResponse.label_download?.href ||
      labelResponse.download_url ||
      labelResponse.label_url;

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

  const order = await Order.findById(orderId)
    .select("orderNumber shipstationDetails")
    .lean();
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

    const subtotalVal = Number(order.subtotal || 0);
    const processingFeeVal = Number(
      order.processingFees?.totalProcessingFee || 0,
    );

    order.status = "Pending";
    order.shippingDetails.trackingNumber = "";
    order.shippingDetails.shippingCost = 0;
    order.shippedAt = null;
    order.totalAmount =
      Math.round((subtotalVal + processingFeeVal) * 100) / 100;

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

    lastBatchSyncAt = 0;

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
              { returnDocument: "after", runValidators: true },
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

    lastBatchSyncAt = 0;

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

export const fetchFreightProviders = catchAsync(async (req, res, next) => {
  try {
    const response = await getFreightProviders({
      force: req.query.force === "true",
    });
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

    let synced = false;
    let syncedAction = null;
    let syncedOrder = null;
    let appliedDivisionTag = null;

    const linkedOrder = await Order.findOne({
      "shipstationDetails.orderId": shipmentId,
    }).populate("division", "divisionName divisionCode tagName");

    if (linkedOrder) {
      const syncResult = await syncOrderFromShipStation(linkedOrder, shipment, {
        allowRemoteLookup: true,
        verifyLabelApi: true,
      });
      synced = syncResult.synced;
      syncedAction = syncResult.action || null;
      if (syncResult.synced) {
        syncedOrder = syncResult.order;
        lastBatchSyncAt = 0;
      }

      if (
        linkedOrder.orderSource === "WOOCOMMERCE" &&
        linkedOrder.status !== "Cancelled"
      ) {
        appliedDivisionTag = await syncShipmentDivisionTag(
          shipmentId,
          linkedOrder,
          shipment?.tags || [],
        );

        if (appliedDivisionTag && shipment) {
          const currentTags = Array.isArray(shipment.tags) ? shipment.tags : [];
          const hasTag = currentTags.some(
            (t) =>
              String(typeof t === "string" ? t : t?.name || "").toLowerCase() ===
              appliedDivisionTag.toLowerCase(),
          );
          if (!hasTag) {
            shipment.tags = [...currentTags, { name: appliedDivisionTag }];
          }
        }
      }
    }

    res.status(200).json({
      status: "success",
      data: {
        shipment,
        synced,
        syncedAction,
        syncedCancellation: synced && syncedAction === "cancelled",
        appliedDivisionTag,
        ...(syncedOrder ? { order: syncedOrder } : {}),
      },
    });
  } catch (error) {
    return next(new AppError(`ShipStation Error: ${error.message}`, 502));
  }
});

// Fast single-request batch sync (cooldown-protected + deduplicated + bounded concurrency)
export const syncActiveShipStationOrders = catchAsync(async (req, res, next) => {
  const force =
    req.query?.force === "true" ||
    req.body?.force === true ||
    req.body?.force === "true";

  if (
    !force &&
    lastBatchSyncResult &&
    Date.now() - lastBatchSyncAt < BATCH_SYNC_COOLDOWN_MS
  ) {
    return res.status(200).json({
      status: "success",
      data: { ...lastBatchSyncResult, cached: true },
    });
  }

  if (force) {
    clearShipStationServiceCache("shipments:");
  }

  if (!activeBatchSyncPromise) {
    activeBatchSyncPromise = (async () => {
      const openOrders = await Order.find({
        "shipstationDetails.orderId": { $exists: true, $nin: [null, ""] },
        status: { $nin: ["Delivered", "Billed", "Cancelled"] },
      })
        .select(
          "_id orderNumber status subtotal processingFees shippingDetails shipstationDetails items customer shipmentCreatedAt shippedAt deliveredAt cancelledAt",
        )
        .sort("-createdAt")
        .limit(100);

      if (openOrders.length === 0) {
        return { checked: 0, syncedCount: 0, updatedOrders: [] };
      }

      const recentMap = new Map();
      try {
        const recentResp = await getShipments(
          {
            page_size: 200,
            sort_by: "modified_at",
            sort_dir: "desc",
          },
          { force },
        );
        const list = Array.isArray(recentResp?.shipments)
          ? recentResp.shipments
          : [];
        list.forEach((sh) => {
          const sid = sh?.shipment_id || sh?.shipmentId;
          if (sid) recentMap.set(String(sid), sh);
        });
      } catch (batchErr) {
        console.warn("[ShipStation Batch Sync] Failed:", batchErr.message);
        return { checked: openOrders.length, syncedCount: 0, updatedOrders: [] };
      }

      const candidates = openOrders
        .map((order) => {
          const ssId = String(order.shipstationDetails?.orderId || "");
          const prefetched = recentMap.get(ssId);
          return prefetched ? { order, prefetched } : null;
        })
        .filter(Boolean);

      const updatedOrders = [];

      await runWithConcurrency(candidates, 4, async ({ order, prefetched }) => {
        try {
          const result = await syncOrderFromShipStation(order, prefetched, {
            allowRemoteLookup: false,
            verifyLabelApi: false,
          });
          if (result.synced) {
            updatedOrders.push({
              orderId: order._id,
              orderNumber: order.orderNumber,
              status: order.status,
              action: result.action,
            });
          }
        } catch (err) {
          console.warn(
            `[ShipStation Sync Warning] Order ${order.orderNumber}:`,
            err.message,
          );
        }
      });

      return {
        checked: openOrders.length,
        syncedCount: updatedOrders.length,
        updatedOrders,
      };
    })()
      .then((data) => {
        lastBatchSyncResult = data;
        lastBatchSyncAt = Date.now();
        return data;
      })
      .finally(() => {
        activeBatchSyncPromise = null;
      });
  }

  const syncData = await activeBatchSyncPromise;

  res.status(200).json({
    status: "success",
    data: syncData,
  });
});

export const THOMAS_DAMBO_WOO_STORE_ID = process.env.THOMAS_DAMBO_WOO_STORE_ID;

export const fetchShipmentsByStore = catchAsync(async (req, res, next) => {
  const storeId =
    req.params.storeId || req.query.storeId || THOMAS_DAMBO_WOO_STORE_ID;

  if (!storeId) {
    return next(new AppError("Store ID is required.", 400));
  }

  const useSlimPayload = req.query.slim === "true";

  try {
    const result = await getShipmentsByStoreId(storeId, req.query);

    const shipmentIds = result.shipments
      .map((s) => s?.shipment_id || s?.shipmentId)
      .filter(Boolean);

    if (shipmentIds.length > 0) {
      const linkedOrders = await Order.find({
        "shipstationDetails.orderId": { $in: shipmentIds },
        status: { $nin: ["Delivered", "Billed", "Cancelled"] },
      }).select(
        "_id orderNumber status subtotal processingFees shippingDetails shipstationDetails items customer shipmentCreatedAt shippedAt deliveredAt cancelledAt",
      );

      if (linkedOrders.length > 0) {
        const shipmentById = new Map(
          result.shipments.map((s) => [
            String(s.shipment_id || s.shipmentId),
            s,
          ]),
        );

        await runWithConcurrency(linkedOrders, 4, async (linked) => {
          const sid = String(linked.shipstationDetails?.orderId || "");
          const matchingShipment = shipmentById.get(sid);
          if (!matchingShipment) return;
          await syncOrderFromShipStation(linked, matchingShipment, {
            allowRemoteLookup: false,
            verifyLabelApi: false,
          }).catch(() => null);
        });
      }
    }

    const shipmentsResponse = useSlimPayload
      ? result.shipments.map(toSlimStoreShipment)
      : result.shipments;

    res.status(200).json({
      status: "success",
      results: shipmentsResponse.length,
      data: {
        storeId: result.storeId,
        pagesFetched: result.pagesFetched,
        shipments: shipmentsResponse,
      },
    });
  } catch (error) {
    return next(new AppError(`ShipStation Error: ${error.message}`, 502));
  }
});