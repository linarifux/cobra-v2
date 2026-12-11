import dotenv from "dotenv";
dotenv.config();

import { executeNetSuiteOrderFulfillment } from "./netsuiteController.js";
import ProcessingCharge from "../models/ProcessingCharge.js";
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
  splitShipment,
} from "../services/shipStationService.js";

const originZip =
  process.env.SHIPSTATION_ORIGIN_ZIP?.replace(/['"]/g, "").trim() || "08036";

// Single-flight deduplication + cooldown for batch sync
let activeBatchSyncPromise = null;
let lastBatchSyncResult = null;
let lastBatchSyncAt = 0;
const BATCH_SYNC_COOLDOWN_MS = 20 * 1000;

const escapeRegex = (str) =>
  String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const getTodayDateStr = () => new Date().toISOString().split("T")[0];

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

// --- HELPER: Ensure ShipStation IDs have the required `se-` prefix ---
const formatShipStationId = (id) => {
  const cleaned = String(id || "").trim();
  if (!cleaned) return "";
  return /^se-/i.test(cleaned) ? cleaned : `se-${cleaned}`;
};

// --- HELPER: Map Frontend Packages to ShipStation Format (preserves exact decimal ounces) ---
const mapPackages = (
  packages,
  totalWeightInOunces = 16,
  { omitInvalidDims = false } = {},
) => {
  const cleanOz = (val) => {
    const num = Number(val);
    return Number.isFinite(num) && num > 0 ? Number(num.toFixed(2)) : 16;
  };

  if (packages && packages.length > 0) {
    return packages.map((pkg) => {
      const length = Number(pkg.length);
      const width = Number(pkg.width);
      const height = Number(pkg.height);
      const hasValidDims =
        Number.isFinite(length) &&
        length > 0 &&
        Number.isFinite(width) &&
        width > 0 &&
        Number.isFinite(height) &&
        height > 0;

      const mapped = {
        weight: {
          value: cleanOz(pkg.weightInOunces),
          unit: "ounce",
        },
      };

      const pkgCode = String(pkg.packageCode || "").trim();
      if (pkgCode && pkgCode !== "all") {
        mapped.package_code = pkgCode;
      }

      if (hasValidDims) {
        mapped.dimensions = {
          unit: "inch",
          length: Number(length.toFixed(2)),
          width: Number(width.toFixed(2)),
          height: Number(height.toFixed(2)),
        };
      } else if (!omitInvalidDims) {
        mapped.dimensions = { unit: "inch", length: 10, width: 10, height: 10 };
      }

      return mapped;
    });
  }

  return [
    {
      package_code: "package",
      weight: {
        value: cleanOz(totalWeightInOunces),
        unit: "ounce",
      },
      dimensions: { unit: "inch", length: 10, width: 10, height: 10 },
    },
  ];
};

// --- HELPER: Resolve Ship From Address from Selected Warehouse or MI-KRO Default ---
const resolveShipFromAddress = async (warehouseId) => {
  if (!warehouseId) return getMIKROShipFrom();
  try {
    const raw = await getWarehouses();
    const list = Array.isArray(raw) ? raw : raw?.warehouses || [];
    const matched = list.find(
      (w) => String(w?.warehouse_id || "") === String(warehouseId),
    );
    const origin = matched?.origin_address;
    if (origin && origin.postal_code && origin.city_locality) {
      return {
        name: origin.name || matched.name || "MI-KRO Industries",
        company_name: origin.company_name || matched.name || "MI-KRO Industries",
        address_line1: origin.address_line1 || "1509 RT 38",
        address_line2: origin.address_line2 || "",
        city_locality: origin.city_locality,
        state_province: origin.state_province || "",
        postal_code: origin.postal_code,
        country_code: normalizeCountry(origin.country_code || "US"),
        phone: origin.phone || "6096940521",
        address_residential_indicator:
          origin.address_residential_indicator || "no",
      };
    }
  } catch {
    // Fall back to default MI-KRO address
  }
  return getMIKROShipFrom();
};

// --- HELPER: Resolve Exact ShipStation Carrier ID (`se-...`) Case-Insensitively ---
const resolveCarrierForShipment = async ({
  shipStationId = "",
  carrierId = "",
  carrierType = "",
  divisionId = null,
  existingShipmentCarrierId = "",
  existingShipmentCarrierCode = "",
}) => {
  const explicitSsId = formatShipStationId(shipStationId);
  const rawExplicitNoPrefix = explicitSsId.replace(/^se-/i, "");
  let matchedDoc = null;

  // 1. Match by explicit Mongo carrierId if valid and consistent with explicit shipStationId
  if (/^[0-9a-fA-F]{24}$/.test(String(carrierId || ""))) {
    const byId = await Carrier.findById(carrierId).lean();
    if (byId) {
      const docSsId = formatShipStationId(byId.shipStationId);
      if (!explicitSsId || docSsId === explicitSsId) {
        matchedDoc = byId;
      }
    }
  }

  // 2. Match by explicit ShipStation carrier ID (`se-...`), preferring the order's division
  if (!matchedDoc && explicitSsId) {
    const ssVariants = [explicitSsId, rawExplicitNoPrefix].filter(Boolean);
    if (divisionId) {
      matchedDoc = await Carrier.findOne({
        division: divisionId,
        shipStationId: { $in: ssVariants },
      }).lean();
    }
    if (!matchedDoc) {
      matchedDoc = await Carrier.findOne({
        shipStationId: { $in: ssVariants },
      }).lean();
    }
  }

  // 2b. If no explicit shipStationId was stored on Mongo Order, preserve existing ShipStation shipment's carrier_id
  //     when its carrier_code matches the requested carrierType (prevents switching accounts on reload).
  const existingSsId = formatShipStationId(existingShipmentCarrierId);
  const normReqType = String(carrierType || "").trim().toLowerCase();
  const normExistingCode = String(existingShipmentCarrierCode || "")
    .trim()
    .toLowerCase();

  const existingCodeMatches =
    Boolean(existingSsId) &&
    Boolean(normReqType) &&
    (normExistingCode === normReqType ||
      (normReqType.includes("usps") && normExistingCode.includes("stamps")) ||
      (normReqType.includes("stamps") && normExistingCode.includes("usps")) ||
      (normReqType.includes("ups") && normExistingCode.includes("ups")) ||
      (normReqType.includes("fedex") && normExistingCode.includes("fedex")));

  if (!matchedDoc && !explicitSsId && existingCodeMatches) {
    const ssVariants = [existingSsId, existingSsId.replace(/^se-/i, "")];
    matchedDoc =
      (divisionId
        ? await Carrier.findOne({
            division: divisionId,
            shipStationId: { $in: ssVariants },
          }).lean()
        : null) ||
      (await Carrier.findOne({ shipStationId: { $in: ssVariants } }).lean());
  }

  // 3. Case-insensitive fallback by carrierType + aliases when no explicit ShipStation ID was supplied
  if (!matchedDoc && !explicitSsId && !existingCodeMatches && carrierType) {
    const normalizedType = normReqType;
    const aliasList = [normalizedType];
    if (normalizedType.includes("usps") || normalizedType.includes("stamps")) {
      aliasList.push("usps", "stamps_com");
    } else if (normalizedType.includes("ups")) {
      aliasList.push("ups", "ups_walleted");
    } else if (normalizedType.includes("fedex")) {
      aliasList.push("fedex", "fedex_walleted");
    }

    const typeRegexes = [...new Set(aliasList)].map(
      (alias) => new RegExp(`^${escapeRegex(alias)}$`, "i"),
    );

    if (divisionId) {
      matchedDoc = await Carrier.findOne({
        carrierType: { $in: typeRegexes },
        division: divisionId,
        isActive: true,
      }).lean();
    }
    if (!matchedDoc) {
      matchedDoc = await Carrier.findOne({
        carrierType: { $in: typeRegexes },
        isActive: true,
      }).lean();
    }
  }

  let resolvedSsId =
    explicitSsId ||
    (existingCodeMatches ? existingSsId : "") ||
    formatShipStationId(matchedDoc?.shipStationId);
  let resolvedCarrierType = matchedDoc?.carrierType || carrierType || "";

  // 4. Final fallback: resolve directly from ShipStation's connected carriers
  if (!resolvedSsId && resolvedCarrierType) {
    try {
      const ssCarriersRaw = await getCarriers();
      const list = Array.isArray(ssCarriersRaw?.carriers)
        ? ssCarriersRaw.carriers
        : [];
      const targetLower = String(resolvedCarrierType).trim().toLowerCase();
      const found = list.find((c) => {
        const code = String(c?.carrier_code || "").toLowerCase();
        const name = String(c?.friendly_name || "").toLowerCase();
        return (
          code === targetLower ||
          name === targetLower ||
          (targetLower === "usps" && code === "stamps_com") ||
          (targetLower === "stamps_com" && name.includes("usps"))
        );
      });
      if (found?.carrier_id) {
        resolvedSsId = formatShipStationId(found.carrier_id);
        if (!resolvedCarrierType) resolvedCarrierType = found.carrier_code || "";
      }
    } catch {
      // Handled by validation below
    }
  }

  if (!resolvedSsId) {
    throw new Error(
      `Could not resolve a valid ShipStation carrier ID for ${resolvedCarrierType || "selected carrier"}.`,
    );
  }

  return {
    shipStationId: resolvedSsId,
    carrierDoc: matchedDoc,
    carrierType: resolvedCarrierType,
  };
};

// --- HELPER: Safe ShipStation PUT (optional fallback only when explicitly allowed) ---
const updateShipmentSafely = async (
  shipmentId,
  payload,
  { allowPackageFallback = true } = {},
) => {
  try {
    return await updateShipment(shipmentId, payload);
  } catch (err) {
    const hasCustomPkg =
      allowPackageFallback &&
      Array.isArray(payload.packages) &&
      payload.packages.some((p) => p.package_code && p.package_code !== "package");

    if (hasCustomPkg) {
      console.warn(
        `[ShipStation] PUT /shipments/${shipmentId} rejected package_code (${err.message}); retrying with standard 'package'.`,
      );
      const fallbackPayload = {
        ...payload,
        packages: payload.packages.map((p) => ({
          ...p,
          package_code: "package",
        })),
      };
      return await updateShipment(shipmentId, fallbackPayload);
    }
    throw err;
  }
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
// Keeps rate-affecting fields 100% identical to fetchRatesWithShipmentId and preserves existing paid amounts on PUT.
const buildShipStationShipmentBody = ({
  order,
  displayId,
  shipStationCarrierId,
  finalServiceCode,
  isResidential,
  frontendPackages,
  shipFrom = null,
  confirmation = "none",
  shippingAddressOverride = null,
  existingLiveShipment = null,
}) => {
  const orderAddr = order.shippingAddress || {};
  const overrideAddr = shippingAddressOverride || {};

  const recipientName =
    overrideAddr.recipientName || overrideAddr.name || orderAddr.recipientName;
  const companyName = overrideAddr.companyName ?? orderAddr.companyName ?? "";
  const line1 = overrideAddr.line1 || overrideAddr.street || orderAddr.line1;
  const line2 = overrideAddr.line2 ?? orderAddr.line2 ?? "";
  const city = overrideAddr.city || orderAddr.city;
  const state = overrideAddr.state || orderAddr.state;
  const zip = overrideAddr.zip || overrideAddr.postalCode || orderAddr.zip;
  const country = overrideAddr.country || orderAddr.country || "US";
  const phone = overrideAddr.phone ?? orderAddr.phone ?? "";
  const email =
    overrideAddr.email || orderAddr.email || order.customer?.contactEmail || "";

  const shipToCountry = normalizeCountry(country);

  const totalWeight =
    order.items?.reduce(
      (acc, item) =>
        acc + Number(item.weight || 0) * Number(item.quantity || 1),
      0,
    ) || 16;

  const finalPackages =
    frontendPackages && frontendPackages.length > 0
      ? mapPackages(frontendPackages, totalWeight, { omitInvalidDims: true })
      : mapPackages([], totalWeight, { omitInvalidDims: true });

  // Preserve ShipStation's existing paid totals on PUT so updating carrier/service never alters order financials
  const subtotal =
    order.items?.reduce(
      (acc, item) =>
        acc + Number(item.unitPrice || 0) * Number(item.quantity || 1),
      0,
    ) || 0;
  const fallbackShippingPaid = Number(order.shippingDetails?.shippingCost || 0);

  const resolvedShippingPaid = existingLiveShipment?.shipping_paid
    ? existingLiveShipment.shipping_paid
    : {
        currency: "usd",
        amount: Number(fallbackShippingPaid.toFixed(2)),
      };

  const resolvedTaxPaid = existingLiveShipment?.tax_paid
    ? existingLiveShipment.tax_paid
    : {
        currency: "usd",
        amount: 0,
      };

  const resolvedAmountPaid = existingLiveShipment?.amount_paid
    ? existingLiveShipment.amount_paid
    : {
        currency: "usd",
        amount: Number(
          (
            subtotal +
            Number(resolvedShippingPaid.amount || 0) +
            Number(resolvedTaxPaid.amount || 0)
          ).toFixed(2),
        ),
      };

  return {
    validate_address: "no_validation",
    external_shipment_id: displayId,
    carrier_id: formatShipStationId(shipStationCarrierId),
    service_code: finalServiceCode,
    ship_date: getTodayDateStr(),
    confirmation: String(confirmation || "none").trim() || "none",
    insurance_provider: "none",
    create_sales_order: true,
    is_gift: Boolean(existingLiveShipment?.is_gift),
    amount_paid: resolvedAmountPaid,
    shipping_paid: resolvedShippingPaid,
    tax_paid: resolvedTaxPaid,
    ship_to: {
      name: recipientName,
      phone,
      email,
      company_name: companyName,
      address_line1: line1,
      address_line2: line2,
      city_locality: city,
      state_province: state,
      postal_code: zip,
      country_code: shipToCountry,
      address_residential_indicator: isResidential ? "yes" : "no",
    },
    ship_from: shipFrom || getMIKROShipFrom(),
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

  let shippingCost =
    Number(
      liveShipment?.shipment_cost?.amount ??
        liveShipment?.shipping_cost?.amount ??
        0,
    ) + Number(liveShipment?.insurance_cost?.amount ?? 0);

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
        shippingCost =
          Number(labelObj.shipment_cost?.amount ?? 0) +
          Number(labelObj.insurance_cost?.amount ?? 0);
      }
      if (!shipDate && labelObj.ship_date) {
        shipDate = labelObj.ship_date;
      }
    }
  }

  return {
    labelId,
    trackingNumbers: [...new Set(trackingNumbers.map((t) => String(t).trim()))],
    shippingCost: Math.round(shippingCost * 100) / 100,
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
  const effectiveAddr = extraDetails.shippingAddress || order.shippingAddress || {};
  const recipientName = effectiveAddr.recipientName || effectiveAddr.name;
  const line1 = effectiveAddr.line1 || effectiveAddr.street;
  const city = effectiveAddr.city;
  const state = effectiveAddr.state;
  const zip = effectiveAddr.zip || effectiveAddr.postalCode;

  if (!recipientName || !line1 || !city || !state || !zip)
    throw new Error("Incomplete destination address.");

  const finalCarrierType =
    carrierCodeOverride || order.shippingDetails?.carrierType;
  const finalServiceCode =
    serviceCodeOverride || order.shippingDetails?.serviceCode;

  if (!finalServiceCode || (!finalCarrierType && !extraDetails.shipStationId))
    throw new Error("Shipping carrier and service code must be selected.");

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

  const divisionId = order.division?._id || order.division;
  const resolvedCarrier = await resolveCarrierForShipment({
    shipStationId:
      extraDetails.shipStationId || order.shippingDetails?.shipStationId || "",
    carrierId: extraDetails.carrierId || order.shippingDetails?.carrierId || "",
    carrierType: finalCarrierType,
    divisionId,
    existingShipmentCarrierId: existingLiveShipment?.carrier_id || "",
    existingShipmentCarrierCode: existingLiveShipment?.carrier_code || "",
  });

  const shipFrom = await resolveShipFromAddress(extraDetails.shipFromId);

  const baseShipmentBody = buildShipStationShipmentBody({
    order,
    displayId,
    shipStationCarrierId: resolvedCarrier.shipStationId,
    finalServiceCode,
    isResidential,
    frontendPackages,
    shipFrom,
    confirmation: extraDetails.confirmation || "none",
    shippingAddressOverride: extraDetails.shippingAddress || null,
    existingLiveShipment,
  });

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

    const updated = await updateShipmentSafely(existingShipmentId, updatePayload, {
      allowPackageFallback: true,
    });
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
      const updated = await updateShipmentSafely(
        existingShipmentId,
        writableUpdateBody,
        { allowPackageFallback: true },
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

  if (resolvedCarrier.carrierDoc?._id) {
    order.shippingDetails.carrierId = resolvedCarrier.carrierDoc._id;
  } else {
    order.shippingDetails.carrierId = undefined;
  }
  order.shippingDetails.carrierType = resolvedCarrier.carrierType;
  order.shippingDetails.serviceCode = finalServiceCode;
  order.shippingDetails.shipStationId = resolvedCarrier.shipStationId;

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

// Rate Browser endpoint: queries ALL connected ShipStation carriers with exact parity to label purchase
export const fetchRatesWithShipmentId = catchAsync(async (req, res, next) => {
  const { shipmentId } = req.params;
  const rateOptions = req.body.rate_options || {};
  const overrides = req.body.shipment || {};

  if (!shipmentId) {
    return next(new AppError("Shipment or Order ID is required.", 400));
  }

  try {
    const isObjectId = /^[0-9a-fA-F]{24}$/.test(String(shipmentId));
    const orderQuery = isObjectId
      ? { $or: [{ _id: shipmentId }, { "shipstationDetails.orderId": shipmentId }] }
      : { "shipstationDetails.orderId": shipmentId };

    const order = await Order.findOne(orderQuery)
      .select(
        "division customer shippingAddress shippingDetails items shipstationDetails",
      )
      .lean();

    if (!order) {
      return next(
        new AppError("The active order for this shipment could not be located.", 404),
      );
    }

    const [ssCarriersRaw, divisionCarriers, allActiveCobraCarriers] =
      await Promise.all([
        getCarriers().catch(() => ({ carriers: [] })),
        Carrier.find({ division: order.division, isActive: true })
          .sort({ orderOfServices: 1, carrierType: 1 })
          .lean(),
        Carrier.find({ isActive: true })
          .sort({ orderOfServices: 1, carrierType: 1 })
          .lean(),
      ]);

    const customerCarrierBySsId = new Map();
    divisionCarriers.forEach((c) => {
      const ssId = formatShipStationId(c.shipStationId);
      if (ssId && !customerCarrierBySsId.has(ssId)) {
        customerCarrierBySsId.set(ssId, c);
      }
    });

    const anyCobraCarrierBySsId = new Map();
    allActiveCobraCarriers.forEach((c) => {
      const ssId = formatShipStationId(c.shipStationId);
      if (ssId && !anyCobraCarrierBySsId.has(ssId)) {
        anyCobraCarrierBySsId.set(ssId, c);
      }
    });

    const allCarriersBySsId = new Map();
    const packageMap = new Map();

    const ssCarriersList = Array.isArray(ssCarriersRaw?.carriers)
      ? ssCarriersRaw.carriers
      : [];

    ssCarriersList.forEach((sc) => {
      if (sc?.disabled_by_billing_plan === true) return;
      const ssId = formatShipStationId(sc.carrier_id);
      if (!ssId) return;

      const customerCobra = customerCarrierBySsId.get(ssId) || null;
      const fallbackCobra = anyCobraCarrierBySsId.get(ssId) || null;
      const matchedCobra = customerCobra || fallbackCobra;

      const displayName =
        customerCobra?.accountName ||
        sc.nickname ||
        sc.friendly_name ||
        matchedCobra?.accountName ||
        sc.carrier_code ||
        ssId;

      const carrierGroupName =
        sc.friendly_name ||
        String(sc.carrier_code || "Other").toUpperCase();

      allCarriersBySsId.set(ssId, {
        shipStationId: ssId,
        carrierCode: sc.carrier_code || matchedCobra?.carrierType || "",
        friendlyName: sc.friendly_name || displayName,
        accountName: displayName,
        accountNumber: sc.account_number || matchedCobra?.accountNumber || "",
        isCustomerCarrier: Boolean(customerCobra),
        cobraCarrier: matchedCobra,
        customerCobraCarrier: customerCobra,
      });

      if (Array.isArray(sc.packages)) {
        sc.packages.forEach((pkg) => {
          const pkgCode = String(
            pkg?.package_code || pkg?.packageCode || "",
          ).trim();
          if (!pkgCode || pkgCode === "package" || pkgCode === "all") return;

          const pkgName = String(pkg?.name || pkgCode)
            .replace(/_/g, " ")
            .trim();

          if (!packageMap.has(pkgCode)) {
            packageMap.set(pkgCode, {
              value: pkgCode,
              label: pkgName,
              group: carrierGroupName,
              isGeneric: false,
              carrierIds: new Set([ssId]),
              dimensions:
                pkg?.dimensions &&
                Number(pkg.dimensions.length) > 0 &&
                Number(pkg.dimensions.width) > 0 &&
                Number(pkg.dimensions.height) > 0
                  ? {
                      length: Number(pkg.dimensions.length),
                      width: Number(pkg.dimensions.width),
                      height: Number(pkg.dimensions.height),
                      unit: pkg.dimensions.unit || "inch",
                    }
                  : null,
            });
          } else {
            packageMap.get(pkgCode).carrierIds.add(ssId);
          }
        });
      }
    });

    allActiveCobraCarriers.forEach((c) => {
      const ssId = formatShipStationId(c.shipStationId);
      if (!ssId || allCarriersBySsId.has(ssId)) return;
      const isCust = customerCarrierBySsId.has(ssId);
      allCarriersBySsId.set(ssId, {
        shipStationId: ssId,
        carrierCode: c.carrierType || "",
        friendlyName: c.accountName || c.carrierType || ssId,
        accountName: c.accountName || c.carrierType || ssId,
        accountNumber: c.accountNumber || "",
        isCustomerCarrier: isCust,
        cobraCarrier: c,
        customerCobraCarrier: isCust ? c : null,
      });
    });

    const configuredCarrierSummaries = Array.from(allCarriersBySsId.values())
      .map((entry) => ({
        cobraCarrierId: entry.cobraCarrier ? String(entry.cobraCarrier._id) : "",
        shipStationId: entry.shipStationId,
        carrierType: entry.cobraCarrier?.carrierType || entry.carrierCode,
        accountName: entry.accountName,
        accountNumber: entry.accountNumber,
        isCustomerCarrier: entry.isCustomerCarrier,
        enabledServiceCodes: (entry.customerCobraCarrier?.enabledServices || [])
          .filter((s) => s.isActive)
          .map((s) => s.serviceCode),
      }))
      .sort((a, b) => {
        if (a.isCustomerCarrier !== b.isCustomerCarrier) {
          return a.isCustomerCarrier ? -1 : 1;
        }
        return String(a.accountName).localeCompare(String(b.accountName));
      });

    const packageOptions = [
      {
        value: "package",
        label: "Package",
        group: "Standard",
        isGeneric: true,
        carrierIds: [],
        dimensions: null,
      },
      {
        value: "all",
        label: "All Package Types",
        group: "Standard",
        isGeneric: true,
        carrierIds: [],
        dimensions: null,
      },
      ...Array.from(packageMap.values())
        .map((pkg) => ({
          ...pkg,
          carrierIds: Array.from(pkg.carrierIds),
        }))
        .sort((a, b) => {
          const gDiff = a.group.localeCompare(b.group);
          if (gDiff !== 0) return gDiff;
          return a.label.localeCompare(b.label);
        }),
    ];

    if (allCarriersBySsId.size === 0) {
      return res.status(200).json({
        status: "success",
        results: 0,
        data: {
          rates: [],
          meta: {
            totalConfiguredCarriers: 0,
            availableCarriersCount: 0,
            configuredCarriers: [],
            packageOptions,
            carrierErrors: [
              {
                carrierId: null,
                carrierName: "Configuration",
                message: "No connected ShipStation carriers were found.",
              },
            ],
          },
        },
      });
    }

    const requestedPackageCode = String(overrides.packageCode || "package").trim();
    const requestedFilterId = formatShipStationId(overrides.carrierFilterId);

    let targetCarrierIds =
      requestedFilterId && allCarriersBySsId.has(requestedFilterId)
        ? [requestedFilterId]
        : Array.from(allCarriersBySsId.keys());

    if (
      requestedPackageCode &&
      requestedPackageCode !== "package" &&
      requestedPackageCode !== "all"
    ) {
      const pkgEntry = packageMap.get(requestedPackageCode);
      if (pkgEntry && pkgEntry.carrierIds.size > 0) {
        const compatible = targetCarrierIds.filter((cid) =>
          pkgEntry.carrierIds.has(cid),
        );
        if (compatible.length > 0) {
          targetCarrierIds = compatible;
        }
      }
    }

    const shipFrom = await resolveShipFromAddress(overrides.warehouseId);
    const orderAddr = order.shippingAddress || {};
    const toOverride = overrides.shipTo || {};

    const shipTo = {
      name: toOverride.name || orderAddr.recipientName || "Customer",
      company_name: toOverride.companyName ?? orderAddr.companyName ?? "",
      phone: toOverride.phone || orderAddr.phone || "",
      email: toOverride.email || orderAddr.email || "",
      address_line1: toOverride.line1 || orderAddr.line1 || "123 Main St",
      address_line2: toOverride.line2 ?? orderAddr.line2 ?? "",
      city_locality: toOverride.city || orderAddr.city || "",
      state_province: toOverride.state || orderAddr.state || "",
      postal_code: toOverride.postalCode || orderAddr.zip || "",
      country_code: normalizeCountry(
        toOverride.country || orderAddr.country || "US",
      ),
      address_residential_indicator:
        overrides.isResidential === true
          ? "yes"
          : overrides.isResidential === false
            ? "no"
            : "unknown",
    };

    const totalItemWeightOz =
      order.items?.reduce(
        (acc, item) =>
          acc + Number(item.weight || 0) * Number(item.quantity || 1),
        0,
      ) || 16;

    let ratePackages;
    if (Array.isArray(overrides.packages) && overrides.packages.length > 0) {
      ratePackages = mapPackages(overrides.packages, totalItemWeightOz, {
        omitInvalidDims: true,
      });
    } else if (overrides.weightInOunces !== undefined || overrides.dimensions) {
      const dims = overrides.dimensions || {};
      const singlePkg = {
        packageCode: requestedPackageCode === "all" ? "" : requestedPackageCode,
        weightInOunces:
          Number(overrides.weightInOunces) > 0
            ? Number(overrides.weightInOunces)
            : Number(order.shippingDetails?.totalWeightOunces) ||
              totalItemWeightOz,
        length: Number(dims.length) || 0,
        width: Number(dims.width) || 0,
        height: Number(dims.height) || 0,
      };
      ratePackages = mapPackages([singlePkg], totalItemWeightOz, {
        omitInvalidDims: true,
      });
    } else if (
      Array.isArray(order.shippingDetails?.packages) &&
      order.shippingDetails.packages.length > 0
    ) {
      ratePackages = mapPackages(
        order.shippingDetails.packages.map((p) => ({
          ...p,
          packageCode:
            requestedPackageCode === "all"
              ? ""
              : requestedPackageCode || p.packageCode || "package",
        })),
        totalItemWeightOz,
        { omitInvalidDims: true },
      );
    } else {
      ratePackages = mapPackages([], totalItemWeightOz, {
        omitInvalidDims: true,
      });
    }

    const confirmation = String(overrides.confirmation || "none").trim() || "none";

    // Identical rate-affecting properties as buildShipStationShipmentBody
    const buildPayloadForCarriers = (carrierIds, stripPackageCode = false) => ({
      shipment: {
        validate_address: "no_validation",
        ship_date: getTodayDateStr(),
        ship_from: shipFrom,
        ship_to: shipTo,
        confirmation,
        insurance_provider: "none",
        packages: stripPackageCode
          ? ratePackages.map(({ package_code, ...rest }) => rest)
          : ratePackages,
      },
      rate_options: {
        ...rateOptions,
        carrier_ids: carrierIds,
        calculate_tax_amount: false,
      },
    });

    const rawRates = [];
    const carrierErrors = [];

    try {
      const batchResp = await getRates(
        buildPayloadForCarriers(targetCarrierIds, false),
      );
      const rateResp = batchResp?.rate_response || {};
      if (Array.isArray(rateResp.rates)) rawRates.push(...rateResp.rates);
      if (Array.isArray(rateResp.errors)) {
        rateResp.errors.forEach((err) => {
          const cid = formatShipStationId(err.carrier_id);
          const matched = allCarriersBySsId.get(cid);
          carrierErrors.push({
            carrierId: cid || null,
            carrierName:
              matched?.accountName ||
              matched?.friendlyName ||
              err.carrier_friendly_name ||
              err.carrier_code ||
              "Carrier",
            message: err.message || "Unable to calculate rates for this carrier.",
          });
        });
      }
    } catch {
      await runWithConcurrency(targetCarrierIds, 5, async (cid) => {
        const matched = allCarriersBySsId.get(cid);
        try {
          const singleResp = await getRates(
            buildPayloadForCarriers([cid], false),
          );
          const rList = singleResp?.rate_response?.rates || [];
          rawRates.push(...rList);
          const errs = singleResp?.rate_response?.errors || [];
          errs.forEach((err) => {
            carrierErrors.push({
              carrierId: cid,
              carrierName:
                matched?.accountName ||
                matched?.friendlyName ||
                err.carrier_code ||
                "Carrier",
              message: err.message || "Unable to calculate rates.",
            });
          });
        } catch (singleErr) {
          try {
            const retryResp = await getRates(
              buildPayloadForCarriers([cid], true),
            );
            const rList = retryResp?.rate_response?.rates || [];
            rawRates.push(...rList);
          } catch (retryErr) {
            carrierErrors.push({
              carrierId: cid,
              carrierName: matched?.accountName || matched?.friendlyName || cid,
              message:
                retryErr.message ||
                singleErr.message ||
                "Carrier rate request failed.",
            });
          }
        }
      });
    }

    const dedupeMap = new Map();
    const availableCarrierIdSet = new Set();

    rawRates.forEach((r) => {
      const ssCarrierId = formatShipStationId(r.carrier_id);
      if (!ssCarrierId) return;

      const carrierMeta = allCarriersBySsId.get(ssCarrierId);
      const customerCobra = carrierMeta?.customerCobraCarrier || null;
      const anyCobra = carrierMeta?.cobraCarrier || null;

      const enabledSet = new Set(
        (customerCobra?.enabledServices || [])
          .filter((s) => s.isActive)
          .map((s) => s.serviceCode),
      );

      const shippingAmount = Number(r.shipping_amount?.amount || 0);
      const insuranceAmount = Number(r.insurance_amount?.amount || 0);
      const confirmationAmount = Number(r.confirmation_amount?.amount || 0);
      const otherAmount = Number(r.other_amount?.amount || 0);
      const totalCost =
        Math.round(
          (shippingAmount + insuranceAmount + confirmationAmount + otherAmount) *
            100,
        ) / 100;

      const packageType = r.package_type || "package";
      const normalized = {
        rateId: r.rate_id,
        carrierId: ssCarrierId,
        cobraCarrierId: anyCobra ? String(anyCobra._id) : "",
        cobraCarrierType: anyCobra?.carrierType || r.carrier_code || "",
        accountName:
          carrierMeta?.accountName ||
          r.carrier_friendly_name ||
          r.carrier_code ||
          "",
        accountNumber: carrierMeta?.accountNumber || "",
        carrierCode: r.carrier_code || carrierMeta?.carrierCode || "",
        carrierFriendlyName:
          r.carrier_friendly_name ||
          carrierMeta?.friendlyName ||
          r.carrier_code ||
          "Carrier",
        serviceCode: r.service_code,
        serviceName: r.service_type || r.service_code,
        packageType,
        shippingAmount,
        insuranceAmount,
        confirmationAmount,
        otherAmount,
        shipmentCost: totalCost,
        transitDays:
          r.delivery_days !== undefined && r.delivery_days !== null
            ? Number(r.delivery_days)
            : null,
        carrierDeliveryDays: r.carrier_delivery_days || null,
        estimatedDeliveryDate: r.estimated_delivery_date || null,
        guaranteedService: Boolean(r.guaranteed_service),
        trackable: Boolean(r.trackable),
        rateAttributes: Array.isArray(r.rate_attributes) ? r.rate_attributes : [],
        warningMessages: Array.isArray(r.warning_messages)
          ? r.warning_messages
          : [],
        isCustomerCarrier: Boolean(carrierMeta?.isCustomerCarrier),
        isEnabledInCobra: enabledSet.has(r.service_code),
      };

      availableCarrierIdSet.add(ssCarrierId);

      const dedupeKey = `${ssCarrierId}|${normalized.serviceCode}|${packageType}|${totalCost}`;
      const existing = dedupeMap.get(dedupeKey);
      if (!existing) {
        dedupeMap.set(dedupeKey, normalized);
      } else if (
        normalized.rateAttributes.length > existing.rateAttributes.length ||
        (normalized.estimatedDeliveryDate && !existing.estimatedDeliveryDate)
      ) {
        dedupeMap.set(dedupeKey, normalized);
      }
    });

    const normalizedRates = Array.from(dedupeMap.values()).sort((a, b) => {
      if (a.shipmentCost !== b.shipmentCost) return a.shipmentCost - b.shipmentCost;
      const daysA = a.transitDays ?? 999;
      const daysB = b.transitDays ?? 999;
      return daysA - daysB;
    });

    res.status(200).json({
      status: "success",
      results: normalizedRates.length,
      data: {
        rates: normalizedRates,
        meta: {
          totalConfiguredCarriers: allCarriersBySsId.size,
          availableCarriersCount: availableCarrierIdSet.size,
          configuredCarriers: configuredCarrierSummaries,
          packageOptions,
          carrierErrors,
        },
      },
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
    carrierType: { $regex: new RegExp(`^${escapeRegex(carrierCode)}$`, "i") },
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
      ship_date: getTodayDateStr(),
      insurance_provider: "none",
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
            ship_date: getTodayDateStr(),
            insurance_provider: "none",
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
    carrierId,
    shipStationId,
    carrierCode,
    serviceCode,
    shipFromId,
    confirmation,
    shippingAddress,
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
      {
        carrierId,
        shipStationId,
        shipFromId,
        confirmation,
        shippingAddress,
        cartoons,
        pallets,
        totalBoxes,
        totalWeightOunces,
        processingFees,
      },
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
    carrierId,
    shipStationId,
    carrierCode,
    serviceCode,
    shipFromId,
    confirmation,
    shippingAddress,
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
      {
        carrierId,
        shipStationId,
        shipFromId,
        confirmation,
        shippingAddress,
        cartoons,
        pallets,
        totalBoxes,
        totalWeightOunces,
        processingFees,
      },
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
    isResidential = false,
    shipFromId = "",
    confirmation = "none",
    shippingAddress = null,
    quotedShippingCost = null,
    carrierId = "",
    shipStationId = "",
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

  const finalCarrierType = carrierCode || order.shippingDetails?.carrierType;
  const finalServiceCode = serviceCode || order.shippingDetails?.serviceCode;

  if (!finalServiceCode || (!finalCarrierType && !shipStationId)) {
    return next(
      new AppError("Shipping carrier and service code must be selected.", 400),
    );
  }

  const shipmentId = order.shipstationDetails?.orderId;
  if (!shipmentId) {
    return next(
      new AppError("No active ShipStation shipment found for this order.", 400),
    );
  }

  let totalWeight = weightInOunces;
  if (packages && packages.length > 0) {
    totalWeight = packages.reduce(
      (acc, p) => acc + Number(p.weightInOunces || 0),
      0,
    );
  }

  try {
    // 1. Pre-fetch existing ShipStation shipment so we preserve its carrier fallback & paid amounts
    let existingLiveShipment = null;
    try {
      existingLiveShipment = await getShipmentById(shipmentId);
    } catch (fetchErr) {
      console.warn(
        `[ShipStation] Could not pre-fetch shipment ${shipmentId} before label update:`,
        fetchErr.message,
      );
    }

    const divisionId = order.division?._id || order.division;
    const resolvedCarrier = await resolveCarrierForShipment({
      shipStationId: shipStationId || order.shippingDetails?.shipStationId || "",
      carrierId: carrierId || order.shippingDetails?.carrierId || "",
      carrierType: finalCarrierType,
      divisionId,
      existingShipmentCarrierId: existingLiveShipment?.carrier_id || "",
      existingShipmentCarrierCode: existingLiveShipment?.carrier_code || "",
    });

    const shipFrom = await resolveShipFromAddress(shipFromId);
    const displayId = order.orderNumber || order._id.toString();

    // 2. PUT exact selected carrier, service, packages, ship_from, ship_to, confirmation, ship_date
    //    (Matches fetchRatesWithShipmentId 1-to-1 and never silently downgrades package_code)
    const fullShipmentBody = buildShipStationShipmentBody({
      order,
      displayId,
      shipStationCarrierId: resolvedCarrier.shipStationId,
      finalServiceCode,
      isResidential: Boolean(isResidential),
      frontendPackages: packages,
      shipFrom,
      confirmation,
      shippingAddressOverride: shippingAddress,
      existingLiveShipment,
    });

    const { create_sales_order, ...writableUpdateBody } = fullShipmentBody;
    const shipmentUpdatePayload = {
      ...writableUpdateBody,
      external_shipment_id:
        existingLiveShipment?.external_shipment_id ||
        order.shipstationDetails?.externalShipmentId ||
        displayId,
      ...(existingLiveShipment?.shipment_number
        ? { shipment_number: existingLiveShipment.shipment_number }
        : {}),
    };

    // Strict mode: do NOT silently swap package_code on label purchase (prevents unexpected price jumps)
    await updateShipmentSafely(shipmentId, shipmentUpdatePayload, {
      allowPackageFallback: false,
    });

    // Ensure division tag is attached on ShipStation before purchasing the label
    await syncShipmentDivisionTag(
      shipmentId,
      order,
      existingLiveShipment?.tags || [],
    );

    // 3. Purchase label on the updated shipment (strictly valid v2 label-format properties)
    const labelPayload = {
      validate_address: "no_validation",
      label_layout: "4x6",
      label_format: "pdf",
      label_download_type: "url",
      display_scheme: "label",
    };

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

    const hasLabelCost = labelResponse.shipment_cost?.amount !== undefined;
    const labelShipmentCost = Number(labelResponse.shipment_cost?.amount ?? 0);
    const labelInsuranceCost = Number(labelResponse.insurance_cost?.amount ?? 0);

    const resolvedShippingCost = hasLabelCost
      ? Math.round((labelShipmentCost + labelInsuranceCost) * 100) / 100
      : Number(quotedShippingCost ?? order.shippingDetails?.shippingCost ?? 0);

    // 4. Persist the exact purchased carrier/service/shipStationId/cost onto the COBRA order
    const purchasedCarrierId = formatShipStationId(
      labelResponse.carrier_id || resolvedCarrier.shipStationId,
    );
    const purchasedServiceCode =
      labelResponse.service_code || finalServiceCode;
    const purchasedCarrierType =
      resolvedCarrier.carrierDoc?.carrierType ||
      labelResponse.carrier_code ||
      resolvedCarrier.carrierType;

    order.status = "Shipped";
    if (resolvedCarrier.carrierDoc?._id) {
      order.shippingDetails.carrierId = resolvedCarrier.carrierDoc._id;
    } else {
      order.shippingDetails.carrierId = undefined;
    }
    order.shippingDetails.carrierType = purchasedCarrierType;
    order.shippingDetails.serviceCode = purchasedServiceCode;
    order.shippingDetails.shipStationId = purchasedCarrierId;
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
        division: divisionId,
        shipStationLabelId:
          labelResponse.label_id || labelResponse.labelId || "",
        currentStatus: "Label Purchased",
        isLabelPurchased: true,
        isShipmentCreated: true,
        statusHistory: [
          {
            status: "Label Purchased",
            notes: `Label generated via ${purchasedCarrierType} (${purchasedServiceCode}) — $${resolvedShippingCost.toFixed(2)}.`,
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
        notes: `Label generated via ${purchasedCarrierType} (${purchasedServiceCode}) — $${resolvedShippingCost.toFixed(2)}.`,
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
            carrierType: purchasedCarrierType,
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

    const quotedNum = Number(quotedShippingCost);
    const costDelta =
      Number.isFinite(quotedNum) && quotedNum > 0
        ? Math.round((resolvedShippingCost - quotedNum) * 100) / 100
        : 0;

    res.status(200).json({
      status: "success",
      data: {
        order,
        labelData,
        labelUrl,
        shippingCost: resolvedShippingCost,
        quotedShippingCost: Number.isFinite(quotedNum) ? quotedNum : null,
        costDelta,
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



// =====================================================================
// SPLIT SHIPMENT (SHIPSTATION V2 + COBRA ORDER SPLIT)
// POST /api/v1/shipstation/shipments/:orderId/split
// =====================================================================

const SPLIT_ALLOWED_SS_STATUSES = new Set([
  "pending",
  "awaiting_payment",
  "on_hold",
]);

const SPLIT_BACKORDER_SKUS = new Set(["TD-1200"]);

const hasSplitBackorderSku = (items = []) =>
  Array.isArray(items) &&
  items.some((item) =>
    SPLIT_BACKORDER_SKUS.has(String(item?.sku || "").trim().toUpperCase()),
  );

const orderSchemaSupportsBackorder = () => {
  const enumValues = Order.schema?.path("status")?.enumValues;
  return (
    !Array.isArray(enumValues) ||
    enumValues.length === 0 ||
    enumValues.includes("Backorder")
  );
};

// Generates unique sequential split order numbers: COB-2026-135125-S1, -S2, ...
const generateSplitOrderNumber = async (parentOrderNumber) => {
  const baseNumber = String(parentOrderNumber || "COB")
    .trim()
    .replace(/-S\d+$/i, "");

  let seq = 1;
  let candidate = `${baseNumber}-S${seq}`;
  while (await Order.exists({ orderNumber: candidate })) {
    seq += 1;
    candidate = `${baseNumber}-S${seq}`;
  }
  return candidate;
};

// Recalculates processing fees for split parent & child orders
const recalculateSplitProcessingFees = async ({
  customerId,
  totalWeightOunces,
  items,
  totalBoxes = 1,
  cartoons = 0,
  pallets = 0,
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

  const round2 = (n) => Math.round(n * 100) / 100;
  const weightLbs = (Number(totalWeightOunces) || 0) / 16;
  const lineItemsCount = Array.isArray(items) ? items.length : 0;
  const totalPieces = Array.isArray(items)
    ? items.reduce((sum, i) => sum + (Number(i.quantity) || 0), 0)
    : 0;

  const baseFee = round2(
    weightLbs <= 10
      ? Number(config.baseFeeUpTo10lbs) || 0
      : Number(config.baseFee11To20lbs) || 0,
  );
  const weightSurcharge = round2(
    weightLbs > 20 ? (weightLbs - 20) * (Number(config.weightSurcharge) || 0) : 0,
  );
  const lineItemSurcharge = round2(
    lineItemsCount > 3
      ? (lineItemsCount - 3) * (Number(config.lineItemSurcharge) || 0)
      : 0,
  );
  const packageSurcharge = round2(
    totalBoxes > 1 ? (totalBoxes - 1) * (Number(config.packageSurcharge) || 0) : 0,
  );
  const pieceSurcharge = round2(totalPieces * (Number(config.pieceSurcharge) || 0));
  const cartonSurcharge = round2(
    (Number(cartoons) || 0) * (Number(config.cartonSurcharge) || 0),
  );
  const palletFee = round2(
    (Number(pallets) || 0) * (Number(config.palletProcessingFee) || 0),
  );
  const rushFee = round2(isRushOrder ? Number(config.rushSurcharge) || 0 : 0);
  const internationalFee = round2(
    isInternational ? Number(config.internationalSurcharge) || 0 : 0,
  );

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

// Derives box weight & dimensions from inventory specs for each resulting split order
const buildSplitPackagesForItems = (
  items,
  inventoryBySku,
  packageCode = "package",
) => {
  let maxLength = 0;
  let maxWidth = 0;
  let stackedHeight = 0;
  let totalWeightOz = 0;

  items.forEach((item) => {
    const qty = Math.max(1, Number(item.quantity) || 1);
    const inv = inventoryBySku.get(String(item.sku || "").trim().toLowerCase());
    const unitWeight = Number(item.weight ?? inv?.weight ?? 0);
    totalWeightOz += unitWeight * qty;

    const l = Number(inv?.length || inv?.dimensions?.length || 0);
    const w = Number(inv?.width || inv?.dimensions?.width || 0);
    const h = Number(inv?.height || inv?.dimensions?.height || 0);

    if (l > maxLength) maxLength = l;
    if (w > maxWidth) maxWidth = w;
    if (h > 0) stackedHeight += h * qty;
  });

  const resolvedWeightOz = Number((totalWeightOz > 0 ? totalWeightOz : 16).toFixed(2));

  return {
    totalWeightOunces: resolvedWeightOz,
    packages: [
      {
        packageCode: packageCode || "package",
        weightInOunces: resolvedWeightOz,
        length: maxLength > 0 ? Number(maxLength.toFixed(2)) : 10,
        width: maxWidth > 0 ? Number(maxWidth.toFixed(2)) : 10,
        height: stackedHeight > 0 ? Number(stackedHeight.toFixed(2)) : 10,
      },
    ],
  };
};

export const splitOrderShipment = catchAsync(async (req, res, next) => {
  const { orderId } = req.params;
  if (!orderId) {
    return next(new AppError("Order ID or Shipment ID is required.", 400));
  }

  // Accept either `{ shipments: [{ items: [...] }, ...] }` or single-split `{ items: [...] }`
  const rawShipmentsInput = Array.isArray(req.body?.shipments)
    ? req.body.shipments
    : Array.isArray(req.body?.items)
      ? [{ items: req.body.items }]
      : [];

  if (rawShipmentsInput.length === 0) {
    return next(
      new AppError(
        "Provide a non-empty `shipments` array with items and quantities to split.",
        400,
      ),
    );
  }

  if (rawShipmentsInput.length > 100) {
    return next(
      new AppError("Cannot create more than 100 split shipments in a single request.", 400),
    );
  }

  // Lookup order by Mongo ObjectId or ShipStation shipment_id
  const isObjectId = /^[0-9a-fA-F]{24}$/.test(String(orderId));
  const orderQuery = isObjectId
    ? { $or: [{ _id: orderId }, { "shipstationDetails.orderId": orderId }] }
    : { "shipstationDetails.orderId": orderId };

  const parentOrder = await Order.findOne(orderQuery).populate(
    "division customer",
  );
  if (!parentOrder) {
    return next(new AppError("Order not found in database.", 404));
  }

  if (
    ["Shipped", "Delivered", "Billed", "Cancelled"].includes(parentOrder.status)
  ) {
    return next(
      new AppError(
        `Cannot split an order with status "${parentOrder.status}".`,
        400,
      ),
    );
  }

  if (parentOrder.shipstationDetails?.labelId) {
    return next(
      new AppError(
        "Cannot split a shipment after a shipping label has been purchased. Void the label first.",
        400,
      ),
    );
  }

  const parentItems = Array.isArray(parentOrder.items) ? parentOrder.items : [];
  const totalParentUnits = parentItems.reduce(
    (sum, i) => sum + Math.max(0, Number(i.quantity) || 0),
    0,
  );

  if (totalParentUnits < 2) {
    return next(
      new AppError(
        "Order must have at least 2 total item units to split (at least 1 unit must stay on the original shipment).",
        400,
      ),
    );
  }

  // Track COBRA item pool by normalized SKU to validate and build exact remaining/moved line items
  const cobraItemPool = new Map();
  parentItems.forEach((item) => {
    const key = String(item.sku || "").trim().toLowerCase();
    const qty = Math.max(0, Number(item.quantity) || 0);
    if (!key || qty <= 0) return;

    if (!cobraItemPool.has(key)) {
      cobraItemPool.set(key, {
        sku: item.sku,
        name: item.name,
        unitPrice: Number(item.unitPrice) || 0,
        weight: Number(item.weight) || 0,
        availableQty: qty,
        movedQty: 0,
      });
    } else {
      cobraItemPool.get(key).availableQty += qty;
    }
  });

  const existingShipmentId = parentOrder.shipstationDetails?.orderId || null;
  let liveShipment = null;
  let ssSplitPayload = null;
  let ssSplitResponse = null;

  // =====================================================================
  // 1. VALIDATE & BUILD SHIPSTATION SPLIT PAYLOAD (IF LINKED TO SHIPSTATION)
  // =====================================================================
  const splitTargetCobraItems = []; // Array<Array<OrderItem>> parallel to rawShipmentsInput

  if (existingShipmentId) {
    try {
      liveShipment = await getShipmentById(existingShipmentId);
    } catch (err) {
      return next(
        new AppError(
          `Could not fetch ShipStation shipment ${existingShipmentId}: ${err.message}`,
          502,
        ),
      );
    }

    const liveStatus = String(
      liveShipment?.shipment_status || liveShipment?.shipmentStatus || "",
    ).toLowerCase();

    if (!SPLIT_ALLOWED_SS_STATUSES.has(liveStatus)) {
      return next(
        new AppError(
          `ShipStation shipment status must be pending, awaiting_payment, or on_hold to split (current: "${liveStatus || "unknown"}").`,
          400,
        ),
      );
    }

    const salesOrderIds = Array.isArray(liveShipment?.sales_order_ids)
      ? liveShipment.sales_order_ids.filter(Boolean)
      : [];

    if (salesOrderIds.length === 0) {
      return next(
        new AppError(
          "This ShipStation shipment is not linked to a sales order (`sales_order_ids` is empty) and cannot be split via ShipStation.",
          400,
        ),
      );
    }

    const ssItems = Array.isArray(liveShipment?.items) ? liveShipment.items : [];
    const totalSsUnits = ssItems.reduce(
      (sum, i) => sum + Math.max(0, Number(i.quantity) || 0),
      0,
    );

    if (totalSsUnits < 2) {
      return next(
        new AppError(
          "ShipStation shipment must contain at least 2 total units to split.",
          400,
        ),
      );
    }

    // Mutable remaining availability per ShipStation item_id
    const ssItemById = new Map();
    const ssItemsBySku = new Map();

    ssItems.forEach((ssItem) => {
      const itemId = String(ssItem.item_id || ssItem.itemId || "").trim();
      const qty = Math.max(0, Number(ssItem.quantity) || 0);
      if (!itemId || qty <= 0) return;

      const entry = {
        itemId,
        sku: String(ssItem.sku || "").trim(),
        skuLower: String(ssItem.sku || "").trim().toLowerCase(),
        name: ssItem.name || "Item",
        salesOrderId: ssItem.sales_order_id || salesOrderIds[0] || null,
        remainingQty: qty,
      };
      ssItemById.set(itemId, entry);

      if (entry.skuLower) {
        if (!ssItemsBySku.has(entry.skuLower)) ssItemsBySku.set(entry.skuLower, []);
        ssItemsBySku.get(entry.skuLower).push(entry);
      }
    });

    const movedSalesOrderIds = new Set();
    let totalMovedSsUnits = 0;
    const formattedSsShipments = [];

    for (let sIdx = 0; sIdx < rawShipmentsInput.length; sIdx += 1) {
      const targetShipment = rawShipmentsInput[sIdx];
      const reqItems = Array.isArray(targetShipment?.items)
        ? targetShipment.items
        : [];

      if (reqItems.length === 0) {
        return next(
          new AppError(
            `Split shipment #${sIdx + 1} must include at least one item.`,
            400,
          ),
        );
      }
      if (reqItems.length > 200) {
        return next(
          new AppError(
            `Split shipment #${sIdx + 1} exceeds ShipStation's limit of 200 items.`,
            400,
          ),
        );
      }

      // Deduplicate/aggregate by item_id within a single new shipment (ShipStation requirement)
      const targetSsQtyByItemId = new Map();
      const targetCobraQtyBySku = new Map();

      for (const reqItem of reqItems) {
        const qty = parseInt(reqItem?.quantity, 10);
        if (!Number.isFinite(qty) || qty < 1) {
          return next(
            new AppError("Every split item must have a quantity of at least 1.", 400),
          );
        }

        const requestedItemId = String(
          reqItem?.item_id || reqItem?.itemId || "",
        ).trim();
        const requestedSkuLower = String(reqItem?.sku || "").trim().toLowerCase();

        if (requestedItemId) {
          const ssEntry = ssItemById.get(requestedItemId);
          if (!ssEntry) {
            return next(
              new AppError(
                `ShipStation item_id "${requestedItemId}" was not found on shipment ${existingShipmentId}.`,
                400,
              ),
            );
          }
          if (qty > ssEntry.remainingQty) {
            return next(
              new AppError(
                `Requested quantity (${qty}) for ${ssEntry.sku || requestedItemId} exceeds available quantity (${ssEntry.remainingQty}).`,
                400,
              ),
            );
          }

          ssEntry.remainingQty -= qty;
          totalMovedSsUnits += qty;
          if (ssEntry.salesOrderId) movedSalesOrderIds.add(String(ssEntry.salesOrderId));

          targetSsQtyByItemId.set(
            ssEntry.itemId,
            (targetSsQtyByItemId.get(ssEntry.itemId) || 0) + qty,
          );

          const skuKey = ssEntry.skuLower || requestedSkuLower;
          if (skuKey) {
            targetCobraQtyBySku.set(
              skuKey,
              (targetCobraQtyBySku.get(skuKey) || 0) + qty,
            );
          }
        } else if (requestedSkuLower) {
          const candidates = ssItemsBySku.get(requestedSkuLower) || [];
          const availableSum = candidates.reduce((s, c) => s + c.remainingQty, 0);
          if (candidates.length === 0 || qty > availableSum) {
            return next(
              new AppError(
                `SKU "${reqItem.sku}" does not have ${qty} available unit(s) on ShipStation shipment ${existingShipmentId} (available: ${availableSum}).`,
                400,
              ),
            );
          }

          let toAllocate = qty;
          for (const candidate of candidates) {
            if (toAllocate <= 0) break;
            if (candidate.remainingQty <= 0) continue;
            const take = Math.min(candidate.remainingQty, toAllocate);
            candidate.remainingQty -= take;
            toAllocate -= take;
            totalMovedSsUnits += take;
            if (candidate.salesOrderId) {
              movedSalesOrderIds.add(String(candidate.salesOrderId));
            }
            targetSsQtyByItemId.set(
              candidate.itemId,
              (targetSsQtyByItemId.get(candidate.itemId) || 0) + take,
            );
          }

          targetCobraQtyBySku.set(
            requestedSkuLower,
            (targetCobraQtyBySku.get(requestedSkuLower) || 0) + qty,
          );
        } else {
          return next(
            new AppError("Each split item must include either `item_id` or `sku`.", 400),
          );
        }
      }

      if (movedSalesOrderIds.size > 1) {
        return next(
          new AppError(
            "ShipStation requires all items moved in a single split request to belong to the same sales order.",
            400,
          ),
        );
      }

      formattedSsShipments.push({
        items: Array.from(targetSsQtyByItemId.entries()).map(
          ([item_id, quantity]) => ({ item_id, quantity }),
        ),
      });

      // Build corresponding COBRA line items for this child order
      const childOrderItems = [];
      for (const [skuKey, movedQty] of targetCobraQtyBySku.entries()) {
        const poolEntry = cobraItemPool.get(skuKey);
        if (poolEntry) {
          const deduct = Math.min(poolEntry.availableQty, movedQty);
          poolEntry.availableQty -= deduct;
          poolEntry.movedQty += deduct;
          childOrderItems.push({
            sku: poolEntry.sku,
            name: poolEntry.name,
            quantity: movedQty,
            unitPrice: poolEntry.unitPrice,
            totalPrice: Math.round(poolEntry.unitPrice * movedQty * 100) / 100,
            weight: poolEntry.weight,
          });
        } else {
          const fallbackSs = (ssItemsBySku.get(skuKey) || [])[0];
          childOrderItems.push({
            sku: fallbackSs?.sku || skuKey.toUpperCase(),
            name: fallbackSs?.name || "Item",
            quantity: movedQty,
            unitPrice: 0,
            totalPrice: 0,
            weight: 0,
          });
        }
      }
      splitTargetCobraItems.push(childOrderItems);
    }

    if (totalSsUnits - totalMovedSsUnits < 1) {
      return next(
        new AppError(
          "At least one item unit must remain on the original shipment.",
          400,
        ),
      );
    }

    ssSplitPayload = { shipments: formattedSsShipments };

    try {
      ssSplitResponse = await splitShipment(existingShipmentId, ssSplitPayload);
    } catch (ssErr) {
      return next(
        new AppError(`ShipStation Split Failed: ${ssErr.message}`, 400),
      );
    }
  } else {
    // =====================================================================
    // 1B. COBRA-ONLY SPLIT (ORDER NOT YET PUSHED TO SHIPSTATION)
    // =====================================================================
    let totalMovedUnits = 0;

    for (let sIdx = 0; sIdx < rawShipmentsInput.length; sIdx += 1) {
      const reqItems = Array.isArray(rawShipmentsInput[sIdx]?.items)
        ? rawShipmentsInput[sIdx].items
        : [];
      if (reqItems.length === 0) {
        return next(
          new AppError(
            `Split shipment #${sIdx + 1} must include at least one item.`,
            400,
          ),
        );
      }

      const targetCobraQtyBySku = new Map();

      for (const reqItem of reqItems) {
        const qty = parseInt(reqItem?.quantity, 10);
        const skuKey = String(reqItem?.sku || "").trim().toLowerCase();
        if (!skuKey || !Number.isFinite(qty) || qty < 1) {
          return next(
            new AppError("Each split item requires a valid `sku` and `quantity >= 1`.", 400),
          );
        }

        const poolEntry = cobraItemPool.get(skuKey);
        if (!poolEntry || qty > poolEntry.availableQty) {
          return next(
            new AppError(
              `SKU "${reqItem.sku}" does not have ${qty} available unit(s) on this order.`,
              400,
            ),
          );
        }

        poolEntry.availableQty -= qty;
        poolEntry.movedQty += qty;
        totalMovedUnits += qty;
        targetCobraQtyBySku.set(
          skuKey,
          (targetCobraQtyBySku.get(skuKey) || 0) + qty,
        );
      }

      const childOrderItems = [];
      for (const [skuKey, movedQty] of targetCobraQtyBySku.entries()) {
        const poolEntry = cobraItemPool.get(skuKey);
        childOrderItems.push({
          sku: poolEntry.sku,
          name: poolEntry.name,
          quantity: movedQty,
          unitPrice: poolEntry.unitPrice,
          totalPrice: Math.round(poolEntry.unitPrice * movedQty * 100) / 100,
          weight: poolEntry.weight,
        });
      }
      splitTargetCobraItems.push(childOrderItems);
    }

    if (totalParentUnits - totalMovedUnits < 1) {
      return next(
        new AppError(
          "At least one item unit must remain on the original order.",
          400,
        ),
      );
    }
  }

  // =====================================================================
  // 2. PRELOAD CUSTOMER INVENTORY & PROCESSING CONFIG FOR RECALCULATION
  // =====================================================================
  const customerId = parentOrder.customer?._id || parentOrder.customer;
  const divisionId = parentOrder.division?._id || parentOrder.division;

  const [customerInventory, processingConfig] = await Promise.all([
    customerId
      ? Inventory.find({ customer: customerId }).lean()
      : Promise.resolve([]),
    customerId
      ? ProcessingCharge.findOne({ customer: customerId, isActive: true }).lean()
      : Promise.resolve(null),
  ]);

  const inventoryBySku = new Map();
  customerInventory.forEach((inv) => {
    [inv.sku, inv.corporateSku, inv.productCode].forEach((code) => {
      const norm = String(code || "").trim().toLowerCase();
      if (norm && !inventoryBySku.has(norm)) inventoryBySku.set(norm, inv);
    });
  });

  const parentPkgCode =
    parentOrder.shippingDetails?.packages?.[0]?.packageCode || "package";

  // Fetch refreshed live ShipStation shipments for parent + new_shipment_ids
  const newSsIds = Array.isArray(ssSplitResponse?.new_shipment_ids)
    ? ssSplitResponse.new_shipment_ids
    : [];

  const [refreshedParentSs, ...newLiveShipments] = await Promise.all([
    existingShipmentId
      ? getShipmentById(existingShipmentId).catch(() => null)
      : Promise.resolve(null),
    ...newSsIds.map((newId) => getShipmentById(newId).catch(() => null)),
  ]);

  // =====================================================================
  // 3. UPDATE ORIGINAL PARENT COBRA ORDER WITH REMAINING ITEMS
  // =====================================================================
  const remainingParentItems = Array.from(cobraItemPool.values())
    .filter((entry) => entry.availableQty > 0)
    .map((entry) => ({
      sku: entry.sku,
      name: entry.name,
      quantity: entry.availableQty,
      unitPrice: entry.unitPrice,
      totalPrice: Math.round(entry.unitPrice * entry.availableQty * 100) / 100,
      weight: entry.weight,
    }));

  const parentSubtotal =
    Math.round(
      remainingParentItems.reduce((sum, i) => sum + Number(i.totalPrice || 0), 0) *
        100,
    ) / 100;

  const parentPkgMetrics = buildSplitPackagesForItems(
    remainingParentItems,
    inventoryBySku,
    parentPkgCode,
  );

  const parentProcessingFees = await recalculateSplitProcessingFees({
    customerId,
    totalWeightOunces: parentPkgMetrics.totalWeightOunces,
    items: remainingParentItems,
    totalBoxes: parentPkgMetrics.packages.length,
    cartoons: parentOrder.shippingDetails?.cartoons || 0,
    pallets: parentOrder.shippingDetails?.pallets || 0,
    isRushOrder: Boolean(parentOrder.isRushOrder),
    isInternational: Boolean(parentOrder.isInternational),
    preloadedConfig: processingConfig,
  });

  const parentTotalAmount =
    Math.round(
      (parentSubtotal + Number(parentProcessingFees.totalProcessingFee || 0)) *
        100,
    ) / 100;

  parentOrder.items = remainingParentItems;
  parentOrder.subtotal = parentSubtotal;
  parentOrder.processingFees = parentProcessingFees;
  parentOrder.totalAmount = parentTotalAmount;
  parentOrder.shippingDetails.shippingCost = 0; // Reset stale pre-split rate
  parentOrder.shippingDetails.totalBoxes = parentPkgMetrics.packages.length;
  parentOrder.shippingDetails.totalWeightOunces = parentPkgMetrics.totalWeightOunces;
  parentOrder.shippingDetails.manuallyAdjustedWeightOunces = 0;
  parentOrder.shippingDetails.packages = parentPkgMetrics.packages;

  // If TD-1200 backorder item was moved off the parent, release parent from Backorder -> New
  if (
    parentOrder.orderSource === "WOOCOMMERCE" &&
    parentOrder.status === "Backorder" &&
    !hasSplitBackorderSku(remainingParentItems)
  ) {
    parentOrder.status = "New";
  }

  if (refreshedParentSs) {
    parentOrder.shipstationDetails = {
      ...parentOrder.shipstationDetails,
      orderStatus:
        refreshedParentSs.shipment_status ||
        parentOrder.shipstationDetails?.orderStatus ||
        "pending",
    };
  }

  await parentOrder.save();

  // =====================================================================
  // 4. CREATE NEW CHILD COBRA ORDERS FOR EACH SPLIT SHIPMENT
  // =====================================================================
  const createdChildOrders = [];
  const supportsBackorder = orderSchemaSupportsBackorder();
  const baseLegacy = String(parentOrder.legacyNumber || "")
    .trim()
    .replace(/-S\d+$/i, "");

  for (let idx = 0; idx < splitTargetCobraItems.length; idx += 1) {
    const childItems = splitTargetCobraItems[idx];
    const newSsId = newSsIds[idx] || null;
    const newLiveSs = newLiveShipments[idx] || null;

    const childOrderNumber = await generateSplitOrderNumber(
      parentOrder.orderNumber,
    );
    const splitSuffixMatch = childOrderNumber.match(/(-S\d+)$/i);
    const splitSuffix = splitSuffixMatch ? splitSuffixMatch[1] : `-S${idx + 1}`;
    const childLegacyNumber = baseLegacy ? `${baseLegacy}${splitSuffix}` : "";

    const childSubtotal =
      Math.round(
        childItems.reduce((sum, i) => sum + Number(i.totalPrice || 0), 0) * 100,
      ) / 100;

    const childPkgMetrics = buildSplitPackagesForItems(
      childItems,
      inventoryBySku,
      parentPkgCode,
    );

    const childProcessingFees = await recalculateSplitProcessingFees({
      customerId,
      totalWeightOunces: childPkgMetrics.totalWeightOunces,
      items: childItems,
      totalBoxes: childPkgMetrics.packages.length,
      cartoons: 0,
      pallets: 0,
      isRushOrder: Boolean(parentOrder.isRushOrder),
      isInternational: Boolean(parentOrder.isInternational),
      preloadedConfig: processingConfig,
    });

    const childTotalAmount =
      Math.round(
        (childSubtotal + Number(childProcessingFees.totalProcessingFee || 0)) *
          100,
      ) / 100;

    let childStatus = parentOrder.status;
    if (
      parentOrder.orderSource === "WOOCOMMERCE" &&
      hasSplitBackorderSku(childItems) &&
      supportsBackorder
    ) {
      childStatus = "Backorder";
    } else if (childStatus === "Backorder" && !hasSplitBackorderSku(childItems)) {
      childStatus = "New";
    }

    const childOrderDoc = new Order({
      orderNumber: childOrderNumber,
      legacyNumber: childLegacyNumber || undefined,
      orderType: parentOrder.orderType || "WEBORD",
      orderSource: parentOrder.orderSource || "COBRA",
      status: childStatus,
      customer: customerId,
      division: divisionId,
      user: parentOrder.user?._id || parentOrder.user || undefined,
      isRushOrder: Boolean(parentOrder.isRushOrder),
      isInternational: Boolean(parentOrder.isInternational),
      notes: [parentOrder.notes, `Split from ${parentOrder.orderNumber}`]
        .filter(Boolean)
        .join(" | "),
      shippingAddress: parentOrder.shippingAddress
        ? {
            recipientName: parentOrder.shippingAddress.recipientName,
            companyName: parentOrder.shippingAddress.companyName || "",
            email: parentOrder.shippingAddress.email || "",
            phone: parentOrder.shippingAddress.phone || "",
            line1: parentOrder.shippingAddress.line1,
            line2: parentOrder.shippingAddress.line2 || "",
            city: parentOrder.shippingAddress.city,
            state: parentOrder.shippingAddress.state,
            zip: parentOrder.shippingAddress.zip,
            country: parentOrder.shippingAddress.country || "US",
          }
        : undefined,
      shippingDetails: {
        carrierId: parentOrder.shippingDetails?.carrierId || undefined,
        carrierType: parentOrder.shippingDetails?.carrierType || "",
        serviceCode: parentOrder.shippingDetails?.serviceCode || "",
        shipStationId: parentOrder.shippingDetails?.shipStationId || "",
        trackingNumber: "",
        shippingCost: 0, // Must re-rate after split
        cartoons: 0,
        pallets: 0,
        totalBoxes: childPkgMetrics.packages.length,
        totalWeightOunces: childPkgMetrics.totalWeightOunces,
        manuallyAdjustedWeightOunces: 0,
        packages: childPkgMetrics.packages,
      },
      ...(newSsId
        ? {
            shipstationDetails: {
              orderId: newSsId,
              labelId: null,
              orderKey:
                newLiveSs?.shipment_number ||
                childLegacyNumber ||
                childOrderNumber,
              orderStatus:
                newLiveSs?.shipment_status ||
                parentOrder.shipstationDetails?.orderStatus ||
                "pending",
              externalShipmentId:
                newLiveSs?.external_shipment_id || childOrderNumber,
            },
            shipmentCreatedAt: new Date(),
          }
        : {}),
      items: childItems,
      subtotal: childSubtotal,
      processingFees: childProcessingFees,
      totalAmount: childTotalAmount,
    });

    await childOrderDoc.save();

    // Ensure division tag is attached to the new ShipStation shipment
    let appliedDivisionTag = null;
    if (newSsId) {
      try {
        appliedDivisionTag = await syncShipmentDivisionTag(
          newSsId,
          childOrderDoc,
          newLiveSs?.tags || [],
        );
      } catch (tagErr) {
        console.warn(
          `[ShipStation Split Tag Warning] Child order ${childOrderDoc.orderNumber}:`,
          tagErr.message,
        );
      }
    }

    // Create Shipment tracker record for the new child order
    try {
      await Shipment.create({
        order: childOrderDoc._id,
        division: divisionId,
        currentStatus: newSsId ? "Shipment Created" : "Pending",
        isShipmentCreated: Boolean(newSsId),
        isLabelPurchased: false,
        statusHistory: [
          {
            status: newSsId ? "Shipment Created" : "Order Split",
            notes: `Split from ${parentOrder.orderNumber}${
              newSsId ? ` (ShipStation ID: ${newSsId})` : ""
            }.${appliedDivisionTag ? ` [Tag: ${appliedDivisionTag}]` : ""}`,
          },
        ],
      });
    } catch (trackerErr) {
      console.warn(
        `[Shipment Tracker Warning] Split child ${childOrderDoc.orderNumber}:`,
        trackerErr.message,
      );
    }

    createdChildOrders.push(childOrderDoc);
  }

  // Record split event on parent Shipment tracker
  try {
    const childRefs = createdChildOrders.map((c) => c.orderNumber).join(", ");
    const parentTracker = await Shipment.findOne({ order: parentOrder._id });
    if (parentTracker) {
      parentTracker.statusHistory.push({
        status: "Shipment Split",
        notes: `Shipment split into new order(s): ${childRefs}.`,
      });
      await parentTracker.save();
    }
  } catch (trackerErr) {
    console.warn(
      `[Shipment Tracker Warning] Split parent ${parentOrder.orderNumber}:`,
      trackerErr.message,
    );
  }

  lastBatchSyncAt = 0;

  res.status(200).json({
    status: "success",
    message: `Shipment split successfully into ${createdChildOrders.length} new ${
      createdChildOrders.length === 1 ? "order" : "orders"
    }.`,
    data: {
      parentOrder,
      childOrders: createdChildOrders,
      shipStation: ssSplitResponse || null,
    },
  });
});
