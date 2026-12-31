import dotenv from "dotenv";
import mongoose from "mongoose";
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
  connectFreightProviderAccount,
  updateFreightProviderAccountCredentials,
  disconnectFreightProviderAccount,
  getFreightQuotes,
  bookFreightShipment,
  listFreightShipments,
  getFreightShipmentById,
  cancelFreightShipment,
  listFreightShipmentDocuments,
  getFreightShipmentTracking,
  getFreightTrackingByNumber,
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

const round2 = (num) => Math.round((Number(num) || 0) * 100) / 100;

const escapeRegex = (str) =>
  String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const getTodayDateStr = () => new Date().toISOString().split("T")[0];

const getNextWeekdayStr = () => {
  const d = new Date();
  if (d.getDay() === 6) d.setDate(d.getDate() + 2);
  else if (d.getDay() === 0) d.setDate(d.getDate() + 1);
  return d.toISOString().split("T")[0];
};

const cleanFreightZip = (zip, countryCode = "US") => {
  const cleaned = String(zip || "").trim();
  if (String(countryCode || "US").toUpperCase() === "US") {
    return cleaned.split("-")[0].trim();
  }
  return cleaned;
};

const parseFreightMoney = (val) => {
  if (val === undefined || val === null) return 0;
  if (typeof val === "object") {
    const n = Number(val.amount ?? val.value ?? 0);
    return Number.isFinite(n) ? n : 0;
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
};

// Applies customer-specific percentage shippingSurcharge from ProcessingCharge
const applyCustomerShippingSurcharge = async (rawShippingCost, customerId) => {
  const originalShippingCost = round2(Math.max(0, Number(rawShippingCost) || 0));

  if (originalShippingCost <= 0 || !customerId) {
    return {
      originalShippingCost,
      shippingSurchargePercent: 0,
      shippingSurcharge: 0,
      shippingCost: originalShippingCost,
    };
  }

  const config = await ProcessingCharge.findOne({
    customer: customerId,
    isActive: true,
  })
    .select("shippingSurcharge")
    .lean();

  const shippingSurchargePercent = Math.max(
    0,
    Number(config?.shippingSurcharge) || 0,
  );
  const shippingSurcharge = round2(
    originalShippingCost * (shippingSurchargePercent / 100),
  );
  const shippingCost = round2(originalShippingCost + shippingSurcharge);

  return {
    originalShippingCost,
    shippingSurchargePercent,
    shippingSurcharge,
    shippingCost,
  };
};

const getRegisteredFreightProviderModel = () =>
  mongoose.models.FreightProvider ||
  Object.values(mongoose.models).find((m) =>
    /freight/i.test(String(m?.modelName || "")),
  ) ||
  null;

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

  // 2b. Preserve existing ShipStation shipment's carrier_id when its carrier_code matches requested carrierType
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
        "shippingDetails.originalShippingCost": 0,
        "shippingDetails.shippingSurcharge": 0,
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
    order.shippingDetails.originalShippingCost = 0;
    order.shippingDetails.shippingSurcharge = 0;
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

    const { labelId, trackingNumbers, shippingCost: rawSsCost, shipDate } =
      await extractLabelDetailsFromShipStation(order, liveShipment);

    const finalTracking =
      trackingNumbers.join(", ") ||
      order.shippingDetails?.trackingNumber ||
      "";

    const customerId = order.customer?._id || order.customer;
    let originalShippingCost = Number(
      order.shippingDetails?.originalShippingCost || 0,
    );
    let shippingSurcharge = Number(
      order.shippingDetails?.shippingSurcharge || 0,
    );
    let finalShippingCost = Number(order.shippingDetails?.shippingCost || 0);

    if (rawSsCost > 0) {
      const calcShip = await applyCustomerShippingSurcharge(
        rawSsCost,
        customerId,
      );
      originalShippingCost = calcShip.originalShippingCost;
      shippingSurcharge = calcShip.shippingSurcharge;
      finalShippingCost = calcShip.shippingCost;
    }

    const subtotalVal = Number(order.subtotal || 0);
    const processingFeeVal = Number(
      order.processingFees?.totalProcessingFee || 0,
    );
    const newTotalAmount = round2(
      subtotalVal + processingFeeVal + finalShippingCost,
    );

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
          "shippingDetails.originalShippingCost": originalShippingCost,
          "shippingDetails.shippingSurcharge": shippingSurcharge,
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
      order.shippingDetails.originalShippingCost = originalShippingCost;
      order.shippingDetails.shippingSurcharge = shippingSurcharge;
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

  try {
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
  } catch (trackerErr) {
    console.warn(
      `[Shipment Tracker Warning] Order ${order.orderNumber}:`,
      trackerErr.message,
    );
  }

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
      nickname: carrier.nickname || "",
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

// Rate Browser endpoint: queries ALL connected ShipStation parcel carriers & LTL freight providers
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

    const FreightProviderModel = getRegisteredFreightProviderModel();

    const [
      ssCarriersRaw,
      ssFreightRaw,
      divisionCarriers,
      allActiveCobraCarriers,
      divisionFreightProviders,
      allActiveFreightProviders,
    ] = await Promise.all([
      getCarriers().catch(() => ({ carriers: [] })),
      getFreightProviders().catch(() => ({ freight_provider_accounts: [] })),
      Carrier.find({ division: order.division, isActive: true })
        .sort({ orderOfServices: 1, carrierType: 1 })
        .lean(),
      Carrier.find({ isActive: true })
        .sort({ orderOfServices: 1, carrierType: 1 })
        .lean(),
      FreightProviderModel
        ? FreightProviderModel.find({
            division: order.division,
            isActive: true,
          }).lean()
        : Promise.resolve([]),
      FreightProviderModel
        ? FreightProviderModel.find({ isActive: true }).lean()
        : Promise.resolve([]),
    ]);

    // Only classify explicit LTL/freight codes as freight (never match "worldwide" on UPS parcel accounts)
    const isExplicitFreightAccount = (code = "", name = "") => {
      const c = String(code || "").trim().toLowerCase();
      const n = String(name || "").trim().toLowerCase();
      if (
        c === "ups" ||
        c === "ups_walleted" ||
        c === "fedex" ||
        c === "fedex_walleted" ||
        c === "stamps_com" ||
        c === "usps"
      ) {
        return false;
      }
      return (
        c === "wwex" ||
        c === "speedship" ||
        c === "worldwide_express" ||
        c === "unishippers" ||
        c.includes("freight") ||
        c.includes("ltl") ||
        n.includes("wwe ltl") ||
        n.includes("ltl") ||
        n.includes("freight")
      );
    };

    const getFpAccountId = (fp) =>
      formatShipStationId(
        fp?.shipStationAccountId ||
          fp?.shipStationId ||
          fp?.freight_provider_account_id ||
          "",
      );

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

    const customerFreightBySsId = new Map();
    divisionFreightProviders.forEach((fp) => {
      const ssId = getFpAccountId(fp);
      if (ssId && !customerFreightBySsId.has(ssId)) {
        customerFreightBySsId.set(ssId, fp);
      }
    });

    const anyFreightBySsId = new Map();
    allActiveFreightProviders.forEach((fp) => {
      const ssId = getFpAccountId(fp);
      if (ssId && !anyFreightBySsId.has(ssId)) {
        anyFreightBySsId.set(ssId, fp);
      }
    });

    const allCarriersBySsId = new Map();
    const allFreightBySsId = new Map();
    const packageMap = new Map();

    // 1. Collect ALL ShipStation LTL freight accounts (/v2/freight/provider_accounts)
    const ssFreightList = Array.isArray(ssFreightRaw?.freight_provider_accounts)
      ? ssFreightRaw.freight_provider_accounts
      : [];

    ssFreightList.forEach((fp) => {
      const ssId = formatShipStationId(
        fp?.freight_provider_account_id || fp?.id || "",
      );
      if (!ssId) return;
      const custFp = customerFreightBySsId.get(ssId) || null;
      const anyFp = anyFreightBySsId.get(ssId) || null;
      const matchedFp = custFp || anyFp;
      const code = fp?.freight_provider_code || matchedFp?.providerCode || "WWEX";
      const isWwex =
        String(code).toUpperCase().includes("WWEX") ||
        String(code).toUpperCase().includes("SPEEDSHIP") ||
        String(fp?.nickname || "").toLowerCase().includes("worldwide") ||
        String(fp?.nickname || "").toLowerCase().includes("wwe");
      const friendly = isWwex
        ? "Worldwide Express (WWE LTL)"
        : fp?.nickname || code || "LTL Freight";
      const displayName =
        custFp?.accountName ||
        fp?.nickname ||
        matchedFp?.accountName ||
        friendly;

      allFreightBySsId.set(ssId, {
        freight_provider_account_id: ssId,
        freight_provider_code: code,
        nickname: fp?.nickname || displayName,
        shipStationId: ssId,
        cobraCarrierId: matchedFp ? String(matchedFp._id) : "",
        carrierType: code,
        friendlyName: friendly,
        accountName: displayName,
        accountNumber: ssId,
        isCustomerCarrier: Boolean(custFp),
        isFreight: true,
        services: [],
      });
    });

    allActiveFreightProviders.forEach((fp) => {
      const ssId = getFpAccountId(fp);
      if (!ssId || allFreightBySsId.has(ssId)) return;
      const isCust = customerFreightBySsId.has(ssId);
      const code = fp.providerCode || fp.carrierType || "WWEX";
      allFreightBySsId.set(ssId, {
        freight_provider_account_id: ssId,
        freight_provider_code: code,
        nickname: fp.accountName || code || ssId,
        shipStationId: ssId,
        cobraCarrierId: String(fp._id),
        carrierType: code,
        friendlyName: code || "LTL Freight",
        accountName: fp.accountName || code || ssId,
        accountNumber: ssId,
        isCustomerCarrier: isCust,
        isFreight: true,
        services: [],
      });
    });

    // 2. Collect ALL ShipStation parcel carriers (/v2/carriers — includes UPS by Worldwide Express)
    const ssCarriersList = Array.isArray(ssCarriersRaw?.carriers)
      ? ssCarriersRaw.carriers
      : [];

    ssCarriersList.forEach((sc) => {
      if (sc?.disabled_by_billing_plan === true) return;
      const ssId = formatShipStationId(sc.carrier_id);
      if (!ssId) return;

      const rawCode = sc.carrier_code || "";
      const rawName = sc.nickname || sc.friendly_name || rawCode || ssId;

      if (allFreightBySsId.has(ssId) || isExplicitFreightAccount(rawCode, rawName)) {
        if (!allFreightBySsId.has(ssId)) {
          const custFp = customerFreightBySsId.get(ssId) || null;
          const anyFp = anyFreightBySsId.get(ssId) || null;
          const matchedFp = custFp || anyFp;
          allFreightBySsId.set(ssId, {
            freight_provider_account_id: ssId,
            freight_provider_code: rawCode || matchedFp?.providerCode || "WWEX",
            nickname: sc.nickname || sc.friendly_name || rawName,
            shipStationId: ssId,
            cobraCarrierId: matchedFp ? String(matchedFp._id) : "",
            carrierType: rawCode || matchedFp?.providerCode || "WWEX",
            friendlyName: sc.friendly_name || "Worldwide Express (WWE LTL)",
            accountName:
              custFp?.accountName ||
              sc.nickname ||
              matchedFp?.accountName ||
              sc.friendly_name ||
              "WWE LTL",
            accountNumber: sc.account_number || ssId,
            isCustomerCarrier: Boolean(custFp),
            isFreight: true,
            services: [],
          });
        }
        return;
      }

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
        nickname: sc.nickname || "",
        accountName: displayName,
        accountNumber: sc.account_number || matchedCobra?.accountNumber || "",
        isCustomerCarrier: Boolean(customerCobra),
        isFreight: false,
        cobraCarrier: matchedCobra,
        customerCobraCarrier: customerCobra,
        services: Array.isArray(sc.services) ? sc.services : [],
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
      if (!ssId || allCarriersBySsId.has(ssId) || allFreightBySsId.has(ssId)) {
        return;
      }
      const isCust = customerCarrierBySsId.has(ssId);
      allCarriersBySsId.set(ssId, {
        shipStationId: ssId,
        carrierCode: c.carrierType || "",
        friendlyName: c.accountName || c.carrierType || ssId,
        nickname: c.nickname || "",
        accountName: c.accountName || c.carrierType || ssId,
        accountNumber: c.accountNumber || "",
        isCustomerCarrier: isCust,
        isFreight: false,
        cobraCarrier: c,
        customerCobraCarrier: isCust ? c : null,
        services: [],
      });
    });

    const configuredCarrierSummaries = [
      ...Array.from(allCarriersBySsId.values()).map((entry) => ({
        cobraCarrierId: entry.cobraCarrier ? String(entry.cobraCarrier._id) : "",
        shipStationId: entry.shipStationId,
        carrierType: entry.cobraCarrier?.carrierType || entry.carrierCode,
        friendlyName: entry.friendlyName,
        nickname: entry.nickname || "",
        accountName: entry.accountName,
        accountNumber: entry.accountNumber,
        isCustomerCarrier: entry.isCustomerCarrier,
        isFreight: false,
        enabledServiceCodes: (entry.customerCobraCarrier?.enabledServices || [])
          .filter((s) => s.isActive)
          .map((s) => s.serviceCode),
        services: entry.services,
      })),
      ...Array.from(allFreightBySsId.values()).map((entry) => ({
        cobraCarrierId: entry.cobraCarrierId,
        shipStationId: entry.shipStationId,
        carrierType: entry.carrierType,
        friendlyName: entry.friendlyName,
        nickname: entry.nickname || "",
        accountName: entry.accountName,
        accountNumber: entry.accountNumber,
        isCustomerCarrier: entry.isCustomerCarrier,
        isFreight: true,
        enabledServiceCodes: [],
        services: [],
      })),
    ].sort((a, b) => {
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

    if (allCarriersBySsId.size === 0 && allFreightBySsId.size === 0) {
      return res.status(200).json({
        status: "success",
        results: 0,
        data: {
          rates: [],
          meta: {
            totalConfiguredCarriers: 0,
            availableCarriersCount: 0,
            configuredCarriers: [],
            freightProviders: [],
            packageOptions,
            carrierErrors: [
              {
                carrierId: null,
                carrierName: "Configuration",
                message:
                  "No connected ShipStation carriers or freight providers were found.",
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
        : requestedFilterId && allFreightBySsId.has(requestedFilterId)
          ? []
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

    const resolvedToCountry = normalizeCountry(
      toOverride.country || orderAddr.country || "US",
    );
    const resolvedFromCountry = normalizeCountry(shipFrom.country_code || "US");
    const isInternationalShipment = resolvedToCountry !== resolvedFromCountry;

    const shipTo = {
      name: toOverride.name || orderAddr.recipientName || "Customer",
      company_name: toOverride.companyName ?? orderAddr.companyName ?? "",
      phone: toOverride.phone || orderAddr.phone || "0000000000",
      email: toOverride.email || orderAddr.email || "",
      address_line1: toOverride.line1 || orderAddr.line1 || "123 Main St",
      address_line2: toOverride.line2 ?? orderAddr.line2 ?? "",
      city_locality: toOverride.city || orderAddr.city || "",
      state_province: toOverride.state || orderAddr.state || "",
      postal_code: toOverride.postalCode || orderAddr.zip || "",
      country_code: resolvedToCountry,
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

    // Include international customs declaration when shipping cross-border (e.g. US -> Canada)
    const customsBlock = isInternationalShipment
      ? {
          contents: "merchandise",
          non_delivery: "return_to_sender",
          customs_items:
            Array.isArray(order.items) && order.items.length > 0
              ? order.items.map((item) => ({
                  description: String(
                    item.name || item.sku || "Merchandise",
                  ).slice(0, 100),
                  quantity: Math.max(1, parseInt(item.quantity, 10) || 1),
                  value: {
                    currency: "usd",
                    amount: Math.max(1, Number(item.unitPrice) || 10),
                  },
                  country_of_origin: resolvedFromCountry,
                  ...(item.sku ? { sku: String(item.sku).slice(0, 50) } : {}),
                }))
              : [
                  {
                    description: "Merchandise",
                    quantity: 1,
                    value: { currency: "usd", amount: 25 },
                    country_of_origin: resolvedFromCountry,
                  },
                ],
        }
      : undefined;

    const buildPayloadForCarriers = (carrierIds, stripPackageCode = false) => ({
      shipment: {
        validate_address: "no_validation",
        ship_date: getTodayDateStr(),
        ship_from: shipFrom,
        ship_to: shipTo,
        confirmation,
        insurance_provider: "none",
        ...(customsBlock ? { customs: customsBlock } : {}),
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

    const collectRateResponse = (rateResp) => {
      if (!rateResp || typeof rateResp !== "object") return;
      if (Array.isArray(rateResp.rates)) rawRates.push(...rateResp.rates);
      // Include invalid_rates that carry a valid shipping_amount (e.g. international/residential warnings)
      if (Array.isArray(rateResp.invalid_rates)) {
        rateResp.invalid_rates.forEach((ir) => {
          if (Number(ir?.shipping_amount?.amount) > 0) {
            rawRates.push(ir);
          }
        });
      }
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
    };

    if (targetCarrierIds.length > 0) {
      try {
        const batchResp = await getRates(
          buildPayloadForCarriers(targetCarrierIds, false),
        );
        collectRateResponse(batchResp?.rate_response);
      } catch {
        await runWithConcurrency(targetCarrierIds, 5, async (cid) => {
          const matched = allCarriersBySsId.get(cid);
          try {
            const singleResp = await getRates(
              buildPayloadForCarriers([cid], false),
            );
            collectRateResponse(singleResp?.rate_response);
          } catch (singleErr) {
            try {
              const retryResp = await getRates(
                buildPayloadForCarriers([cid], true),
              );
              collectRateResponse(retryResp?.rate_response);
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
        rateId: r.rate_id || `${ssCarrierId}-${r.service_code}-${totalCost}`,
        carrierId: ssCarrierId,
        cobraCarrierId: anyCobra ? String(anyCobra._id) : "",
        cobraCarrierType: anyCobra?.carrierType || r.carrier_code || "",
        accountName:
          carrierMeta?.accountName ||
          r.carrier_friendly_name ||
          r.carrier_code ||
          "",
        accountNickname: carrierMeta?.nickname || "",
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
        isFreight: false,
        rateAttributes: Array.isArray(r.rate_attributes) ? r.rate_attributes : [],
        warningMessages: [
          ...(Array.isArray(r.warning_messages) ? r.warning_messages : []),
          ...(Array.isArray(r.error_messages) ? r.error_messages : []),
        ],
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

    // Fetch LTL Freight offers when freight is explicitly requested or weight >= 100 lbs
    const totalOrderLbs =
      ratePackages.reduce((s, p) => s + Number(p.weight?.value || 0), 0) / 16;
    const isFreightFilterSelected =
      Boolean(requestedFilterId) && allFreightBySsId.has(requestedFilterId);
    const shouldQueryFreight =
      overrides.requestFreightQuotes === true ||
      isFreightFilterSelected ||
      totalOrderLbs >= 100;

    const targetFreightAccounts = isFreightFilterSelected
      ? [allFreightBySsId.get(requestedFilterId)]
      : shouldQueryFreight
        ? Array.from(allFreightBySsId.values())
        : [];

    if (targetFreightAccounts.length > 0) {
      const freightShipFrom = {
        name: shipFrom.name || "MI-KRO Industries",
        company_name: shipFrom.company_name || shipFrom.name || "MI-KRO Industries",
        phone: shipFrom.phone || "6096940521",
        address_line1: shipFrom.address_line1 || "1509 RT 38",
        ...(shipFrom.address_line2 ? { address_line2: shipFrom.address_line2 } : {}),
        city_locality: shipFrom.city_locality,
        state_province: shipFrom.state_province,
        postal_code: cleanFreightZip(shipFrom.postal_code, shipFrom.country_code),
        country_code: shipFrom.country_code || "US",
        location_type: "commercial",
      };

      const freightShipTo = {
        name: shipTo.name || "Customer",
        company_name: shipTo.company_name || shipTo.name || "Consignee",
        phone: shipTo.phone || "0000000000",
        address_line1: shipTo.address_line1 || "123 Main St",
        ...(shipTo.address_line2 ? { address_line2: shipTo.address_line2 } : {}),
        city_locality: shipTo.city_locality,
        state_province: shipTo.state_province,
        postal_code: cleanFreightZip(shipTo.postal_code, shipTo.country_code),
        country_code: shipTo.country_code || "US",
        location_type: overrides.isResidential === true ? "residential" : "commercial",
      };

      const buildHandlingUnits = (useMinPalletEstimate = false) =>
        ratePackages.map((pkg, idx) => {
          const rawWeightOz = Number(pkg.weight?.value || 16);
          const weightLbs = useMinPalletEstimate
            ? 150
            : Math.max(1, Math.ceil(rawWeightOz / 16));
          const dims = useMinPalletEstimate
            ? { length: 48, width: 40, height: 48 }
            : {
                length: Math.max(1, Math.round(Number(pkg.dimensions?.length) || 48)),
                width: Math.max(1, Math.round(Number(pkg.dimensions?.width) || 40)),
                height: Math.max(1, Math.round(Number(pkg.dimensions?.height) || 48)),
              };

          return {
            type: "pallet",
            quantity: 1,
            length: dims.length,
            width: dims.width,
            height: dims.height,
            dimension_unit: "inch",
            stackable: true,
            commodities: [
              {
                description: String(
                  order.items?.[idx]?.name ||
                    order.items?.[0]?.name ||
                    "Palletized Commercial Freight",
                ).slice(0, 200),
                quantity: Math.max(1, Number(order.items?.[idx]?.quantity) || 1),
                weight: weightLbs,
                weight_unit: "pound",
                packaging_type: "carton",
                freight_class: "70",
              },
            ],
          };
        });

      const extractFreightOffers = (resp) => {
        if (!resp || typeof resp !== "object") return [];
        const candidates = [
          resp.offers,
          resp.quotes,
          resp.rates,
          resp.freight_quotes,
          resp.data?.offers,
          resp.data?.quotes,
          resp.data?.rates,
        ];
        for (const list of candidates) {
          if (Array.isArray(list) && list.length > 0) return list;
        }
        return [];
      };

      const parseOfferCharges = (offer) => {
        const total = parseFreightMoney(
          offer.total_charges ??
            offer.total_price ??
            offer.total_cost ??
            offer.total_amount ??
            offer.price ??
            offer.shipment_cost ??
            offer.amount ??
            0,
        );
        let base = parseFreightMoney(
          offer.base_charge ??
            offer.base_rate ??
            offer.base_price ??
            offer.shipping_amount ??
            0,
        );
        let fuelOrOther = parseFreightMoney(
          offer.fuel_surcharge ?? offer.accessorial_charges ?? 0,
        );

        if (Array.isArray(offer.charges) && offer.charges.length > 0) {
          let sumBase = 0;
          let sumOther = 0;
          offer.charges.forEach((ch) => {
            const amt = parseFreightMoney(ch.amount ?? ch.charge ?? ch.price ?? 0);
            const t = String(ch.type || ch.code || ch.description || "").toLowerCase();
            if (t.includes("base") || t.includes("linehaul") || t.includes("freight")) {
              sumBase += amt;
            } else {
              sumOther += amt;
            }
          });
          if (sumBase > 0) base = sumBase;
          if (sumOther > 0) fuelOrOther = sumOther;
        }

        if (base <= 0 && total > 0) {
          base = Math.max(0, total - fuelOrOther);
        }
        if (fuelOrOther <= 0 && total > base) {
          fuelOrOther = Math.max(0, total - base);
        }

        return {
          total: Math.round((total > 0 ? total : base + fuelOrOther) * 100) / 100,
          base: Math.round(base * 100) / 100,
          other: Math.round(fuelOrOther * 100) / 100,
        };
      };

      await runWithConcurrency(targetFreightAccounts, 3, async (fp) => {
        let usedEstimatedPallet = false;
        let quoteResp = null;

        const baseFreightBody = {
          freight_provider_account_id: fp.shipStationId,
          pickup_details: {
            pickup_date: getNextWeekdayStr(),
            ready_time: "09:00",
            close_time: "16:30",
          },
          ship_from: freightShipFrom,
          ship_to: freightShipTo,
        };

        try {
          quoteResp = await getFreightQuotes({
            ...baseFreightBody,
            handling_units: buildHandlingUnits(totalOrderLbs < 100),
          });
          usedEstimatedPallet = totalOrderLbs < 100;
        } catch (freightErr) {
          carrierErrors.push({
            carrierId: fp.shipStationId,
            carrierName: `${fp.accountName} (LTL Freight)`,
            message:
              freightErr.message || "Unable to calculate LTL freight quotes.",
          });
          return;
        }

        const offers = extractFreightOffers(quoteResp);
        if (offers.length === 0) return;

        availableCarrierIdSet.add(fp.shipStationId);

        offers.forEach((offer, idx) => {
          const charges = parseOfferCharges(offer);
          const offerId =
            offer.offer_id ||
            offer.quote_id ||
            offer.rate_id ||
            quoteResp?.freight_shipment_id ||
            `${fp.shipStationId}-offer-${idx}`;
          const carrierName =
            offer.carrier_name ||
            offer.carrier?.name ||
            offer.carrier_friendly_name ||
            fp.friendlyName ||
            fp.accountName;
          const scacOrCode =
            offer.carrier_scac ||
            offer.scac ||
            offer.carrier?.scac ||
            offer.carrier_code ||
            fp.carrierType ||
            "WWEX";
          const serviceCode =
            offer.service_code || offer.service_level_code || scacOrCode;
          const rawServiceName =
            offer.service_name ||
            offer.service_type ||
            offer.service_level ||
            "Standard LTL";
          const serviceName = rawServiceName
            .toLowerCase()
            .includes(carrierName.toLowerCase())
            ? rawServiceName
            : `${carrierName} — ${rawServiceName}`;

          const normalizedOffer = {
            rateId: String(offerId),
            carrierId: fp.shipStationId,
            cobraCarrierId: fp.cobraCarrierId || "",
            cobraCarrierType: fp.carrierType || "WWEX",
            accountName: fp.accountName,
            accountNickname: fp.nickname || "",
            accountNumber: fp.shipStationId,
            carrierCode: scacOrCode,
            carrierFriendlyName: carrierName,
            serviceCode,
            serviceName,
            packageType: "pallet",
            shippingAmount: charges.base,
            insuranceAmount: 0,
            confirmationAmount: 0,
            otherAmount: charges.other,
            shipmentCost: charges.total,
            transitDays:
              offer.transit_days !== undefined && offer.transit_days !== null
                ? Number(offer.transit_days)
                : offer.delivery_days !== undefined && offer.delivery_days !== null
                  ? Number(offer.delivery_days)
                  : null,
            carrierDeliveryDays: offer.carrier_delivery_days || null,
            estimatedDeliveryDate:
              offer.estimated_delivery_date || offer.delivery_date || null,
            guaranteedService: Boolean(offer.guaranteed_service || offer.is_guaranteed),
            trackable: true,
            isFreight: true,
            isEstimatedPallet: usedEstimatedPallet,
            rateAttributes: [],
            warningMessages: Array.isArray(offer.warning_messages)
              ? offer.warning_messages
              : [],
            isCustomerCarrier: Boolean(fp.isCustomerCarrier),
            isEnabledInCobra: Boolean(fp.isCustomerCarrier),
          };

          const dedupeKey = `${fp.shipStationId}|${serviceCode}|${offerId}|${normalizedOffer.shipmentCost}`;
          if (!dedupeMap.has(dedupeKey)) {
            dedupeMap.set(dedupeKey, normalizedOffer);
          }
        });
      });
    }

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
          totalConfiguredCarriers:
            allCarriersBySsId.size + allFreightBySsId.size,
          availableCarriersCount: availableCarrierIdSet.size,
          configuredCarriers: configuredCarrierSummaries,
          freightProviders: Array.from(allFreightBySsId.values()),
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
    netSuiteItems = null,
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

    await updateShipmentSafely(shipmentId, shipmentUpdatePayload, {
      allowPackageFallback: false,
    });

    await syncShipmentDivisionTag(
      shipmentId,
      order,
      existingLiveShipment?.tags || [],
    );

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

    const rawShippingCost = hasLabelCost
      ? round2(labelShipmentCost + labelInsuranceCost)
      : round2(
          Number(quotedShippingCost ?? order.shippingDetails?.shippingCost ?? 0),
        );

    const customerId = order.customer?._id || order.customer;
    const {
      originalShippingCost,
      shippingSurchargePercent,
      shippingSurcharge,
      shippingCost: resolvedShippingCost,
    } = await applyCustomerShippingSurcharge(rawShippingCost, customerId);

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
    order.shippingDetails.originalShippingCost = originalShippingCost;
    order.shippingDetails.shippingSurcharge = shippingSurcharge;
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
    order.totalAmount = round2(
      subtotalVal + processingFeeVal + resolvedShippingCost,
    );

    await order.save();

    const shippingCostNote =
      shippingSurcharge > 0
        ? `Base $${originalShippingCost.toFixed(2)} + ${shippingSurchargePercent}% surcharge ($${shippingSurcharge.toFixed(2)}) = $${resolvedShippingCost.toFixed(2)}`
        : `$${resolvedShippingCost.toFixed(2)}`;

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
            notes: `Label generated via ${purchasedCarrierType} (${purchasedServiceCode}) — ${shippingCostNote}.`,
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
        notes: `Label generated via ${purchasedCarrierType} (${purchasedServiceCode}) — ${shippingCostNote}.`,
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

        const nsLineItems =
          Array.isArray(netSuiteItems) && netSuiteItems.length > 0
            ? netSuiteItems
            : (order.items || []).map((item) => ({
                ...(item.orderLine !== undefined && item.orderLine !== null
                  ? { orderLine: Number(item.orderLine) }
                  : {}),
                ...(item.netSuiteItemId
                  ? { netSuiteItemId: String(item.netSuiteItemId) }
                  : {}),
                corporateSku: item.corporateSku || "",
                transferSku: item.transferSku || "",
                sku: item.sku || "",
                quantity: Number(item.quantity) || 1,
                itemReceive: true,
              }));

        const nsResult = await executeNetSuiteOrderFulfillment(
          order.legacyNumber,
          {
            trackingNumber: primaryTrackingNumber,
            trackingNumbers: allTrackingNumbers,
            packages: netSuitePackages,
            ...(nsLineItems.length > 0 ? { items: nsLineItems } : {}),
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
          status: "Label Purchased",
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
          status: "Label Purchased",
          notes: `Label purchased, but NetSuite update failed: ${nsErrMsg}`,
        });
      }
    }

    try {
      await shipmentTracker.save();
    } catch (trackerSaveErr) {
      console.warn(
        `[Shipment Tracker Warning] Order ${order.orderNumber}:`,
        trackerSaveErr.message,
      );
    }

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
        ? round2(originalShippingCost - quotedNum)
        : 0;

    res.status(200).json({
      status: "success",
      data: {
        order,
        labelData,
        labelUrl,
        originalShippingCost,
        shippingSurcharge,
        shippingSurchargePercent,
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
    order.shippingDetails.originalShippingCost = 0;
    order.shippingDetails.shippingSurcharge = 0;
    order.shippingDetails.shippingCost = 0;
    order.shippedAt = null;
    order.totalAmount = round2(subtotalVal + processingFeeVal);

    order.shipstationDetails.labelId = null;
    order.shipstationDetails.orderStatus = "pending";
    await order.save();

    try {
      const shipmentTracker = await Shipment.findOne({ order: order._id });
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
    } catch (trackerErr) {
      console.warn(
        `[Shipment Tracker Warning] Void label order ${order.orderNumber}:`,
        trackerErr.message,
      );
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
        `[Shipment Tracker Warning] Cancel shipment order ${order.orderNumber}:`,
        trackerErr.message,
      );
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

// =====================================================================
// V2 FREIGHT (LTL) PROVIDER ACCOUNTS, QUOTES, SHIPMENTS & TRACKING
// =====================================================================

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

export const connectFreightProvider = catchAsync(async (req, res, next) => {
  if (!req.body || Object.keys(req.body).length === 0) {
    return next(
      new AppError("Freight provider connection payload is required.", 400),
    );
  }

  try {
    const account = await connectFreightProviderAccount(req.body);
    res.status(201).json({
      status: "success",
      message: "Freight provider account connected successfully.",
      data: { providerAccount: account },
    });
  } catch (error) {
    return next(
      new AppError(`ShipStation Freight Connect Error: ${error.message}`, 502),
    );
  }
});

export const updateFreightProviderCredentials = catchAsync(
  async (req, res, next) => {
    const { accountId } = req.params;
    if (!accountId) {
      return next(new AppError("Freight provider account ID is required.", 400));
    }
    if (!req.body || Object.keys(req.body).length === 0) {
      return next(new AppError("Credentials payload is required.", 400));
    }

    try {
      const formattedAccountId = formatShipStationId(accountId);
      const updated = await updateFreightProviderAccountCredentials(
        formattedAccountId,
        req.body,
      );
      res.status(200).json({
        status: "success",
        message: "Freight provider credentials updated successfully.",
        data: { providerAccount: updated },
      });
    } catch (error) {
      return next(
        new AppError(
          `ShipStation Freight Credentials Update Error: ${error.message}`,
          502,
        ),
      );
    }
  },
);

export const disconnectFreightProvider = catchAsync(async (req, res, next) => {
  const { accountId } = req.params;
  if (!accountId) {
    return next(new AppError("Freight provider account ID is required.", 400));
  }

  try {
    const formattedAccountId = formatShipStationId(accountId);
    await disconnectFreightProviderAccount(formattedAccountId);
    res.status(204).json({ status: "success", data: null });
  } catch (error) {
    return next(
      new AppError(
        `ShipStation Freight Disconnect Error: ${error.message}`,
        502,
      ),
    );
  }
});

// Supports inline ShipStation V2 quote payloads OR COBRA orderId auto-hydration
export const fetchFreightQuotes = catchAsync(async (req, res, next) => {
  const {
    orderId,
    warehouseId,
    isResidential = false,
    freight_provider_account_id,
    freightProviderAccountId,
    ...restBody
  } = req.body || {};

  const resolvedAccountId = formatShipStationId(
    freight_provider_account_id || freightProviderAccountId || "",
  );

  if (!resolvedAccountId) {
    return next(
      new AppError(
        "freight_provider_account_id is required to get freight quotes.",
        400,
      ),
    );
  }

  const quotePayload = {
    ...restBody,
    freight_provider_account_id: resolvedAccountId,
    pickup_details: restBody.pickup_details || {
      pickup_date: restBody.ship_date || getNextWeekdayStr(),
      ready_time: "09:00",
      close_time: "16:30",
    },
  };
  delete quotePayload.ship_date;

  // Optional COBRA order hydration when quoting inline from an OrderDetails view
  if (orderId && !quotePayload.shipment_id) {
    const order = await Order.findById(orderId)
      .select("shippingAddress shipstationDetails")
      .lean();
    if (!order) {
      return next(new AppError("Order not found in database.", 404));
    }

    if (!quotePayload.ship_from) {
      const origin = await resolveShipFromAddress(warehouseId);
      quotePayload.ship_from = {
        name: origin.name,
        company_name: origin.company_name,
        phone: origin.phone,
        address_line1: origin.address_line1,
        ...(origin.address_line2 ? { address_line2: origin.address_line2 } : {}),
        city_locality: origin.city_locality,
        state_province: origin.state_province,
        postal_code: cleanFreightZip(origin.postal_code, origin.country_code),
        country_code: origin.country_code,
        location_type: "commercial",
      };
    }

    if (!quotePayload.ship_to && order.shippingAddress) {
      const addr = order.shippingAddress;
      const toCountry = normalizeCountry(addr.country || "US");
      quotePayload.ship_to = {
        name: addr.recipientName || "",
        company_name: addr.companyName || addr.recipientName || "Consignee",
        phone: addr.phone || "0000000000",
        ...(addr.email ? { email: addr.email } : {}),
        address_line1: addr.line1 || "",
        ...(addr.line2 ? { address_line2: addr.line2 } : {}),
        city_locality: addr.city || "",
        state_province: addr.state || "",
        postal_code: cleanFreightZip(addr.zip, toCountry),
        country_code: toCountry,
        location_type: isResidential ? "residential" : "commercial",
      };
    }
  }

  try {
    const response = await getFreightQuotes(quotePayload);
    const quotes =
      response?.offers || response?.quotes || response?.rates || [];

    res.status(200).json({
      status: "success",
      results: Array.isArray(quotes) ? quotes.length : 0,
      data: response,
    });
  } catch (error) {
    return next(
      new AppError(`ShipStation Freight Quote Error: ${error.message}`, 502),
    );
  }
});

// Books an LTL freight offer on ShipStation and optionally syncs BOL/PRO & cost onto a COBRA Order
export const bookOrderFreightShipment = catchAsync(async (req, res, next) => {
  const {
    orderId,
    freight_provider_account_id,
    freightProviderAccountId,
    ...restBody
  } = req.body || {};

  const resolvedAccountId = formatShipStationId(
    freight_provider_account_id || freightProviderAccountId || "",
  );

  if (!resolvedAccountId) {
    return next(
      new AppError(
        "freight_provider_account_id is required to book a freight shipment.",
        400,
      ),
    );
  }

  const bookingPayload = {
    ...restBody,
    freight_provider_account_id: resolvedAccountId,
  };

  try {
    const bookedShipment = await bookFreightShipment(bookingPayload);

    let updatedOrder = null;
    if (orderId && /^[0-9a-fA-F]{24}$/.test(String(orderId))) {
      const order = await Order.findById(orderId);
      if (order) {
        const freightShipmentId =
          bookedShipment?.freight_shipment_id ||
          bookedShipment?.shipment_id ||
          "";
        const bolNumber =
          bookedShipment?.bol_number ||
          bookedShipment?.bill_of_lading_number ||
          "";
        const proNumber =
          bookedShipment?.pro_number ||
          bookedShipment?.tracking_number ||
          "";
        const trackingRef = proNumber || bolNumber;

        const billedCost = parseFreightMoney(
          bookedShipment?.total_charges ??
            bookedShipment?.total_cost ??
            bookedShipment?.shipment_cost ??
            bookedShipment?.cost ??
            0,
        );

        order.status = "Shipped";
        if (!order.shipmentCreatedAt) order.shipmentCreatedAt = new Date();
        if (!order.shippedAt) order.shippedAt = new Date();

        if (trackingRef) {
          order.shippingDetails.trackingNumber = String(trackingRef).trim();
        }
        if (billedCost > 0) {
          const customerId = order.customer?._id || order.customer;
          const calcShip = await applyCustomerShippingSurcharge(
            billedCost,
            customerId,
          );
          order.shippingDetails.originalShippingCost =
            calcShip.originalShippingCost;
          order.shippingDetails.shippingSurcharge = calcShip.shippingSurcharge;
          order.shippingDetails.shippingCost = calcShip.shippingCost;
        }
        order.shippingDetails.shipStationId = resolvedAccountId;
        if (bookedShipment?.carrier_code) {
          order.shippingDetails.carrierType = bookedShipment.carrier_code;
        }
        if (bookedShipment?.service_code) {
          order.shippingDetails.serviceCode = bookedShipment.service_code;
        }

        order.shipstationDetails = {
          ...order.shipstationDetails,
          orderId:
            bookedShipment?.shipment_id ||
            order.shipstationDetails?.orderId ||
            freightShipmentId,
          labelId: freightShipmentId || order.shipstationDetails?.labelId,
          orderStatus: bookedShipment?.status || "booked",
        };

        await order.save();
        updatedOrder = order;

        const divisionId = order.division?._id || order.division;
        const historyNote = `LTL Freight booked (Freight ID: ${
          freightShipmentId || "N/A"
        }${bolNumber ? `, BOL: ${bolNumber}` : ""}${
          proNumber ? `, PRO: ${proNumber}` : ""
        }).`;

        try {
          let tracker = await Shipment.findOne({ order: order._id });
          if (!tracker) {
            tracker = new Shipment({
              order: order._id,
              division: divisionId,
              shipStationLabelId: freightShipmentId,
              currentStatus: "Label Purchased",
              isShipmentCreated: true,
              isLabelPurchased: true,
              statusHistory: [{ status: "Label Purchased", notes: historyNote }],
            });
          } else {
            tracker.isShipmentCreated = true;
            tracker.isLabelPurchased = true;
            tracker.currentStatus = "Label Purchased";
            if (freightShipmentId) tracker.shipStationLabelId = freightShipmentId;
            tracker.statusHistory.push({
              status: "Label Purchased",
              notes: historyNote,
            });
          }
          await tracker.save();
        } catch (trackerErr) {
          console.warn(
            `[Shipment Tracker Warning] Book freight order ${order.orderNumber}:`,
            trackerErr.message,
          );
        }
        lastBatchSyncAt = 0;
      }
    }

    res.status(201).json({
      status: "success",
      message: "Freight shipment booked successfully.",
      data: {
        freightShipment: bookedShipment,
        ...(updatedOrder ? { order: updatedOrder } : {}),
      },
    });
  } catch (error) {
    return next(
      new AppError(`ShipStation Freight Booking Error: ${error.message}`, 502),
    );
  }
});

export const fetchFreightShipments = catchAsync(async (req, res, next) => {
  const { force, ...queryParams } = req.query || {};
  try {
    const response = await listFreightShipments(queryParams, {
      force: force === "true",
    });
    const freightShipments =
      response?.freight_shipments || response?.shipments || [];

    res.status(200).json({
      status: "success",
      results: Array.isArray(freightShipments) ? freightShipments.length : 0,
      data: response,
    });
  } catch (error) {
    return next(
      new AppError(`ShipStation Freight List Error: ${error.message}`, 502),
    );
  }
});

export const fetchFreightShipmentById = catchAsync(async (req, res, next) => {
  const { freightShipmentId } = req.params;
  if (!freightShipmentId) {
    return next(new AppError("Freight shipment ID is required.", 400));
  }

  try {
    const freightShipment = await getFreightShipmentById(freightShipmentId);
    res.status(200).json({
      status: "success",
      data: { freightShipment },
    });
  } catch (error) {
    return next(
      new AppError(`ShipStation Freight Lookup Error: ${error.message}`, 502),
    );
  }
});

export const cancelOrderFreightShipment = catchAsync(async (req, res, next) => {
  const { freightShipmentId } = req.params;
  const orderId = req.body?.orderId || req.query?.orderId || null;

  if (!freightShipmentId) {
    return next(new AppError("Freight shipment ID is required.", 400));
  }

  try {
    const result = await cancelFreightShipment(freightShipmentId);

    const linkedOrder = orderId
      ? await Order.findById(orderId)
      : await Order.findOne({
          $or: [
            { "shipstationDetails.labelId": freightShipmentId },
            { "shipstationDetails.orderId": freightShipmentId },
          ],
        });

    if (
      linkedOrder &&
      !["Delivered", "Billed", "Cancelled"].includes(linkedOrder.status)
    ) {
      linkedOrder.status = "Pending";
      linkedOrder.shippedAt = null;
      linkedOrder.shippingDetails.trackingNumber = "";
      linkedOrder.shippingDetails.originalShippingCost = 0;
      linkedOrder.shippingDetails.shippingSurcharge = 0;
      linkedOrder.shippingDetails.shippingCost = 0;
      linkedOrder.shipstationDetails.labelId = null;
      linkedOrder.shipstationDetails.orderStatus = "cancelled";
      await linkedOrder.save();

      try {
        const tracker = await Shipment.findOne({ order: linkedOrder._id });
        if (tracker) {
          tracker.isLabelPurchased = false;
          tracker.currentStatus = "Label Voided";
          tracker.shipStationLabelId = "";
          tracker.statusHistory.push({
            status: "Label Voided",
            notes: `LTL Freight shipment ${freightShipmentId} was cancelled in ShipStation.`,
          });
          await tracker.save();
        }
      } catch (trackerErr) {
        console.warn(
          `[Shipment Tracker Warning] Cancel freight order ${linkedOrder.orderNumber}:`,
          trackerErr.message,
        );
      }
      lastBatchSyncAt = 0;
    }

    res.status(200).json({
      status: "success",
      message: "Freight shipment cancelled successfully.",
      data: {
        result,
        ...(linkedOrder ? { order: linkedOrder } : {}),
      },
    });
  } catch (error) {
    return next(
      new AppError(`ShipStation Freight Cancel Error: ${error.message}`, 502),
    );
  }
});

export const fetchFreightShipmentDocuments = catchAsync(
  async (req, res, next) => {
    const { freightShipmentId } = req.params;
    if (!freightShipmentId) {
      return next(new AppError("Freight shipment ID is required.", 400));
    }

    try {
      const response = await listFreightShipmentDocuments(
        freightShipmentId,
        req.query,
      );
      const documents = response?.documents || [];

      res.status(200).json({
        status: "success",
        results: Array.isArray(documents) ? documents.length : 0,
        data: response,
      });
    } catch (error) {
      return next(
        new AppError(
          `ShipStation Freight Documents Error: ${error.message}`,
          502,
        ),
      );
    }
  },
);

export const fetchFreightShipmentTracking = catchAsync(
  async (req, res, next) => {
    const { freightShipmentId } = req.params;
    if (!freightShipmentId) {
      return next(new AppError("Freight shipment ID is required.", 400));
    }

    try {
      const tracking = await getFreightShipmentTracking(freightShipmentId);
      res.status(200).json({
        status: "success",
        data: { tracking },
      });
    } catch (error) {
      return next(
        new AppError(
          `ShipStation Freight Tracking Error: ${error.message}`,
          502,
        ),
      );
    }
  },
);

export const fetchFreightTrackingByNumber = catchAsync(
  async (req, res, next) => {
    const {
      freight_provider_account_id,
      freightProviderAccountId,
      tracking_number,
      trackingNumber,
      carrier_code,
      carrierCode,
      scac,
      ...rest
    } = req.query || {};

    const resolvedAccountId = formatShipStationId(
      freight_provider_account_id || freightProviderAccountId || "",
    );
    const resolvedTracking = String(
      tracking_number || trackingNumber || "",
    ).trim();
    const resolvedScac = String(
      scac || carrier_code || carrierCode || "",
    ).trim();

    if (!resolvedAccountId || !resolvedTracking) {
      return next(
        new AppError(
          "freight_provider_account_id and tracking_number query parameters are required.",
          400,
        ),
      );
    }

    const params = {
      ...rest,
      freight_provider_account_id: resolvedAccountId,
      tracking_number: resolvedTracking,
      ...(resolvedScac ? { scac: resolvedScac } : {}),
    };

    try {
      const tracking = await getFreightTrackingByNumber(params);
      res.status(200).json({
        status: "success",
        data: { tracking },
      });
    } catch (error) {
      return next(
        new AppError(
          `ShipStation Freight Tracking Lookup Error: ${error.message}`,
          502,
        ),
      );
    }
  },
);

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
  const suppliedPalletFeeRate = round2(
    (Number(pallets) || 0) * (Number(config.suppliedPalletFeeRate) || 0),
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
      suppliedPalletFeeRate +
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
    suppliedPalletFeeRate,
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
      new AppError(
        "Cannot create more than 100 split shipments in a single request.",
        400,
      ),
    );
  }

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

  const splitTargetCobraItems = [];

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

  const newSsIds = Array.isArray(ssSplitResponse?.new_shipment_ids)
    ? ssSplitResponse.new_shipment_ids
    : [];

  const [refreshedParentSs, ...newLiveShipments] = await Promise.all([
    existingShipmentId
      ? getShipmentById(existingShipmentId).catch(() => null)
      : Promise.resolve(null),
    ...newSsIds.map((newId) => getShipmentById(newId).catch(() => null)),
  ]);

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
  parentOrder.shippingDetails.originalShippingCost = 0;
  parentOrder.shippingDetails.shippingSurcharge = 0;
  parentOrder.shippingDetails.shippingCost = 0;
  parentOrder.shippingDetails.totalBoxes = parentPkgMetrics.packages.length;
  parentOrder.shippingDetails.totalWeightOunces = parentPkgMetrics.totalWeightOunces;
  parentOrder.shippingDetails.manuallyAdjustedWeightOunces = 0;
  parentOrder.shippingDetails.packages = parentPkgMetrics.packages;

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
        originalShippingCost: 0,
        shippingSurcharge: 0,
        shippingCost: 0,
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

    try {
      await Shipment.create({
        order: childOrderDoc._id,
        division: divisionId,
        currentStatus: newSsId ? "Shipment Created" : "Pending",
        isShipmentCreated: Boolean(newSsId),
        isLabelPurchased: false,
        statusHistory: [
          {
            status: newSsId ? "Shipment Created" : "Shipment Created",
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

  try {
    const childRefs = createdChildOrders.map((c) => c.orderNumber).join(", ");
    const parentTracker = await Shipment.findOne({ order: parentOrder._id });
    if (parentTracker) {
      parentTracker.statusHistory.push({
        status: "Shipment Created",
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