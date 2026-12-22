import React, { useState, useEffect, useMemo } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useDispatch, useSelector, useStore } from "react-redux";
import { toast } from "sonner";
import {
  ArrowLeftRight,
  Package,
  MapPin,
  Weight,
  Ruler,
  Box,
  ExternalLink,
  Tag,
} from "lucide-react";

// slices
import {
  fetchNetSuiteRecordById,
  clearSelectedRecord,
  invalidateNetSuiteCache,
} from "../store/slices/netSuiteSlice";
import {
  createOrder,
  updateOrder,
  fetchOrders,
} from "../store/slices/orderSlice";
import {
  fetchInventory,
  fetchInventoryByLookup,
} from "../store/slices/inventorySlice";
import { fetchProcessingChargesByCustomer } from "../store/slices/processingChargeSlice";
import {
  fetchCarriers,
  fetchFreightProviders,
} from "../store/slices/carrierSlice";

// Native COBRA Panels
import OrderHeaderActions from "../components/order-details/OrderHeaderActions";
import OrderInfoPanel from "../components/order-details/OrderInfoPanel";
import OrderStatusPanel from "../components/order-details/OrderStatusPanel";
import ShippingPanel from "../components/order-details/ShippingPanel";
import AddressPanel from "../components/order-details/AddressPanel";
import NotesAndFeesPanel from "../components/order-details/NotesAndFeesPanel";
import ManifestPanel from "../components/order-details/ManifestPanel";
import InvoicePanel from "../components/order-details/InvoicePanel";
import LifecycleTimestampsPanel, {
  formatDisplayDateTime,
} from "../components/division-detail/LifecycleTimestampsPanel";

// Extracted NetSuite Modules
import NetSuiteOrderLoader from "../components/netsuite/NetSuiteOrderLoader";
import NetSuiteOrderMetadataBar from "../components/netsuite/NetSuiteOrderMetadataBar";
import { generateNetSuitePickPackPdf } from "../components/netsuite/netSuitePdfGenerator";
import {
  GATEWAY_CUSTOMER_ID,
  GATEWAY_DIVISION_ID,
  createInitialPackage,
  isTransferRecord,
  isInternationalCountry,
  mapNetSuiteRecordToState,
  calculateProcessingFees,
  buildMockCurrentOrder,
  buildCobraCreationPayload,
} from "../components/netsuite/netSuiteOrderUtils";

const VALID_COBRA_STATUSES = [
  "New",
  "Pending",
  "Picked",
  "Shipped",
  "Hold",
  "Cancelled",
  "Delivered",
  "Billed",
];

const formatLocationsLabel = (inv) => {
  if (Array.isArray(inv?.locations) && inv.locations.length > 0) {
    const names = inv.locations
      .map((loc) =>
        typeof loc === "object"
          ? loc.designation || loc.name || ""
          : String(loc),
      )
      .filter(Boolean);
    if (names.length > 0) return names.join(", ");
  }
  return inv?.locationString || "Unassigned";
};

export default function NetSuiteOrderDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const store = useStore();

  // --- STORE CONNECTIONS ---
  const { items: inventoryData = [], status: inventoryStatus } = useSelector(
    (state) => state.inventory || {},
  );
  const { items: customerCharges = [] } = useSelector(
    (state) => state.processingCharges || {},
  );
  const {
    items: carriersData = [],
    freightProviders: freightProvidersData = [],
  } = useSelector((state) => state.carriers || {});

  // --- STAGED LOCAL STATE ---
  const [loadedRecord, setLoadedRecord] = useState(null);
  const [mappedRecordId, setMappedRecordId] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [reloadCount, setReloadCount] = useState(0);

  const [orderStatus, setOrderStatus] = useState("New");
  const [shipping, setShipping] = useState({
    carrierId: "",
    carrierType: "",
    serviceCode: "",
    trackingNumber: "",
    shippingCost: 0,
  });
  const [address, setAddress] = useState({
    name: "",
    companyName: "",
    email: "",
    phone: "",
    street: "",
    line2: "",
    city: "",
    state: "",
    zip: "",
    country: "US",
  });
  const [items, setItems] = useState([]);
  const [notes, setNotes] = useState("");
  const [cartoonsCount, setCartoonsCount] = useState(0);
  const [palletsCount, setPalletsCount] = useState(0);
  const [isRushOrder, setIsRushOrder] = useState(false);
  const [packages, setPackages] = useState(() => [createInitialPackage()]);
  const [isProcessing, setIsProcessing] = useState(false);

  // --- Lifecycle Timestamp States ---
  const [shipmentCreatedAt, setShipmentCreatedAt] = useState("");
  const [shippedAt, setShippedAt] = useState("");
  const [deliveredAt, setDeliveredAt] = useState("");
  const [cancelledAt, setCancelledAt] = useState("");

  const isMappedForCurrentId =
    Boolean(id) &&
    String(mappedRecordId) === String(id) &&
    Boolean(loadedRecord);

  // --- SINGLE COORDINATED PARALLEL FETCH (ALWAYS FRESH) + COBRA SKU & TRANSFER SKU MAP ---
  useEffect(() => {
    if (!id) return;
    let isCancelled = false;

    const loadOrderAndDependencies = async () => {
      setLoadError(null);
      setMappedRecordId(null);
      setShipmentCreatedAt("");
      setShippedAt("");
      setDeliveredAt("");
      setCancelledAt("");

      let fetchedRecord = null;

      await Promise.allSettled([
        dispatch(
          fetchNetSuiteRecordById({
            recordType: "orders",
            id,
            forceRefresh: true,
          }),
        )
          .unwrap()
          .then((res) => {
            fetchedRecord = res?.data || res?.record || res;
          }),
        dispatch(fetchInventory()).unwrap(),
        dispatch(
          fetchProcessingChargesByCustomer(GATEWAY_CUSTOMER_ID),
        ).unwrap(),
        dispatch(fetchCarriers(GATEWAY_DIVISION_ID)).unwrap(),
        dispatch(fetchFreightProviders()).unwrap(),
      ]);

      if (isCancelled) return;

      const latestState = store.getState();
      const freshRecord =
        fetchedRecord ||
        latestState.netsuite?.selectedRecord ||
        latestState.netsuite?.recordDetailsCache?.[`orders:${id}`] ||
        null;

      const recordMatchesId =
        Boolean(freshRecord) &&
        (!freshRecord.id || String(freshRecord.id) === String(id));

      if (!recordMatchesId) {
        const errMsg =
          typeof latestState.netsuite?.error === "string"
            ? latestState.netsuite.error
            : "Could not retrieve the order record from NetSuite.";
        setLoadError(errMsg);
        return;
      }

      const inventoryList = latestState.inventory?.items || [];
      const isFreshTransfer = isTransferRecord(freshRecord);

      const mapped = mapNetSuiteRecordToState(
        freshRecord,
        inventoryList,
        latestState.carriers?.items || [],
        latestState.carriers?.freightProviders || [],
      );

      const resolvedItems = await Promise.all(
        mapped.items.map(async (item) => {
          if (item.mappedViaApi) {
            const localMatch = inventoryList.find(
              (inv) =>
                (item.matchedInventoryId &&
                  String(inv._id) === String(item.matchedInventoryId)) ||
                String(inv.sku || "")
                  .trim()
                  .toLowerCase() ===
                  String(item.sku || "")
                    .trim()
                    .toLowerCase(),
            );

            if (
              localMatch &&
              localMatch.unitCost !== undefined &&
              localMatch.unitCost !== null
            ) {
              return {
                ...item,
                price: isFreshTransfer ? 0 : Number(localMatch.unitCost),
              };
            }

            return item;
          }

          const lookupSku = String(item.corporateSku || item.sku || "").trim();
          try {
            const res = await dispatch(
              fetchInventoryByLookup({
                divisionId: GATEWAY_DIVISION_ID,
                corporateSku: lookupSku,
              }),
            ).unwrap();

            const invRecord = res?.data || res;
            if (invRecord && (invRecord.sku || invRecord.itemName)) {
              const resolvedUnitCost =
                invRecord.unitCost !== undefined && invRecord.unitCost !== null
                  ? Number(invRecord.unitCost)
                  : item.price;

              const conv =
                Number(invRecord.transferConversion) > 0
                  ? Number(invRecord.transferConversion)
                  : 1;
              const rawQty = Number(item.originalQty ?? item.qty) || 1;
              const matchedByTransfer =
                String(invRecord.transferSku || "")
                  .trim()
                  .toLowerCase() === lookupSku.toLowerCase();
              const resolvedQty =
                (isFreshTransfer || matchedByTransfer) && conv > 1
                  ? Number((rawQty / conv).toFixed(2))
                  : rawQty;

              return {
                ...item,
                sku: invRecord.sku || invRecord.productCode || item.sku,
                corporateSku:
                  invRecord.corporateSku || item.corporateSku || lookupSku,
                transferSku: invRecord.transferSku || item.transferSku || "",
                transferConversion: conv,
                matchedBy: matchedByTransfer ? "transferSku" : "corporateSku",
                matchedInventoryId: invRecord._id || null,
                originalQty: rawQty,
                qty: resolvedQty,
                name:
                  invRecord.itemName ||
                  invRecord.description ||
                  invRecord.name ||
                  item.name,
                price: isFreshTransfer ? 0 : resolvedUnitCost,
                weight: Number(invRecord.weight) || item.weight || 0,
                length: Number(invRecord.length) || item.length || 0,
                width: Number(invRecord.width) || item.width || 0,
                height: Number(invRecord.height) || item.height || 0,
                mappedViaApi: true,
              };
            }
          } catch {
            // Keep NetSuite fallback if not registered in COBRA inventory
          }

          return { ...item, mappedViaApi: true };
        }),
      );

      if (isCancelled) return;

      const mappedItemsWeightOz = resolvedItems.reduce(
        (acc, item) => acc + Number(item.weight || 0) * Number(item.qty || 0),
        0,
      );

      let maxL = 0;
      let maxW = 0;
      let stackedH = 0;
      resolvedItems.forEach((it) => {
        const q = Math.max(1, Number(it.qty) || 1);
        if (Number(it.length) > maxL) maxL = Number(it.length);
        if (Number(it.width) > maxW) maxW = Number(it.width);
        if (Number(it.height) > 0) stackedH += Number(it.height) * q;
      });

      setLoadedRecord(freshRecord);
      setOrderStatus(mapped.orderStatus);
      setAddress(mapped.address);
      // Do not import NetSuite shipping rate — stays $0 until ShipStation label is generated
      setShipping({ ...mapped.shipping, shippingCost: 0 });
      setNotes(mapped.notes);
      setItems(resolvedItems);
      setPackages([
        {
          ...createInitialPackage({
            length: maxL > 0 ? Number(maxL.toFixed(2)) : 10,
            width: maxW > 0 ? Number(maxW.toFixed(2)) : 10,
            height: stackedH > 0 ? Number(stackedH.toFixed(2)) : 10,
          }),
          weightInOunces:
            mappedItemsWeightOz > 0
              ? Number(mappedItemsWeightOz.toFixed(2))
              : 0,
        },
      ]);
      setMappedRecordId(id);
    };

    loadOrderAndDependencies();

    return () => {
      isCancelled = true;
      dispatch(clearSelectedRecord());
    };
  }, [id, reloadCount, dispatch, store]);

  // --- RESOLVE MATCHED TRANSFER-SKU INVENTORY RECORDS FOR DISPLAY ---
  const transferInventoryMatches = useMemo(() => {
    if (
      !Array.isArray(items) ||
      items.length === 0 ||
      !Array.isArray(inventoryData)
    ) {
      return [];
    }

    return items
      .map((line) => {
        const candidates = [line.transferSku, line.corporateSku, line.sku]
          .map((s) =>
            String(s || "")
              .trim()
              .toLowerCase(),
          )
          .filter(Boolean);

        const matchedInv =
          inventoryData.find((inv) => {
            const invTransfer = String(inv?.transferSku || "")
              .trim()
              .toLowerCase();
            return invTransfer !== "" && candidates.includes(invTransfer);
          }) ||
          (line.matchedBy === "transferSku" && line.matchedInventoryId
            ? inventoryData.find(
                (inv) => String(inv._id) === String(line.matchedInventoryId),
              )
            : null);

        if (!matchedInv) return null;

        return {
          line,
          inventory: matchedInv,
        };
      })
      .filter(Boolean);
  }, [items, inventoryData]);

  // --- DERIVED CALCULATIONS ---
  const derivedItemWeightOz = items.reduce(
    (acc, item) => acc + Number(item.weight || 0) * Number(item.qty || 0),
    0,
  );
  const totalPackageWeightOz = packages.reduce(
    (acc, pkg) => acc + Number(pkg.weightInOunces || 0),
    0,
  );
  const isWeightMismatched =
    Math.abs(derivedItemWeightOz - totalPackageWeightOz) > 1;
  const finalPayloadWeightOz =
    derivedItemWeightOz > 0 ? derivedItemWeightOz : totalPackageWeightOz;
  const isCurrentlyInternational = isInternationalCountry(address.country);

  const processingFeesPreview = useMemo(
    () =>
      calculateProcessingFees({
        finalPayloadWeightOz,
        itemsCount: items.length,
        isRushOrder,
        isCurrentlyInternational,
        cartoonsCount,
        customerCharges,
      }),
    [
      finalPayloadWeightOz,
      items.length,
      isRushOrder,
      isCurrentlyInternational,
      cartoonsCount,
      customerCharges,
    ],
  );

  const isTransfer = isTransferRecord(loadedRecord);
  const computedSubtotal = isTransfer
    ? 0
    : items.reduce(
        (acc, item) => acc + Number(item.qty || 0) * Number(item.price || 0),
        0,
      );

  // Shipping is strictly $0 on COBRA until ShipStation returns the rate upon label creation
  const shippingWithZeroCost = { ...shipping, shippingCost: 0 };
  const grandTotal = Number(
    (
      computedSubtotal + Number(processingFeesPreview.totalProcessingFee || 0)
    ).toFixed(2),
  );

  const mockCurrentOrder = buildMockCurrentOrder({
    record: loadedRecord,
    isTransfer,
    orderStatus,
    address,
    shipping: shippingWithZeroCost,
    cartoonsCount,
    palletsCount,
    finalPayloadWeightOz,
    items,
    computedSubtotal,
    grandTotal,
    processingFeesPreview,
  });

  // --- ACTION HANDLERS ---
  const validateShippingSelection = () => {
    if (!shipping.carrierId || !shipping.serviceCode) {
      toast.error("Valid Shipping Method Required", {
        description:
          "Please click the pencil icon on the Shipping Method panel to select a valid carrier and service.",
      });
      return false;
    }
    return true;
  };

  const buildLifecycleTimestampPayload = (overrides = {}) => {
    const entries = [
      ["shipmentCreatedAt", shipmentCreatedAt],
      ["shippedAt", shippedAt],
      ["deliveredAt", deliveredAt],
      ["cancelledAt", cancelledAt],
    ];

    const timestamps = {};
    for (const [key, localVal] of entries) {
      if (Object.prototype.hasOwnProperty.call(overrides, key)) {
        timestamps[key] = overrides[key];
      } else if (localVal) {
        timestamps[key] = new Date(localVal).toISOString();
      }
    }
    return timestamps;
  };

  const getCreationPayload = (statusOverride, timestampOverrides = {}) => ({
    ...buildCobraCreationPayload({
      record: loadedRecord,
      isTransfer,
      orderStatus: statusOverride || orderStatus,
      isRushOrder,
      notes,
      address,
      shipping: shippingWithZeroCost,
      cartoonsCount,
      palletsCount,
      packages,
      finalPayloadWeightOz,
      items,
      computedSubtotal,
      grandTotal,
      processingFeesPreview,
    }),
    ...buildLifecycleTimestampPayload(timestampOverrides),
  });

  const handleSaveOrderOnly = async () => {
    if (!loadedRecord) return toast.error("No record data to process.");
    if (!validateShippingSelection()) return;

    if (!VALID_COBRA_STATUSES.includes(orderStatus)) {
      return toast.error("Select a COBRA Status Before Saving", {
        description: `"${orderStatus}" is a NetSuite status. Please select a COBRA status (e.g., New, Picked, Hold) before saving.`,
      });
    }

    setIsProcessing(true);
    try {
      const actionPromise = dispatch(
        createOrder(getCreationPayload()),
      ).unwrap();

      toast.promise(actionPromise, {
        loading: "Saving to COBRA Database...",
        success: "Successfully stored in database!",
        error: "Failed to save order.",
      });

      const newCobraOrder = await actionPromise;
      dispatch(invalidateNetSuiteCache());
      dispatch(fetchOrders({}));
      navigate(`/orders/${newCobraOrder._id}`);
    } catch (err) {
      console.error(err);
    } finally {
      setIsProcessing(false);
    }
  };

  const handlePrintDocsAndPick = async () => {
    if (!loadedRecord) return toast.error("No record data to process.");
    if (!validateShippingSelection()) return;

    setIsProcessing(true);
    let newCobraOrder;

    try {
      const pickedAtIso = shipmentCreatedAt
        ? new Date(shipmentCreatedAt).toISOString()
        : new Date().toISOString();

      const actionPromise = (async () => {
        let created = await dispatch(
          createOrder(
            getCreationPayload("Picked", { shipmentCreatedAt: pickedAtIso }),
          ),
        ).unwrap();

        if (created?._id && created.status !== "Picked") {
          created = await dispatch(
            updateOrder({
              id: created._id,
              updateData: {
                status: "Picked",
                shipmentCreatedAt: pickedAtIso,
              },
            }),
          ).unwrap();
        }

        return created;
      })();

      toast.promise(actionPromise, {
        loading: "Saving to COBRA & marking as Picked...",
        success: "Order marked as Picked. Generating PDF...",
        error: "Failed to process order.",
      });

      newCobraOrder = await actionPromise;
      setOrderStatus("Picked");
      dispatch(invalidateNetSuiteCache());
      dispatch(fetchOrders({}));
    } catch (err) {
      console.error(err);
      setIsProcessing(false);
      return;
    }

    try {
      generateNetSuitePickPackPdf({
        orderNumber: newCobraOrder.orderNumber,
        orderType: mockCurrentOrder.orderType,
        items,
        inventoryData,
        shipping: shippingWithZeroCost,
        address,
        notes,
      });

      navigate(`/orders/${newCobraOrder._id}`);
    } catch (error) {
      toast.error("Failed to generate PDF.");
    } finally {
      setIsProcessing(false);
    }
  };

  // --- SINGLE LOADING & ERROR GATE ---
  if (loadError) {
    return (
      <div className="h-full flex items-center justify-center min-h-[600px] px-4">
        <div className="bg-red-50 border border-red-200 text-red-700 p-6 rounded-3xl max-w-md w-full text-center space-y-4">
          <p className="text-xs font-black uppercase tracking-widest">
            Failed to Load NetSuite Order
          </p>
          <p className="text-xs font-medium text-red-600">{loadError}</p>
          <div className="flex justify-center gap-2">
            <button
              onClick={() => setReloadCount((c) => c + 1)}
              className="px-4 py-2 bg-white border border-red-200 text-red-700 rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-red-100 transition-all"
            >
              Retry
            </button>
            <button
              onClick={() => navigate("/orders")}
              className="px-4 py-2 bg-slate-900 text-brand-gold rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-slate-800 transition-all"
            >
              Back to Orders
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!isMappedForCurrentId) {
    return (
      <NetSuiteOrderLoader
        isProcessing={isProcessing}
        action="loading"
        message="Loading NetSuite Order..."
      />
    );
  }

  const creationDate = mockCurrentOrder.createdAt
    ? formatDisplayDateTime(mockCurrentOrder.createdAt)
    : "Unknown Date";

  return (
    <div className="h-full flex flex-col gap-5 animate-fade-in max-w-[1400px] mx-auto pb-10 px-4 box-border text-slate-900">
      <OrderHeaderActions
        orderStatus={orderStatus}
        isSaving={isProcessing}
        isDeleting={false}
        isCancellingOrder={false}
        isGeneratingDocs={isProcessing}
        isShipmentCreated={false}
        isLabelPurchased={false}
        isSyncingNetSuite={false}
        handleDeleteOrder={() =>
          toast.warning("Order has not been created in COBRA yet.")
        }
        handleCancelOrder={() =>
          toast.warning("Order has not been created in COBRA yet.")
        }
        handlePrintDocsAndPick={handlePrintDocsAndPick}
        handleSaveOrder={handleSaveOrderOnly}
        setCreateShipmentModalOpen={() =>
          toast.warning("Please save the order to the database first.")
        }
        setFulfillOpen={() =>
          toast.warning("Please save the order to the database first.")
        }
      />

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 items-start mt-2">
        <div className="xl:col-span-2 space-y-6 w-full min-w-0">
          <OrderInfoPanel
            currentOrder={mockCurrentOrder}
            isRushOrder={isRushOrder}
            isInternational={isCurrentlyInternational}
            orderCreatorName="NetSuite Import"
            creationDate={creationDate}
          />

          <NetSuiteOrderMetadataBar
            netSuiteId={loadedRecord?.id || id}
            legacyNumber={mockCurrentOrder.legacyNumber}
            orderSource={mockCurrentOrder.orderSource}
            customerName={mockCurrentOrder.customer?.customerName}
            divisionName={mockCurrentOrder.division?.divisionName}
            recordType={isTransfer ? "transferOrder" : "salesOrder"}
          />

          {/* Matched Transfer SKU Inventory Details */}
          {transferInventoryMatches.length > 0 && (
            <div className="bg-white/75 backdrop-blur-2xl border border-indigo-200/80 rounded-3xl p-5 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-indigo-100">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs shrink-0">
                    <ArrowLeftRight size={16} />
                  </div>
                  <div>
                    <h3 className="text-xs font-black uppercase tracking-widest text-slate-900">
                      Matched Transfer SKU Inventory
                    </h3>
                    <p className="text-[11px] font-medium text-slate-500">
                      {transferInventoryMatches.length} line{" "}
                      {transferInventoryMatches.length === 1 ? "item" : "items"}{" "}
                      matched against COBRA inventory Transfer SKU
                    </p>
                  </div>
                </div>
              </div>

              <div className="space-y-3">
                {transferInventoryMatches.map(({ line, inventory: inv }) => {
                  const invWeightOz = Number(inv.weight) || 0;
                  const wLbs = Math.floor(invWeightOz / 16);
                  const wOz = Number((invWeightOz % 16).toFixed(2));
                  const conv =
                    Number(inv.transferConversion) > 0
                      ? Number(inv.transferConversion)
                      : 1;
                  const origQty = Number(line.originalQty ?? line.qty) || 0;

                  return (
                    <div
                      key={`${line.id}-${inv._id}`}
                      className="bg-indigo-50/40 border border-indigo-200/70 rounded-2xl p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[10px] font-mono font-black uppercase px-2 py-0.5 rounded-md bg-slate-900 text-brand-gold">
                              SKU: {inv.productCode || inv.sku}
                            </span>
                            {inv.corporateSku && (
                              <span className="text-[10px] font-mono font-bold uppercase px-2 py-0.5 rounded-md bg-white border border-slate-200 text-slate-700">
                                Corp: {inv.corporateSku}
                              </span>
                            )}
                            <span className="inline-flex items-center gap-1 text-[10px] font-mono font-black uppercase px-2 py-0.5 rounded-md bg-indigo-600 text-white">
                              <ArrowLeftRight size={10} /> Transfer:{" "}
                              {inv.transferSku} (÷ {conv})
                            </span>
                            <span
                              className={`text-[9px] font-black uppercase px-2 py-0.5 rounded-md border ${
                                inv.status === "Active"
                                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                  : "bg-amber-50 text-amber-700 border-amber-200"
                              }`}
                            >
                              {inv.status || "Active"}
                            </span>
                          </div>

                          <p className="text-sm font-black text-slate-900 mt-1.5">
                            {inv.description || inv.itemName}
                          </p>
                          {inv.description2 && (
                            <p className="text-xs font-medium text-slate-500">
                              {inv.description2}
                            </p>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => navigate(`/inventory/${inv._id}`)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-slate-900 text-slate-700 hover:text-brand-gold border border-slate-200 hover:border-slate-900 text-[10px] font-black uppercase tracking-widest transition-all shrink-0 cursor-pointer"
                        >
                          <span>View Asset</span>
                          <ExternalLink size={11} />
                        </button>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                        <div className="bg-white border border-slate-200/80 rounded-xl p-2.5">
                          <p className="text-[9px] font-black uppercase tracking-widest text-indigo-600">
                            Qty Conversion
                          </p>
                          <p className="font-mono font-black text-slate-900 mt-0.5">
                            {origQty} ÷ {conv} ={" "}
                            <span className="text-indigo-700">{line.qty}</span>
                          </p>
                        </div>

                        <div className="bg-white border border-slate-200/80 rounded-xl p-2.5">
                          <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1">
                            <Package size={10} /> Available Stock
                          </p>
                          <p className="font-mono font-black text-slate-900 mt-0.5">
                            {inv.available ?? 0}{" "}
                            <span className="font-sans text-[10px] font-bold text-slate-400">
                              units (Min: {inv.min ?? 0})
                            </span>
                          </p>
                        </div>

                        <div className="bg-white border border-slate-200/80 rounded-xl p-2.5">
                          <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1">
                            <Weight size={10} /> Unit Weight
                          </p>
                          <p className="font-mono font-black text-slate-900 mt-0.5">
                            {wLbs} lb {wOz} oz
                          </p>
                        </div>

                        <div className="bg-white border border-slate-200/80 rounded-xl p-2.5">
                          <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1">
                            <Ruler size={10} /> Dimensions
                          </p>
                          <p className="font-mono font-black text-slate-900 mt-0.5">
                            {inv.length || 0} × {inv.width || 0} ×{" "}
                            {inv.height || 0} in
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-[11px] font-semibold text-slate-600">
                        <span className="inline-flex items-center gap-1">
                          <MapPin size={12} className="text-emerald-600" />
                          Location:{" "}
                          <strong className="text-slate-800">
                            {formatLocationsLabel(inv)}
                          </strong>
                        </span>
                        {inv.typePiece && (
                          <span className="inline-flex items-center gap-1">
                            <Box size={12} className="text-brand-gold" />
                            Type:{" "}
                            <strong className="text-slate-800">
                              {inv.typePiece}
                            </strong>
                          </span>
                        )}
                        {inv.hssCode && (
                          <span className="inline-flex items-center gap-1">
                            <Tag size={12} className="text-slate-400" />
                            HSS:{" "}
                            <strong className="font-mono text-slate-800">
                              {inv.hssCode}
                            </strong>
                          </span>
                        )}
                        <span>
                          Price:{" "}
                          <strong className="font-mono text-slate-800">
                            ${Number(inv.price || 0).toFixed(2)}
                          </strong>
                        </span>
                        {inv.unitCost !== undefined &&
                          inv.unitCost !== null && (
                            <span>
                              Unit Cost:{" "}
                              <strong className="font-mono text-slate-800">
                                ${Number(inv.unitCost || 0).toFixed(2)}
                              </strong>
                            </span>
                          )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            <OrderStatusPanel
              orderStatus={orderStatus}
              setOrderStatus={setOrderStatus}
              isRushOrder={isRushOrder}
              setIsRushOrder={setIsRushOrder}
            />

            <ShippingPanel
              shipping={shippingWithZeroCost}
              setShipping={(nextShipping) =>
                setShipping({ ...nextShipping, shippingCost: 0 })
              }
              cartoonsCount={cartoonsCount}
              setCartoonsCount={setCartoonsCount}
              palletsCount={palletsCount}
              setPalletsCount={setPalletsCount}
              packages={packages}
              totalItemWeightOz={finalPayloadWeightOz}
              totalBoxesCount={packages.length}
              isWeightMismatched={isWeightMismatched}
              orderStatus={orderStatus}
              carriersData={carriersData}
              freightProvidersData={freightProvidersData}
              shipmentId=""
              handleDirectSaveMetrics={() =>
                toast.info(
                  "Metrics will save to the database when you click Save Changes or Print & Pick.",
                )
              }
              manuallyAdjustedWeightOunces={0}
            />
          </div>

          <LifecycleTimestampsPanel
            createdAt={mockCurrentOrder.createdAt}
            shipmentCreatedAt={shipmentCreatedAt}
            setShipmentCreatedAt={setShipmentCreatedAt}
            shippedAt={shippedAt}
            setShippedAt={setShippedAt}
            deliveredAt={deliveredAt}
            setDeliveredAt={setDeliveredAt}
            cancelledAt={cancelledAt}
            setCancelledAt={setCancelledAt}
            isSaving={isProcessing}
          />

          <AddressPanel address={address} setAddress={setAddress} />

          <NotesAndFeesPanel
            notes={notes}
            setNotes={setNotes}
            currentOrder={mockCurrentOrder}
            processingFeesPreview={processingFeesPreview}
            processingStatus="succeeded"
          />
        </div>

        <div className="space-y-6">
          <ManifestPanel
            items={items}
            setItems={setItems}
            inventoryData={inventoryData}
            inventoryStatus={inventoryStatus}
          />

          <InvoicePanel
            currentOrder={mockCurrentOrder}
            shipping={shippingWithZeroCost}
            setShipping={setShipping}
            processingFeesPreview={processingFeesPreview}
            liveWeightOz={finalPayloadWeightOz}
            isLabelPurchased={false}
          />
        </div>
      </div>
    </div>
  );
}
