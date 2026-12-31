import netSuiteService from "../services/netSuiteService.js";
import NetSuiteOrder from "../models/NetSuiteOrder.js";

// --- HELPERS: Order Resolution & Package Sublists ---
const normalizeRecordType = (rawType = "") => {
  const t = String(rawType).trim().toLowerCase();
  if (t === "salesorder" || t === "salesord") return "salesOrder";
  if (t === "transferorder" || t === "trnfrord") return "transferOrder";
  return null;
};

// Resolves a Sales Order or Transfer Order by numeric NetSuite internal ID OR tranId (e.g. SO12345 / TO12345)
const resolveOrderRecord = async (rawIdentifier, forceRefresh = false) => {
  const identifier = String(rawIdentifier || "").trim();
  if (!identifier) {
    const err = new Error("Order ID or tranId is required.");
    err.status = 400;
    throw err;
  }

  const isNumericId = /^\d+$/.test(identifier);
  const safeTranId = identifier.replace(/'/g, "''").toLowerCase();

  const sql = isNumericId
    ? `SELECT id, tranid, recordtype, BUILTIN.DF(shipmethod) AS shipmethod_name FROM transaction WHERE id = ${parseInt(identifier, 10)}`
    : `SELECT id, tranid, recordtype, BUILTIN.DF(shipmethod) AS shipmethod_name FROM transaction WHERE recordtype IN ('salesorder', 'transferorder') AND LOWER(tranid) = '${safeTranId}'`;

  const suiteQlData = await netSuiteService.querySuiteQL(sql, 1, 0, forceRefresh);

  if (!suiteQlData.items || suiteQlData.items.length === 0) {
    const err = new Error(`Order '${identifier}' not found in NetSuite.`);
    err.status = 404;
    throw err;
  }

  const nsTxn = suiteQlData.items[0];
  const restEndpointType = normalizeRecordType(nsTxn.recordtype);

  if (!restEndpointType) {
    const err = new Error(
      `Record ${nsTxn.id} is of type '${nsTxn.recordtype}', not a Sales Order or Transfer Order.`,
    );
    err.status = 400;
    throw err;
  }

  return {
    netSuiteOrderId: String(nsTxn.id),
    tranId: nsTxn.tranid,
    restEndpointType,
    shipMethodName: nsTxn.shipmethod_name || "",
  };
};

const normalizeTrackingPackages = ({
  trackingNumber,
  trackingNumbers,
  packages = [],
  totalWeightOunces = 0,
}) => {
  const totalWeightLbs = Math.max(Number(totalWeightOunces || 0) / 16, 0.1);
  const seen = new Set();

  if (Array.isArray(packages) && packages.some((p) => p.trackingNumber)) {
    return packages
      .filter((p) => {
        const tn = String(p?.trackingNumber || "").trim();
        if (!tn || seen.has(tn.toLowerCase())) return false;
        seen.add(tn.toLowerCase());
        return true;
      })
      .map((p, idx) => ({
        trackingNumber: String(p.trackingNumber).trim(),
        weightLbs: Number(
          Math.max(
            p.weightLbs || Number(p.weightInOunces || 0) / 16 || 0.1,
            0.1,
          ).toFixed(2),
        ),
        description: p.description || `Box ${idx + 1}`,
      }));
  }

  const rawTrackingList = Array.isArray(trackingNumbers)
    ? trackingNumbers
    : String(trackingNumber || "")
        .split(/[,;\n]+/)
        .map((t) => t.trim());

  const validTrackings = rawTrackingList.filter((tn) => {
    const clean = String(tn || "").trim();
    if (!clean || seen.has(clean.toLowerCase())) return false;
    seen.add(clean.toLowerCase());
    return true;
  });

  const perBoxWeight = Number(
    Math.max(totalWeightLbs / (validTrackings.length || 1), 0.1).toFixed(2),
  );

  return validTrackings.map((tn, idx) => ({
    trackingNumber: String(tn).trim(),
    weightLbs: perBoxWeight,
    description: `Box ${idx + 1}`,
  }));
};

const buildPackageSublist = (normalizedPackages, carrierSublist = "package") => {
  if (carrierSublist === "packageFedEx") {
    return {
      packageFedEx: {
        items: normalizedPackages.map((pkg, idx) => ({
          packageTrackingNumberFedEx: pkg.trackingNumber,
          packageWeightFedEx: pkg.weightLbs,
          reference1FedEx: pkg.description || `Box ${idx + 1}`,
        })),
      },
    };
  }

  if (carrierSublist === "packageUps") {
    return {
      packageUps: {
        items: normalizedPackages.map((pkg, idx) => ({
          packageTrackingNumberUps: pkg.trackingNumber,
          packageWeightUps: pkg.weightLbs,
          packageDescrUps: pkg.description || `Box ${idx + 1}`,
        })),
      },
    };
  }

  if (carrierSublist === "packageUsps") {
    return {
      packageUsps: {
        items: normalizedPackages.map((pkg, idx) => ({
          packageTrackingNumberUsps: pkg.trackingNumber,
          packageWeightUsps: pkg.weightLbs,
          packageDescrUsps: pkg.description || `Box ${idx + 1}`,
        })),
      },
    };
  }

  return {
    package: {
      items: normalizedPackages.map((pkg, idx) => ({
        packageTrackingNumber: pkg.trackingNumber,
        packageWeight: pkg.weightLbs,
        packageDescr: pkg.description || `Box ${idx + 1}`,
      })),
    },
  };
};

const detectCarrierSublist = (carrierHint = "") => {
  const hint = String(carrierHint).toLowerCase();
  if (hint.includes("fedex")) return "packageFedEx";
  if (hint.includes("ups")) return "packageUps";
  if (hint.includes("usps") || hint.includes("stamps")) return "packageUsps";
  return null;
};

// =====================================================================
// BACKGROUND SYNC & METADATA
// =====================================================================

// GET /api/netsuite/sync/sales-orders
export const syncAllOrdersBackground = async (req, res) => {
  try {
    const locationId = 415;
    const limit = 50;

    res.status(202).json({
      success: true,
      message:
        "NetSuite SuiteQL synchronization started in the background. You can safely navigate away.",
    });

    runBackgroundSync(locationId, limit).catch((err) => {
      console.error("Background Sync Failed:", err);
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

const runBackgroundSync = async (locationId, limit) => {
  let offset = 0;
  let hasMore = true;
  let totalSynced = 0;

  console.log(`[BACKGROUND] Starting SuiteQL sync for location ${locationId}...`);

  const sql = `
      SELECT 
          t.id, 
          t.tranid, 
          t.trandate, 
          t.foreigntotal, 
          t.custbody16, 
          BUILTIN.DF(t.status) AS status_name, 
          t.salesrep,
          BUILTIN.DF(t.salesrep) AS salesrep_name
      FROM transaction t
      WHERE t.type = 'SalesOrd' AND t.custbody16 = ${locationId}
      ORDER BY t.id DESC 
  `;

  while (hasMore) {
    const response = await netSuiteService.querySuiteQL(sql, limit, offset, true);
    const items = response.items || [];

    if (items.length === 0) {
      hasMore = false;
      break;
    }

    const bulkOps = items.map((nsOrder) => ({
      updateOne: {
        filter: { netSuiteId: String(nsOrder.id) },
        update: {
          $set: {
            orderNumber: nsOrder.tranid || nsOrder.id,
            netSuiteId: String(nsOrder.id),
            netSuiteRecordType: "salesOrder",
            totalAmount: Number(nsOrder.foreigntotal) || 0,
            netSuiteRawStatus: nsOrder.status_name || "",
          },
        },
        upsert: true,
      },
    }));

    if (bulkOps.length > 0) {
      const result = await NetSuiteOrder.bulkWrite(bulkOps);
      totalSynced += result.upsertedCount + result.modifiedCount;
      console.log(`[BACKGROUND] Saved batch. Total synced so far: ${totalSynced}`);
    }

    offset += limit;
    if (!response.hasMore || items.length < limit) {
      hasMore = false;
    }
  }

  console.log(`[BACKGROUND] SYNC COMPLETE. Total records safely stored: ${totalSynced}`);
};

// GET /api/netsuite/metadata/:recordType
export const getRecordMetadata = async (req, res) => {
  try {
    const recordType = req.params.recordType;
    const forceRefresh = req.query.refresh === "true";

    const schema = await netSuiteService.fetchMetadataCatalog(
      recordType,
      forceRefresh,
    );

    res.status(200).json({ success: true, data: schema });
  } catch (error) {
    res.status(error.status || 500).json({ success: false, error: error.message || error });
  }
};

// GET /api/netsuite/salesOrder/location/:locationId
export const getSalesOrdersByLocation = async (req, res) => {
  try {
    const locationId = parseInt(req.params.locationId, 10);
    if (isNaN(locationId)) {
      return res.status(400).json({ success: false, error: "Invalid Location ID." });
    }

    const limit = req.query.limit ? Math.min(Number(req.query.limit), 1000) : 50;
    const offset = req.query.offset ? Number(req.query.offset) : 0;
    const search = req.query.q ? req.query.q.trim() : "";
    const forceRefresh = req.query.refresh === "true";

    const locationAddresses = {
      586: "Brandywine Green LLC\r\nHainsport Whs - NJ\r\n1509 Rt 38\r\nUnit 4\r\nHainesport NJ 08036\r\nUnited States",
      415: "BW - CORP Address String Here",
    };

    const targetAddress = locationAddresses[locationId];
    if (!targetAddress) {
      return res.status(400).json({
        success: false,
        error: `No address mapped for ID ${locationId}.`,
      });
    }

    let q = `custbody_loc_header_address IS "${targetAddress}"`;
    if (search) {
      const safeSearch = search.replace(/"/g, '\\"');
      q += ` AND (tranId CONTAINING "${safeSearch}" OR memo CONTAINING "${safeSearch}")`;
    }

    const fields = [
      "tranId",
      "tranDate",
      "total",
      "memo",
      "email",
      "actualShipDate",
      "linkedTrackingNumbers",
      "custbody_pet_salesorder_type",
      "entity",
      "status",
      "shippingAddress",
      "salesRep",
      "custbody_loc_header_address",
    ].join(",");

    const data = await netSuiteService.request(
      "GET",
      "salesOrder",
      { limit, offset, q, fields },
      null,
      {},
      forceRefresh,
    );
    return res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(error.status || 500).json({ success: false, error: error.message || error });
  }
};

// =====================================================================
// SALES ORDER & TRANSFER ORDER CRUD
// =====================================================================

// GET /api/netsuite/orders
export const getAllOrders = async (req, res) => {
  try {
    const limit = req.query.limit ? Math.min(Number(req.query.limit), 1000) : 50;
    const offset = req.query.offset ? Number(req.query.offset) : 0;
    const search = req.query.q ? req.query.q.trim() : "";
    const forceRefresh = req.query.refresh === "true";
    const locationId = req.query.locationId ? parseInt(req.query.locationId, 10) : 586;

    let whereClause = `t.recordtype IN ('salesorder', 'transferorder') AND tl.mainline = 'T' AND tl.location = ${locationId}`;

    if (search) {
      const safeSearch = search.replace(/'/g, "''").toLowerCase();
      whereClause += ` AND (LOWER(t.tranid) LIKE '%${safeSearch}%' OR LOWER(BUILTIN.DF(t.entity)) LIKE '%${safeSearch}%')`;
    }

    const sql = `
      SELECT 
          t.id, 
          t.tranid, 
          t.createddate,
          t.recordtype,
          t.type,
          t.email,
          t.actualshipdate,
          t.linkedtrackingnumberlist,
          t.entity,
          BUILTIN.DF(t.entity) AS entity_name,
          t.status,
          BUILTIN.DF(t.status) AS status_name,
          t.externalid,
          tl.location,
          t.employee,
          BUILTIN.DF(t.employee) AS ref_name
      FROM 
          transaction t
      INNER JOIN 
          transactionLine tl ON tl.transaction = t.id
      WHERE 
          ${whereClause}
      ORDER BY 
          t.id DESC
    `;

    const suiteQlData = await netSuiteService.querySuiteQL(
      sql,
      limit,
      offset,
      forceRefresh,
    );

    return res.status(200).json({
      success: true,
      data: {
        ...suiteQlData,
        items: suiteQlData.items || [],
      },
    });
  } catch (error) {
    res.status(error.status || 500).json({ success: false, error: error.message || error });
  }
};

// POST /api/netsuite/orders
export const createOrder = async (req, res) => {
  try {
    const { recordType, ...orderPayload } = req.body || {};
    const restEndpointType = normalizeRecordType(recordType);

    if (!restEndpointType) {
      return res.status(400).json({
        success: false,
        error: "Valid 'recordType' is required ('salesOrder' or 'transferOrder').",
      });
    }

    if (!orderPayload || Object.keys(orderPayload).length === 0) {
      return res.status(400).json({
        success: false,
        error: "Order payload cannot be empty.",
      });
    }

    const created = await netSuiteService.request(
      "POST",
      restEndpointType,
      {},
      orderPayload,
    );

    return res.status(201).json({
      success: true,
      message: `${restEndpointType} created successfully in NetSuite.`,
      data: created,
      __recordType: restEndpointType,
    });
  } catch (error) {
    const statusCode = error.status || error.response?.status || 500;
    return res.status(statusCode).json({
      success: false,
      error: error.response?.data || error.message || error,
    });
  }
};

// GET /api/netsuite/orders/:id
export const getOrderById = async (req, res) => {
  try {
    const queryParams = { ...req.query };
    const forceRefresh = queryParams.refresh === "true";
    delete queryParams.refresh;
    if (queryParams.expandSubResources === undefined) {
      queryParams.expandSubResources = "true";
    }

    const { netSuiteOrderId, restEndpointType } = await resolveOrderRecord(
      req.params.id,
      forceRefresh,
    );

    const data = await netSuiteService.request(
      "GET",
      `${restEndpointType}/${netSuiteOrderId}`,
      queryParams,
      null,
      {},
      forceRefresh,
    );

    res.status(200).json({ success: true, data, __recordType: restEndpointType });
  } catch (error) {
    const statusCode = error.status || error.response?.status || 500;
    res.status(statusCode).json({ success: false, error: error.message || error });
  }
};

// PATCH /api/netsuite/orders/:id
export const updateOrderById = async (req, res) => {
  try {
    if (!req.body || Object.keys(req.body).length === 0) {
      return res
        .status(400)
        .json({ success: false, error: "Update payload cannot be empty." });
    }

    const queryParams = { ...req.query };
    delete queryParams.refresh;

    const { netSuiteOrderId, restEndpointType } = await resolveOrderRecord(
      req.params.id,
      false,
    );

    const data = await netSuiteService.request(
      "PATCH",
      `${restEndpointType}/${netSuiteOrderId}`,
      queryParams,
      req.body,
    );

    return res.status(200).json({
      success: true,
      message: `${restEndpointType} ${netSuiteOrderId} updated successfully.`,
      data: data || null,
      __recordType: restEndpointType,
    });
  } catch (error) {
    const statusCode = error.status || error.response?.status || 500;
    return res.status(statusCode).json({
      success: false,
      error: error.response?.data || error.message || error,
    });
  }
};

// DELETE /api/netsuite/orders/:id
export const deleteOrderById = async (req, res) => {
  try {
    const { netSuiteOrderId, tranId, restEndpointType } = await resolveOrderRecord(
      req.params.id,
      true,
    );

    await netSuiteService.request(
      "DELETE",
      `${restEndpointType}/${netSuiteOrderId}`,
    );

    // Mark local shadow record as Cancelled if present in MongoDB
    await NetSuiteOrder.findOneAndUpdate(
      { netSuiteId: netSuiteOrderId },
      { $set: { status: "Cancelled", cancelledAt: new Date() } },
    ).catch(() => {});

    return res.status(200).json({
      success: true,
      message: `${restEndpointType} ${tranId || netSuiteOrderId} deleted from NetSuite.`,
      data: { netSuiteOrderId, tranId, recordType: restEndpointType },
    });
  } catch (error) {
    const statusCode = error.status || error.response?.status || 500;
    return res.status(statusCode).json({
      success: false,
      error: error.response?.data || error.message || error,
    });
  }
};

// =====================================================================
// ITEM FULFILLMENT CRUD (SALES ORDER & TRANSFER ORDER)
// =====================================================================

// Reusable core service used by both POST /api/netsuite/orders/:id/fulfill
// and shipStationController.js (generateOrderLabel)
export const executeNetSuiteOrderFulfillment = async (
  rawIdentifier,
  {
    trackingNumber,
    trackingNumbers,
    packages = [],
    totalWeightOunces = 0,
    shipDate, // Optional YYYY-MM-DD
    shipStatus = "C", // A = Picked, B = Packed, C = Shipped
    memo,
    carrierType = "",
    locationId = 586,
    items, // Optional: omit to fulfill all open lines
  } = {},
) => {
  const normalizedPackages = normalizeTrackingPackages({
    trackingNumber,
    trackingNumbers,
    packages,
    totalWeightOunces,
  });

  if (normalizedPackages.length === 0) {
    const err = new Error(
      "At least one tracking number is required to fulfill the order.",
    );
    err.status = 400;
    throw err;
  }

  const { netSuiteOrderId, tranId, restEndpointType, shipMethodName } =
    await resolveOrderRecord(rawIdentifier, true);

  const isTransferOrder = restEndpointType === "transferOrder";

  const normalizedShipStatus = ["A", "B", "C"].includes(
    String(shipStatus).toUpperCase(),
  )
    ? String(shipStatus).toUpperCase()
    : "C";

  // Note: shippingCost is intentionally omitted so NetSuite's shipping cost is not modified
  const basePayload = {
    shipStatus: { id: normalizedShipStatus },
    ...(shipDate ? { tranDate: shipDate } : {}),
    ...(memo ? { memo } : {}),
  };

  // Fetch both live REST order lines and SuiteQL transactionLine rows (exact SKU + TO outbound line IDs)
  let liveOrderLines = [];
  let suiteQlLines = [];

  try {
    const [liveOrder, lineRows] = await Promise.all([
      netSuiteService.request(
        "GET",
        `${restEndpointType}/${netSuiteOrderId}`,
        { expandSubResources: "true" },
        null,
        {},
        true,
      ),
      netSuiteService
        .querySuiteQL(
          `SELECT tl.id AS line_id, tl.item AS item_id, i.itemid AS sku, tl.quantity, tl.quantityshiprecv, tl.location
           FROM transactionLine tl
           INNER JOIN item i ON i.id = tl.item
           WHERE tl.transaction = ${parseInt(netSuiteOrderId, 10)}
             AND tl.item IS NOT NULL
             AND tl.mainline = 'F'
           ORDER BY tl.id ASC`,
          500,
          0,
          true,
        )
        .catch(() => ({ items: [] })),
    ]);

    liveOrderLines = Array.isArray(liveOrder?.item?.items)
      ? liveOrder.item.items
      : [];
    suiteQlLines = Array.isArray(lineRows?.items) ? lineRows.items : [];
  } catch {
    liveOrderLines = [];
    suiteQlLines = [];
  }

  const normalizeKey = (val) => String(val || "").trim().toLowerCase();

  const skuByItemId = new Map();
  suiteQlLines.forEach((row) => {
    if (row?.item_id && row?.sku) {
      skuByItemId.set(String(row.item_id).trim(), String(row.sku).trim());
    }
  });

  const extractSku = (itemId, refName = "") => {
    const cleanId = String(itemId || "").trim();
    if (cleanId && skuByItemId.has(cleanId)) return skuByItemId.get(cleanId);
    const cleanRef = String(refName || "").trim();
    if (cleanRef.includes(" : ")) return cleanRef.split(" : ").pop().trim();
    return cleanRef;
  };

  // Build canonical fulfillment lines with the EXACT `orderLine` NetSuite's static item sublist expects
  let normalizedNsLines = [];

  if (isTransferOrder) {
    // On Transfer Orders, outbound fulfillment lines in transactionLine have quantity < 0
    // and their tl.id is the exact orderLine required by !transform/itemFulfillment
    const outboundToLines = suiteQlLines.filter(
      (row) => Number(row.quantity) < 0 && Number.isFinite(Number(row.line_id)),
    );

    if (outboundToLines.length > 0) {
      normalizedNsLines = outboundToLines.map((row) => {
        const fulfillmentOrderLine = Number(row.line_id);
        const orderedQty = Math.abs(Number(row.quantity) || 0);
        const fulfilledQty = Math.abs(Number(row.quantityshiprecv) || 0);
        return {
          fulfillmentOrderLine,
          sourceLine: fulfillmentOrderLine - 1,
          itemId: String(row.item_id || "").trim(),
          sku: String(row.sku || "").trim(),
          refName: String(row.sku || "").trim(),
          orderedQty,
          fulfilledQty,
          remainingOpen: Math.max(0, orderedQty - fulfilledQty),
          locationId: row.location ? Number(row.location) : null,
        };
      });
    } else {
      // Fallback if SuiteQL returned no outbound rows: TO fulfillment orderLine is REST line + 1
      normalizedNsLines = liveOrderLines
        .filter((nsLine) => Number.isFinite(Number(nsLine.line)))
        .map((nsLine) => {
          const sourceLine = Number(nsLine.line);
          const itemId = nsLine.item?.id ? String(nsLine.item.id).trim() : "";
          const orderedQty = Number(nsLine.quantity) || 0;
          const fulfilledQty = Number(nsLine.quantityFulfilled) || 0;
          return {
            fulfillmentOrderLine: sourceLine + 1,
            sourceLine,
            itemId,
            sku: extractSku(itemId, nsLine.item?.refName),
            refName: String(nsLine.item?.refName || "").trim(),
            orderedQty,
            fulfilledQty,
            remainingOpen: Math.max(0, orderedQty - fulfilledQty),
            locationId: nsLine.location?.id ? Number(nsLine.location.id) : null,
          };
        });
    }
  } else {
    // Sales Orders: REST line number matches fulfillment orderLine directly
    normalizedNsLines = liveOrderLines
      .filter((nsLine) => Number.isFinite(Number(nsLine.line)))
      .map((nsLine) => {
        const lineNum = Number(nsLine.line);
        const itemId = nsLine.item?.id ? String(nsLine.item.id).trim() : "";
        const orderedQty = Number(nsLine.quantity) || 0;
        const fulfilledQty = Number(nsLine.quantityFulfilled) || 0;
        return {
          fulfillmentOrderLine: lineNum,
          sourceLine: lineNum,
          itemId,
          sku: extractSku(itemId, nsLine.item?.refName),
          refName: String(nsLine.item?.refName || "").trim(),
          orderedQty,
          fulfilledQty,
          remainingOpen: Math.max(0, orderedQty - fulfilledQty),
          locationId: nsLine.location?.id ? Number(nsLine.location.id) : null,
        };
      });
  }

  let fulfilledItemsSummary = [];

  if (
    Array.isArray(items) &&
    items.length > 0 &&
    normalizedNsLines.length > 0
  ) {
    const byFulfillmentLine = new Map();
    const bySourceLine = new Map();
    const byItemId = new Map();
    const bySku = new Map();

    const registerSkuKey = (key, entry) => {
      const norm = normalizeKey(key);
      if (!norm) return;
      if (!bySku.has(norm)) bySku.set(norm, []);
      if (!bySku.get(norm).includes(entry)) bySku.get(norm).push(entry);
    };

    normalizedNsLines.forEach((entry) => {
      byFulfillmentLine.set(entry.fulfillmentOrderLine, entry);
      bySourceLine.set(entry.sourceLine, entry);

      if (entry.itemId) {
        if (!byItemId.has(entry.itemId)) byItemId.set(entry.itemId, []);
        byItemId.get(entry.itemId).push(entry);
      }

      registerSkuKey(entry.sku, entry);
      registerSkuKey(entry.refName, entry);
    });

    const resolvedByOrderLine = new Map();
    const usedLines = new Set();

    const pickUnused = (candidates = []) =>
      candidates.find(
        (c) => !usedLines.has(c.fulfillmentOrderLine) && c.remainingOpen > 0,
      ) ||
      candidates.find((c) => !usedLines.has(c.fulfillmentOrderLine)) ||
      candidates[0] ||
      null;

    items.forEach((reqLine) => {
      let matched = null;

      // 1. Match by NetSuite Item ID (most reliable across Sales & Transfer Orders)
      if (reqLine.netSuiteItemId) {
        matched = pickUnused(
          byItemId.get(String(reqLine.netSuiteItemId).trim()),
        );
      }

      // 2. Match by SKU (corporateSku -> transferSku -> sku)
      if (!matched) {
        const skuCandidates = [
          reqLine.corporateSku,
          reqLine.transferSku,
          reqLine.sku,
        ].filter(Boolean);

        for (const candidateSku of skuCandidates) {
          const hit = pickUnused(bySku.get(normalizeKey(candidateSku)));
          if (hit) {
            matched = hit;
            break;
          }
        }
      }

      // 3. Match by orderLine (handles both TO source line e.g. 1 and fulfillment line e.g. 2)
      if (
        !matched &&
        reqLine.orderLine !== undefined &&
        reqLine.orderLine !== null
      ) {
        const reqNum = Number(reqLine.orderLine);
        matched =
          bySourceLine.get(reqNum) || byFulfillmentLine.get(reqNum) || null;
      }

      // Never pass an unverified orderLine to NetSuite's static item sublist
      if (!matched) return;

      const resolvedOrderLine = matched.fulfillmentOrderLine;
      usedLines.add(resolvedOrderLine);

      const requestedQty = Number(reqLine.quantity) || 0;
      const finalQty =
        matched.orderedQty > 0
          ? Math.min(requestedQty, matched.remainingOpen)
          : requestedQty;

      const receive = reqLine.itemReceive !== false && finalQty > 0;
      const lineLocationId =
        reqLine.locationId || matched.locationId || locationId;

      resolvedByOrderLine.set(resolvedOrderLine, {
        orderLine: resolvedOrderLine,
        itemReceive: receive,
        ...(receive
          ? {
              quantity: finalQty,
              ...(!isTransferOrder && lineLocationId
                ? { location: { id: String(lineLocationId) } }
                : {}),
            }
          : {}),
      });

      if (receive) {
        fulfilledItemsSummary.push({
          orderLine: resolvedOrderLine,
          netSuiteItemId:
            matched.itemId || String(reqLine.netSuiteItemId || ""),
          sku:
            matched.sku ||
            reqLine.corporateSku ||
            reqLine.transferSku ||
            reqLine.sku ||
            "",
          quantity: finalQty,
        });
      }
    });

    const receivingCount = Array.from(resolvedByOrderLine.values()).filter(
      (l) => l.itemReceive === true,
    ).length;

    if (receivingCount === 0) {
      const err = new Error(
        `No open NetSuite lines on ${tranId} matched the order items (checked netSuiteItemId, SKU, and orderLine).`,
      );
      err.status = 400;
      throw err;
    }

    // Explicitly mark remaining open lines on the static sublist as itemReceive: false
    normalizedNsLines.forEach((entry) => {
      if (resolvedByOrderLine.has(entry.fulfillmentOrderLine)) return;
      if (entry.remainingOpen > 0) {
        resolvedByOrderLine.set(entry.fulfillmentOrderLine, {
          orderLine: entry.fulfillmentOrderLine,
          itemReceive: false,
        });
      }
    });

    basePayload.item = { items: Array.from(resolvedByOrderLine.values()) };
  } else if (normalizedNsLines.length > 0) {
    fulfilledItemsSummary = normalizedNsLines
      .filter((entry) => entry.remainingOpen > 0)
      .map((entry) => ({
        orderLine: entry.fulfillmentOrderLine,
        netSuiteItemId: entry.itemId,
        sku: entry.sku,
        quantity: entry.remainingOpen,
      }));
  }

  const baseTransformParams =
    !isTransferOrder && locationId
      ? { init: `inventorylocation:${locationId}` }
      : {};

  const transformEndpoint = `${restEndpointType}/${netSuiteOrderId}/!transform/itemFulfillment`;

  let fulfillmentResponse;
  try {
    // replace: "package" removes NetSuite's auto-generated blank tracking row
    const payload = {
      ...basePayload,
      ...buildPackageSublist(normalizedPackages, "package"),
    };

    fulfillmentResponse = await netSuiteService.request(
      "POST",
      transformEndpoint,
      { ...baseTransformParams, replace: "package" },
      payload,
    );
  } catch (firstError) {
    const errDetail = JSON.stringify(
      firstError.response?.data || firstError.message || "",
    );
    const fallbackSublist = detectCarrierSublist(carrierType || shipMethodName);

    if (
      fallbackSublist &&
      (errDetail.includes("Unknown field name 'package'") ||
        errDetail.includes("NONEXISTENT_FIELD"))
    ) {
      const retryPayload = {
        ...basePayload,
        ...buildPackageSublist(normalizedPackages, fallbackSublist),
      };

      fulfillmentResponse = await netSuiteService.request(
        "POST",
        transformEndpoint,
        { ...baseTransformParams, replace: fallbackSublist },
        retryPayload,
      );
    } else {
      throw firstError;
    }
  }

  const createdFulfillmentId = fulfillmentResponse?.id
    ? String(fulfillmentResponse.id)
    : null;
  const trackingList = normalizedPackages.map((p) => p.trackingNumber);

  // Sync fulfillment metadata back to local NetSuiteOrder if it exists (shippingCost untouched)
  if (createdFulfillmentId) {
    const cobraStatus = normalizedShipStatus === "C" ? "Shipped" : "Picked";
    await NetSuiteOrder.findOneAndUpdate(
      { netSuiteId: netSuiteOrderId },
      {
        $set: {
          status: cobraStatus,
          latestFulfillmentId: createdFulfillmentId,
          "shippingDetails.trackingNumber": trackingList.join(", "),
          ...(normalizedShipStatus === "C"
            ? { shippedAt: shipDate ? new Date(shipDate) : new Date() }
            : {}),
        },
        $push: {
          itemFulfillments: {
            fulfillmentId: createdFulfillmentId,
            shipStatus: normalizedShipStatus,
            trackingNumbers: trackingList,
            items: fulfilledItemsSummary,
            shipDate: shipDate ? new Date(shipDate) : new Date(),
            memo: memo || "",
          },
        },
      },
    ).catch(() => {});
  }

  return {
    netSuiteOrderId,
    tranId,
    recordType: restEndpointType,
    fulfillmentId: createdFulfillmentId,
    shipStatus: normalizedShipStatus,
    trackingNumbers: trackingList,
    fulfilledItems: fulfilledItemsSummary,
    fulfillment: fulfillmentResponse || null,
  };
};

// POST /api/netsuite/orders/:id/fulfill
export const fulfillOrderById = async (req, res) => {
  try {
    const result = await executeNetSuiteOrderFulfillment(
      req.params.id,
      req.body || {},
    );

    return res.status(201).json({
      success: true,
      message: `${result.recordType} ${result.tranId} fulfilled in NetSuite (Fulfillment ID: ${result.fulfillmentId || "created"}) with ${result.trackingNumbers.length} tracking number(s).`,
      data: result,
    });
  } catch (error) {
    const statusCode = error.status || error.response?.status || 500;
    return res.status(statusCode).json({
      success: false,
      error: error.response?.data || error.message || error,
    });
  }
};

// GET /api/netsuite/orders/:id/fulfillments
export const getOrderFulfillments = async (req, res) => {
  try {
    const forceRefresh = req.query.refresh === "true";
    const { netSuiteOrderId, tranId, restEndpointType } =
      await resolveOrderRecord(req.params.id, forceRefresh);

    const sql = `
      SELECT DISTINCT
          f.id,
          f.tranid,
          f.trandate,
          f.createddate,
          f.status,
          BUILTIN.DF(f.status) AS status_name,
          f.memo,
          f.linkedtrackingnumberlist
      FROM transaction f
      INNER JOIN NextTransactionLink ntl ON ntl.nextdoc = f.id
      WHERE ntl.previousdoc = ${parseInt(netSuiteOrderId, 10)}
        AND f.type = 'ItemShip'
      ORDER BY f.id DESC
    `;

    const suiteQlData = await netSuiteService.querySuiteQL(
      sql,
      100,
      0,
      forceRefresh,
    );

    return res.status(200).json({
      success: true,
      data: {
        netSuiteOrderId,
        tranId,
        recordType: restEndpointType,
        fulfillments: suiteQlData.items || [],
      },
    });
  } catch (error) {
    const statusCode = error.status || error.response?.status || 500;
    return res.status(statusCode).json({
      success: false,
      error: error.response?.data || error.message || error,
    });
  }
};

// GET /api/netsuite/fulfillments/:fulfillmentId
export const getFulfillmentById = async (req, res) => {
  try {
    const fulfillmentId = String(req.params.fulfillmentId || "").trim();
    if (!/^\d+$/.test(fulfillmentId)) {
      return res
        .status(400)
        .json({ success: false, error: "Invalid NetSuite Fulfillment ID." });
    }

    const queryParams = { ...req.query };
    const forceRefresh = queryParams.refresh === "true";
    delete queryParams.refresh;
    if (queryParams.expandSubResources === undefined) {
      queryParams.expandSubResources = "true";
    }

    const data = await netSuiteService.request(
      "GET",
      `itemFulfillment/${fulfillmentId}`,
      queryParams,
      null,
      {},
      forceRefresh,
    );

    return res.status(200).json({ success: true, data });
  } catch (error) {
    const statusCode = error.status || error.response?.status || 500;
    return res.status(statusCode).json({
      success: false,
      error: error.response?.data || error.message || error,
    });
  }
};

// PATCH /api/netsuite/fulfillments/:fulfillmentId
export const updateFulfillmentById = async (req, res) => {
  try {
    const fulfillmentId = String(req.params.fulfillmentId || "").trim();
    if (!/^\d+$/.test(fulfillmentId)) {
      return res
        .status(400)
        .json({ success: false, error: "Invalid NetSuite Fulfillment ID." });
    }

    const {
      shipStatus,
      shipDate,
      memo,
      trackingNumber,
      trackingNumbers,
      packages,
      totalWeightOunces,
      carrierType = "",
      ...rawRest
    } = req.body || {};

    const basePayload = {
      ...rawRest,
      ...(shipStatus ? { shipStatus: { id: String(shipStatus).toUpperCase() } } : {}),
      ...(shipDate ? { tranDate: shipDate } : {}),
      ...(memo !== undefined ? { memo } : {}),
    };

    const normalizedPackages = normalizeTrackingPackages({
      trackingNumber,
      trackingNumbers,
      packages,
      totalWeightOunces,
    });

    const queryParams = { ...req.query };
    delete queryParams.refresh;

    let responseData;
    if (normalizedPackages.length > 0) {
      const replaceParams = { replace: "package", ...queryParams };
      try {
        responseData = await netSuiteService.request(
          "PATCH",
          `itemFulfillment/${fulfillmentId}`,
          replaceParams,
          {
            ...basePayload,
            ...buildPackageSublist(normalizedPackages, "package"),
          },
        );
      } catch (firstError) {
        const errDetail = JSON.stringify(
          firstError.response?.data || firstError.message || "",
        );
        const fallbackSublist = detectCarrierSublist(carrierType);

        if (
          fallbackSublist &&
          (errDetail.includes("Unknown field name 'package'") ||
            errDetail.includes("NONEXISTENT_FIELD"))
        ) {
          responseData = await netSuiteService.request(
            "PATCH",
            `itemFulfillment/${fulfillmentId}`,
            { ...queryParams, replace: fallbackSublist },
            {
              ...basePayload,
              ...buildPackageSublist(normalizedPackages, fallbackSublist),
            },
          );
        } else {
          throw firstError;
        }
      }
    } else {
      if (Object.keys(basePayload).length === 0) {
        return res
          .status(400)
          .json({ success: false, error: "Update payload cannot be empty." });
      }
      responseData = await netSuiteService.request(
        "PATCH",
        `itemFulfillment/${fulfillmentId}`,
        queryParams,
        basePayload,
      );
    }

    return res.status(200).json({
      success: true,
      message: `Item Fulfillment ${fulfillmentId} updated successfully in NetSuite.`,
      data: responseData || { id: fulfillmentId },
    });
  } catch (error) {
    const statusCode = error.status || error.response?.status || 500;
    return res.status(statusCode).json({
      success: false,
      error: error.response?.data || error.message || error,
    });
  }
};

// DELETE /api/netsuite/fulfillments/:fulfillmentId
export const deleteFulfillmentById = async (req, res) => {
  try {
    const fulfillmentId = String(req.params.fulfillmentId || "").trim();
    if (!/^\d+$/.test(fulfillmentId)) {
      return res
        .status(400)
        .json({ success: false, error: "Invalid NetSuite Fulfillment ID." });
    }

    await netSuiteService.request("DELETE", `itemFulfillment/${fulfillmentId}`);

    // Remove fulfillment reference from any matching local NetSuiteOrder
    await NetSuiteOrder.updateMany(
      {
        $or: [
          { latestFulfillmentId: fulfillmentId },
          { "itemFulfillments.fulfillmentId": fulfillmentId },
        ],
      },
      {
        $pull: { itemFulfillments: { fulfillmentId } },
        $set: { latestFulfillmentId: null },
      },
    ).catch(() => {});

    return res.status(200).json({
      success: true,
      message: `Item Fulfillment ${fulfillmentId} deleted from NetSuite.`,
      data: { fulfillmentId },
    });
  } catch (error) {
    const statusCode = error.status || error.response?.status || 500;
    return res.status(statusCode).json({
      success: false,
      error: error.response?.data || error.message || error,
    });
  }
};

// =====================================================================
// GENERIC REST RECORD CRUD
// =====================================================================

// GET /api/netsuite/:recordType
export const getAllRecords = async (req, res) => {
  try {
    const recordType = req.params.recordType;
    const limit = req.query.limit ? Math.min(Number(req.query.limit), 1000) : 50;
    const offset = req.query.offset ? Number(req.query.offset) : 0;
    const search = req.query.q ? req.query.q.trim() : "";
    const forceRefresh = req.query.refresh === "true";

    const queryParams = { limit, offset };
    if (search) queryParams.q = search;

    const data = await netSuiteService.request(
      "GET",
      recordType,
      queryParams,
      null,
      {},
      forceRefresh,
    );

    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(error.status || 500).json({ success: false, error: error.message || error });
  }
};

// GET /api/netsuite/:recordType/:id
export const getRecordById = async (req, res) => {
  try {
    const queryParams = { ...req.query };
    const forceRefresh = queryParams.refresh === "true";
    delete queryParams.refresh;

    if (queryParams.expandSubResources === undefined) {
      queryParams.expandSubResources = "true";
    }

    const data = await netSuiteService.request(
      "GET",
      `${req.params.recordType}/${req.params.id}`,
      queryParams,
      null,
      {},
      forceRefresh,
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(error.status || 500).json({ success: false, error: error.message || error });
  }
};

// POST /api/netsuite/:recordType
export const createRecord = async (req, res) => {
  try {
    const data = await netSuiteService.request(
      "POST",
      req.params.recordType,
      {},
      req.body,
    );
    res.status(201).json({ success: true, data });
  } catch (error) {
    res.status(error.status || 500).json({ success: false, error: error.message || error });
  }
};

// PATCH /api/netsuite/:recordType/:id
export const updateRecord = async (req, res) => {
  try {
    const data = await netSuiteService.request(
      "PATCH",
      `${req.params.recordType}/${req.params.id}`,
      {},
      req.body,
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(error.status || 500).json({ success: false, error: error.message || error });
  }
};

// DELETE /api/netsuite/:recordType/:id
export const deleteRecord = async (req, res) => {
  try {
    await netSuiteService.request(
      "DELETE",
      `${req.params.recordType}/${req.params.id}`,
    );
    res.status(204).send();
  } catch (error) {
    res.status(error.status || 500).json({ success: false, error: error.message || error });
  }
};