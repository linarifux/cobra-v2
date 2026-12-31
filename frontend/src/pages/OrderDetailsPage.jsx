import React, {
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
} from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { toast } from "sonner";
import {
  Loader2,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  ShoppingBag,
  Copy,
  Check,
  GitFork,
  ExternalLink,
  X,
  Trash2,
} from "lucide-react";

import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";

import api from "../utils/api";
import {
  fetchOrders,
  fetchOrderById,
  updateOrder,
  clearCurrentOrder,
  generateOrderLabel,
  downloadPurchasedLabel,
  voidOrderLabel,
  cancelOrderShipment,
  createOrderShipment,
} from "../store/slices/orderSlice";
import {
  fulfillNetSuiteOrder,
  fetchNetSuiteOrderFulfillments,
  deleteNetSuiteFulfillment,
  invalidateNetSuiteCache,
} from "../store/slices/netSuiteSlice";
import {
  fetchShipStationShipmentById,
  splitShipStationShipment,
  clearSelectedShipment,
  invalidateShipStationShipmentCache,
} from "../store/slices/shipStationSlice";
import {
  fetchInventory,
  updateInventory,
} from "../store/slices/inventorySlice";
import { fetchUsers } from "../store/slices/userSlice";
import {
  fetchCarriers,
  fetchCarrierPackages,
} from "../store/slices/carrierSlice";

// Freight Provider Slice
import { fetchConfiguredFreightProviders } from "../store/slices/freightProviderSlice";

// ProcessingCharge system
import { fetchProcessingChargesByCustomer } from "../store/slices/processingChargeSlice";

import NotFoundPage from "../pages/NotFoundPage";
import CreateShipmentModal from "../components/order-details/CreateShipmentModal";
import SplitShipmentModal from "../components/order-details/SplitShipmentModal";

// Component Imports
import OrderHeaderActions from "../components/order-details/OrderHeaderActions";
import OrderInfoPanel from "../components/order-details/OrderInfoPanel";
import OrderStatusPanel from "../components/order-details/OrderStatusPanel";
import ShippingPanel from "../components/order-details/ShippingPanel";
import AddressPanel from "../components/order-details/AddressPanel";
import NotesAndFeesPanel from "../components/order-details/NotesAndFeesPanel";
import ManifestPanel from "../components/order-details/ManifestPanel";
import InvoicePanel from "../components/order-details/InvoicePanel";
import LabelDrawer from "../components/order-details/LabelDrawer";
import NetSuiteOrderMetadataBar from "../components/netsuite/NetSuiteOrderMetadataBar";

import LifecycleTimestampsPanel, {
  formatDisplayDateTime,
} from "../components/division-detail/LifecycleTimestampsPanel";

const generateLocalId = () =>
  `loc_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
const isMongoObjectId = (val) => /^[0-9a-fA-F]{24}$/.test(String(val || ""));
const normalizeSsId = (id) =>
  String(id || "")
    .trim()
    .replace(/^se-/i, "");

const parsePositiveNum = (...candidates) => {
  for (const val of candidates) {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0) return num;
  }
  return 0;
};

// Matches native COBRA SKU, NetSuite corporateSku, productCode, or itemCode (preferring the order's customer)
const findMatchingInventoryItem = (inventoryData, sku, customerId = null) => {
  if (!sku || !Array.isArray(inventoryData)) return null;
  const normalized = String(sku).trim().toLowerCase();

  const matchesSku = (inv) =>
    [
      inv?.sku,
      inv?.corporateSku,
      inv?.transferSku,
      inv?.productCode,
      inv?.itemCode,
    ].some(
      (code) =>
        String(code || "")
          .trim()
          .toLowerCase() === normalized,
    );

  if (customerId) {
    const exactCustomerMatch = inventoryData.find(
      (inv) =>
        matchesSku(inv) &&
        String(inv?.customer?._id || inv?.customer || "") ===
          String(customerId),
    );
    if (exactCustomerMatch) return exactCustomerMatch;
  }

  return inventoryData.find(matchesSku) || null;
};

// Derive default package dimensions (in inches) from matched inventory item dimensions
const deriveDefaultPackageDimensions = (mappedItems = []) => {
  let maxLength = 0;
  let maxWidth = 0;
  let stackedHeight = 0;

  mappedItems.forEach((item) => {
    const l = Number(item.length) || 0;
    const w = Number(item.width) || 0;
    const h = Number(item.height) || 0;
    const qty = Math.max(1, Number(item.qty) || 1);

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

// Helper to safely parse MongoDB ISO Dates into local datetime-local input formats
const formatDatetimeLocal = (dateString) => {
  if (!dateString) return "";
  const d = new Date(dateString);
  if (isNaN(d.getTime())) return "";
  const pad = (n) => n.toString().padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const downloadBase64PDF = (base64Data, filename) => {
  try {
    let cleanBase64 = base64Data.replace(/^data:[^;]+;base64,/, "");
    while (cleanBase64.length % 4 > 0) cleanBase64 += "=";

    const byteCharacters = atob(cleanBase64);
    const byteNumbers = new Array(byteCharacters.length);
    for (let i = 0; i < byteCharacters.length; i++) {
      byteNumbers[i] = byteCharacters.charCodeAt(i);
    }
    const byteArray = new Uint8Array(byteNumbers);

    const blob = new Blob([byteArray], { type: "application/pdf" });
    const url = window.URL.createObjectURL(blob);

    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", filename);
    document.body.appendChild(link);
    link.click();

    document.body.removeChild(link);
    setTimeout(() => window.URL.revokeObjectURL(url), 1000);
  } catch (error) {
    console.error("Failed to decode Base64 PDF:", error);
    throw new Error("Invalid PDF data format.");
  }
};

export default function OrderDetailsPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const dispatch = useDispatch();

  const isValidMongoId = isMongoObjectId(id);

  // Access core Redux state
  const {
    currentOrder,
    status: orderLoadStatus,
    error: orderError,
  } = useSelector((state) => state.orders || {});
  const {
    fulfillmentStatus: nsFulfillmentStatus,
    fulfillmentsByOrderId: nsFulfillmentsByOrderId = {},
    fulfillmentsListStatus: nsFulfillmentsListStatus = "idle",
  } = useSelector((state) => state.netsuite || {});
  const {
    shipmentsById: ssShipmentsById = {},
    selectedShipment: ssSelectedShipment = null,
    shipmentStatus: ssShipmentLoadStatus = "idle",
  } = useSelector((state) => state.shipstation || {});
  const { items: inventoryData = [], status: inventoryStatus } = useSelector(
    (state) => state.inventory || {},
  );
  const { items: usersData = [], status: usersStatus } = useSelector(
    (state) => state.users || {},
  );
  const { items: carriersData = [] } = useSelector(
    (state) => state.carriers || {},
  );

  // Connect to the freight providers state
  const { items: freightProvidersData = [] } = useSelector(
    (state) => state.freightProviders || {},
  );

  // Connect to the processingCharges state
  const { items: customerCharges = [], status: processingStatus } = useSelector(
    (state) => state.processingCharges || {},
  );

  const [orderStatus, setOrderStatus] = useState("New");
  const [selectedUserId, setSelectedUserId] = useState("");
  const [shipping, setShipping] = useState({
    carrierId: "",
    carrierType: "",
    serviceCode: "",
    trackingNumber: "",
    shippingCost: 0,
    shipStationId: "",
    serviceName: "",
    accountName: "",
    packageType: "",
  });

  // State Initialization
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
    country: "",
  });
  const [items, setItems] = useState([]);
  const [notes, setNotes] = useState("");
  const [manualAdjustmentOz, setManualAdjustmentOz] = useState(0);

  // --- Lifecycle Timestamp States ---
  const [shipmentCreatedAt, setShipmentCreatedAt] = useState("");
  const [shippedAt, setShippedAt] = useState("");
  const [deliveredAt, setDeliveredAt] = useState("");
  const [cancelledAt, setCancelledAt] = useState("");

  // --- NetSuite Fulfillment Sync & Label State ---
  const [netSuiteSyncState, setNetSuiteSyncState] = useState({
    synced: false,
    error: null,
  });
  const [purchasedLabelId, setPurchasedLabelId] = useState(null);
  const [copiedWooRef, setCopiedWooRef] = useState(false);

  const [fulfillOpen, setFulfillOpen] = useState(false);
  const [cartoonsCount, setCartoonsCount] = useState(0);
  const [palletsCount, setPalletsCount] = useState(0);
  const [isRushOrder, setIsRushOrder] = useState(false);

  const [createShipmentModalOpen, setCreateShipmentModalOpen] = useState(false);
  const [isCreatingShipment, setIsCreatingShipment] = useState(false);

  // --- Split Shipment State ---
  const [splitModalOpen, setSplitModalOpen] = useState(false);
  const [isSplittingShipment, setIsSplittingShipment] = useState(false);
  const [recentSplitOrders, setRecentSplitOrders] = useState([]);

  const [isSaving, setIsSaving] = useState(false);
  const [isSyncingShipStation, setIsSyncingShipStation] = useState(false);
  const [isManualSsSyncing, setIsManualSsSyncing] = useState(false);
  const [isGeneratingLabel, setIsGeneratingLabel] = useState(false);
  const [isDownloadingLabel, setIsDownloadingLabel] = useState(false);
  const [isGeneratingDocs, setIsGeneratingDocs] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isCancellingOrder, setIsCancellingOrder] = useState(false);
  const [isVoidingLabel, setIsVoidingLabel] = useState(false);
  const [isCancellingShipment, setIsCancellingShipment] = useState(false);

  const [warehouses, setWarehouses] = useState([]);
  const [isLoadingWarehouses, setIsLoadingWarehouses] = useState(false);

  const [fulfillmentData, setFulfillmentData] = useState({
    shipFromId: "",
    isResidential: false,
    confirmation: "none",
  });

  const [packages, setPackages] = useState([
    {
      id: generateLocalId(),
      packageCode: "package",
      weightInOunces: 16,
      length: 10,
      width: 10,
      height: 10,
    },
  ]);

  const latestOrderRef = useRef(currentOrder);
  useEffect(() => {
    latestOrderRef.current = currentOrder;
  }, [currentOrder]);

  // Preserves friendly Rate Browser labels & quoted cost across fetchOrderById / inventoryData re-hydrations
  const selectedRateMetaRef = useRef(null);

  // Tracks whether the operator manually picked a warehouse on this order so auto-resolution doesn't override it
  const userSelectedWarehouseRef = useRef(false);

  const isSyncingInFlightRef = useRef(false);

  const ssData =
    currentOrder?.shipstationDetails ||
    currentOrder?.shipstationOrder ||
    currentOrder?.shipstation ||
    null;
  const ssOrderId = ssData?.orderId || currentOrder?.shipstationOrderId || null;
  const ssLabelId = ssData?.labelId || null;

  // Resolve live ShipStation shipment status to detect external updates on ShipStation
  const liveShipStationShipment = ssOrderId
    ? ssShipmentsById[ssOrderId] ||
      ((ssSelectedShipment?.shipment_id || ssSelectedShipment?.shipmentId) ===
      ssOrderId
        ? ssSelectedShipment
        : null)
    : null;

  const liveShipStationStatus = String(
    liveShipStationShipment?.shipment_status ||
      liveShipStationShipment?.shipmentStatus ||
      ssData?.orderStatus ||
      "",
  ).toLowerCase();

  const isShipStationCancelled =
    Boolean(ssOrderId) && liveShipStationStatus === "cancelled";
  const isShipStationLabelVoided =
    Boolean(ssOrderId) &&
    liveShipStationStatus === "pending" &&
    (Boolean(ssLabelId) || currentOrder?.status === "Shipped");
  const isCheckingShipStation =
    Boolean(ssOrderId) && ssShipmentLoadStatus === "loading";

  const hasShipStationLabel =
    Boolean(ssLabelId || purchasedLabelId) &&
    !isShipStationCancelled &&
    !isShipStationLabelVoided;
  const isLabelPurchased =
    hasShipStationLabel ||
    (!!shipping.trackingNumber &&
      !isShipStationCancelled &&
      !isShipStationLabelVoided);
  // Treat a ShipStation-cancelled shipment as needing re-creation when COBRA is Picked
  const isShipmentCreated = Boolean(ssOrderId) && !isShipStationCancelled;
  const canSyncShipStationOnSave =
    isShipmentCreated &&
    !isLabelPurchased &&
    liveShipStationStatus !== "label_purchased" &&
    !["Cancelled", "Shipped", "Delivered", "Billed"].includes(orderStatus);

  // Eligibility for Split Shipment (at least 2 saved units, unshipped, no label)
  const savedTotalItemUnits = useMemo(
    () =>
      (Array.isArray(currentOrder?.items) ? currentOrder.items : []).reduce(
        (sum, item) => sum + Math.max(0, Number(item?.quantity) || 0),
        0,
      ),
    [currentOrder?.items],
  );

  const canSplitOrder =
    !isLabelPurchased &&
    !["Shipped", "Delivered", "Billed", "Cancelled"].includes(orderStatus) &&
    savedTotalItemUnits >= 2 &&
    (!isShipmentCreated ||
      !liveShipStationStatus ||
      ["pending", "awaiting_payment", "on_hold"].includes(
        liveShipStationStatus,
      ));

  const isNetSuiteOrder = currentOrder?.orderSource === "NETSUITE";
  const nsOrderLookupKey =
    currentOrder?.netSuiteId || currentOrder?.legacyNumber || "";
  const isWooCommerceOrder = currentOrder?.orderSource === "WOOCOMMERCE";
  const wooOrderNumber =
    currentOrder?.legacyNumber ||
    ssData?.orderKey ||
    ssData?.externalShipmentId ||
    "";
  const isSyncingNetSuite = nsFulfillmentStatus === "loading";

  // Live NetSuite Item Fulfillments for this order (prevents duplicate fulfillment syncs across page reloads)
  const linkedNsFulfillments = useMemo(() => {
    if (!isNetSuiteOrder || !nsOrderLookupKey) return [];
    const byKey = nsFulfillmentsByOrderId[String(nsOrderLookupKey)];
    const byLegacy = currentOrder?.legacyNumber
      ? nsFulfillmentsByOrderId[String(currentOrder.legacyNumber)]
      : null;
    return Array.isArray(byKey)
      ? byKey
      : Array.isArray(byLegacy)
        ? byLegacy
        : [];
  }, [
    isNetSuiteOrder,
    nsOrderLookupKey,
    currentOrder?.legacyNumber,
    nsFulfillmentsByOrderId,
  ]);

  const isAlreadyFulfilledInNetSuite =
    netSuiteSyncState.synced || linkedNsFulfillments.length > 0;

  // Fetch linked NetSuite Item Fulfillments whenever viewing a NetSuite-sourced order
  useEffect(() => {
    if (!isNetSuiteOrder || !nsOrderLookupKey) return;
    dispatch(
      fetchNetSuiteOrderFulfillments({
        orderIdOrTranId: nsOrderLookupKey,
        forceRefresh: true,
      }),
    );
  }, [isNetSuiteOrder, nsOrderLookupKey, dispatch]);

  const handleCopyWooOrderNumber = async () => {
    if (!wooOrderNumber) return;
    try {
      await navigator.clipboard.writeText(String(wooOrderNumber));
      setCopiedWooRef(true);
      toast.success(`Copied ShipStation / Woo Order # ${wooOrderNumber}`);
      setTimeout(() => setCopiedWooRef(false), 1800);
    } catch {
      toast.error("Failed to copy order number.");
    }
  };

  // For NetSuite/WooCommerce orders, keep shippingCost at 0 until a label is active or rate is explicitly selected
  const effectiveShippingCost =
    (isNetSuiteOrder || isWooCommerceOrder) &&
    !isLabelPurchased &&
    !shipping.serviceName
      ? 0
      : Number(shipping.shippingCost || 0);

  // --- SINGLE SOURCE OF TRUTH FOR WEIGHT (packages is canonical) ---
  const derivedItemWeightOz = items.reduce(
    (acc, item) => acc + Number(item.weight) * Number(item.qty),
    0,
  );
  const totalPackageWeightOz = packages.reduce(
    (acc, pkg) => acc + Number(pkg.weightInOunces || 0),
    0,
  );
  const finalPayloadWeightOz =
    totalPackageWeightOz > 0
      ? Number(totalPackageWeightOz.toFixed(2))
      : Number((derivedItemWeightOz + manualAdjustmentOz).toFixed(2));
  const isWeightMismatched =
    derivedItemWeightOz > 0 &&
    Math.abs(derivedItemWeightOz - totalPackageWeightOz) > 1;

  const orderCustomerId =
    currentOrder?.customer?._id || currentOrder?.customer || null;
  const orderUserId = currentOrder?.user?._id || currentOrder?.user;
  const orderCreator = useMemo(() => {
    if (!orderUserId || usersData.length === 0) return null;
    return usersData.find((u) => u._id === orderUserId);
  }, [orderUserId, usersData]);

  const orderCreatorName = orderCreator
    ? orderCreator.name || orderCreator.firstName || orderCreator.email
    : isNetSuiteOrder
      ? "NetSuite Import"
      : isWooCommerceOrder
        ? "WooCommerce Import"
        : null;

  // Build exact NetSuite product line items (preserving orderLine, netSuiteItemId, and corporateSku)
  const buildNetSuiteLineItemsPayload = useCallback(() => {
    return items.map((item) => {
      const matchedStock = findMatchingInventoryItem(
        inventoryData,
        item.sku,
        orderCustomerId,
      );
      const resolvedCorporateSku =
        item.corporateSku || matchedStock?.corporateSku || item.sku;
      return {
        ...(item.orderLine !== undefined && item.orderLine !== null
          ? { orderLine: Number(item.orderLine) }
          : {}),
        ...(item.netSuiteItemId
          ? { netSuiteItemId: String(item.netSuiteItemId) }
          : {}),
        corporateSku: String(resolvedCorporateSku || "").trim(),
        sku: String(item.sku || "").trim(),
        quantity: Math.max(1, Number(item.qty) || 1),
        itemReceive: true,
      };
    });
  }, [items, inventoryData, orderCustomerId]);

  // Live shipping address payload helper (ensures Rate Browser, Save, Create Shipment & Label all send identical ship_to)
  const buildLiveShippingAddressPayload = () => ({
    recipientName: address.name,
    companyName: address.companyName,
    email: address.email,
    phone: address.phone,
    line1: address.street,
    line2: address.line2,
    city: address.city,
    state: address.state.toUpperCase().trim(),
    zip: address.zip,
    country: address.country,
  });

  // Helper to build a consistent shippingDetails payload (clears stale carrierId if Rate Browser picked another account)
  const buildShippingDetailsPayload = (pkgs, overrides = {}) => ({
    ...currentOrder.shippingDetails,
    carrierId: isMongoObjectId(shipping.carrierId) ? shipping.carrierId : null,
    carrierType: shipping.carrierType,
    serviceCode: shipping.serviceCode,
    serviceName: shipping.serviceName || "",
    accountName: shipping.accountName || "",
    shipStationId: shipping.shipStationId || "",
    trackingNumber: shipping.trackingNumber,
    shippingCost: effectiveShippingCost,
    cartoons: Number(cartoonsCount) || 0,
    pallets: Number(palletsCount) || 0,
    totalBoxes: pkgs.length,
    totalWeightOunces: finalPayloadWeightOz,
    manuallyAdjustedWeightOunces: manualAdjustmentOz,
    packages: pkgs.map((p) => ({
      packageCode: p.packageCode || "package",
      weightInOunces: Number(p.weightInOunces) || 16,
      length: Number(p.length) || 10,
      width: Number(p.width) || 10,
      height: Number(p.height) || 10,
    })),
    ...overrides,
  });

  // Helper: sync local timeline state immediately from an updated order object
  const applyOrderTimestamps = useCallback((updatedOrder) => {
    if (!updatedOrder) return;
    if (updatedOrder.shipmentCreatedAt !== undefined) {
      setShipmentCreatedAt(formatDatetimeLocal(updatedOrder.shipmentCreatedAt));
    }
    if (updatedOrder.shippedAt !== undefined) {
      setShippedAt(formatDatetimeLocal(updatedOrder.shippedAt));
    }
    if (updatedOrder.deliveredAt !== undefined) {
      setDeliveredAt(formatDatetimeLocal(updatedOrder.deliveredAt));
    }
    if (updatedOrder.cancelledAt !== undefined) {
      setCancelledAt(formatDatetimeLocal(updatedOrder.cancelledAt));
    }
  }, []);

  // Two-way ShipStation status sync (Shipped / Label Voided -> Pending / Delivered / Hold / Cancelled)
  const syncWithShipStation = useCallback(
    async ({ manual = false } = {}) => {
      const activeOrder = latestOrderRef.current;
      const activeSsDetails =
        activeOrder?.shipstationDetails ||
        activeOrder?.shipstationOrder ||
        activeOrder?.shipstation ||
        null;
      const targetShipmentId =
        activeSsDetails?.orderId || activeOrder?.shipstationOrderId || null;

      if (
        !targetShipmentId ||
        !activeOrder?._id ||
        isSyncingInFlightRef.current
      ) {
        return;
      }

      isSyncingInFlightRef.current = true;
      if (manual) setIsManualSsSyncing(true);

      const prevStatus = activeOrder.status;
      const prevSsStatus = String(
        activeSsDetails?.orderStatus || "",
      ).toLowerCase();

      try {
        const res = await dispatch(
          fetchShipStationShipmentById({
            shipmentId: targetShipmentId,
            forceRefresh: true,
          }),
        ).unwrap();

        const syncedOrder = res?.order;
        const fetchedStatus = String(
          res?.shipment?.shipment_status || res?.shipment?.shipmentStatus || "",
        ).toLowerCase();

        if (res?.synced && syncedOrder) {
          setOrderStatus(syncedOrder.status);
          applyOrderTimestamps(syncedOrder);

          if (
            res?.syncedAction === "label_voided" ||
            syncedOrder.status === "Pending"
          ) {
            setPurchasedLabelId(null);
            setShippedAt("");
            setShipping((prev) => ({
              ...prev,
              trackingNumber: "",
              shippingCost: 0,
            }));
            setNetSuiteSyncState({ synced: false, error: null });
          } else if (syncedOrder.shippingDetails) {
            setShipping((prev) => ({
              ...prev,
              trackingNumber:
                syncedOrder.shippingDetails.trackingNumber ||
                prev.trackingNumber,
              shippingCost:
                syncedOrder.shippingDetails.shippingCost ?? prev.shippingCost,
            }));
          }

          if (syncedOrder.shipstationDetails?.labelId) {
            setPurchasedLabelId(syncedOrder.shipstationDetails.labelId);
          } else if (res?.syncedAction === "label_voided") {
            setPurchasedLabelId(null);
          }

          toast.info(
            res?.syncedAction === "label_voided"
              ? "Label voided on ShipStation — order reverted to Pending in COBRA."
              : `Synced with ShipStation — order status updated to ${syncedOrder.status}.`,
          );

          dispatch(fetchOrderById(activeOrder._id));
          dispatch(fetchOrders({}));
          if (syncedOrder.status === "Cancelled") {
            dispatch(fetchInventory());
          }
        } else if (
          ((fetchedStatus === "label_purchased" ||
            fetchedStatus === "shipped") &&
            (prevStatus !== "Shipped" || prevSsStatus !== "label_purchased")) ||
          (fetchedStatus === "delivered" && prevStatus !== "Delivered") ||
          (fetchedStatus === "pending" &&
            (prevStatus === "Shipped" || prevSsStatus === "label_purchased"))
        ) {
          dispatch(fetchOrderById(activeOrder._id));
          dispatch(fetchOrders({}));
          if (manual) {
            toast.success("Order refreshed from ShipStation.");
          }
        } else if (manual) {
          toast.success(
            `ShipStation status is up to date (${fetchedStatus || prevSsStatus || "synced"}).`,
          );
        }
      } catch (err) {
        if (manual) {
          toast.error("Could not sync with ShipStation.");
        }
      } finally {
        isSyncingInFlightRef.current = false;
        if (manual) setIsManualSsSyncing(false);
      }
    },
    [dispatch, applyOrderTimestamps],
  );

  // Hydrate missing shipStationId, residential indicator & confirmation from the live ShipStation shipment
  useEffect(() => {
    if (!liveShipStationShipment) return;
    const ssCarrierId = liveShipStationShipment.carrier_id || "";
    if (ssCarrierId) {
      setShipping((prev) =>
        prev.shipStationId ? prev : { ...prev, shipStationId: ssCarrierId },
      );
    }
    const resInd = String(
      liveShipStationShipment?.ship_to?.address_residential_indicator || "",
    ).toLowerCase();
    const ssConf = liveShipStationShipment?.confirmation || "";

    setFulfillmentData((prev) => ({
      ...prev,
      ...(resInd === "yes" ? { isResidential: true } : {}),
      ...(ssConf && prev.confirmation === "none"
        ? { confirmation: ssConf }
        : {}),
    }));
  }, [liveShipStationShipment]);

  // Resolve the correct Ship From warehouse once warehouses & order/shipment metadata load
  useEffect(() => {
    if (!Array.isArray(warehouses) || warehouses.length === 0) return;
    if (userSelectedWarehouseRef.current) return;

    const ssWarehouseId =
      liveShipStationShipment?.warehouse_id ||
      currentOrder?.shipstationDetails?.warehouseId ||
      "";
    const custName = String(currentOrder?.customer?.customerName || "")
      .trim()
      .toLowerCase();
    const divName = String(currentOrder?.division?.divisionName || "")
      .trim()
      .toLowerCase();

    const matchedWarehouse =
      warehouses.find(
        (w) =>
          ssWarehouseId && String(w.warehouse_id) === String(ssWarehouseId),
      ) ||
      warehouses.find((w) => {
        const wName = String(w.name || "")
          .trim()
          .toLowerCase();
        return (
          (custName &&
            (wName.includes(custName) || custName.includes(wName))) ||
          (divName && (wName.includes(divName) || divName.includes(wName)))
        );
      }) ||
      warehouses[0];

    if (matchedWarehouse?.warehouse_id) {
      setFulfillmentData((prev) =>
        prev.shipFromId === matchedWarehouse.warehouse_id
          ? prev
          : { ...prev, shipFromId: matchedWarehouse.warehouse_id },
      );
    }
  }, [warehouses, currentOrder, liveShipStationShipment]);

  useEffect(() => {
    const customerId = currentOrder?.customer?._id || currentOrder?.customer;
    if (customerId) {
      dispatch(fetchProcessingChargesByCustomer(customerId));
    }
  }, [currentOrder?.customer, dispatch]);

  // Run ShipStation sync on initial mount of ssOrderId AND whenever the browser tab regains focus
  useEffect(() => {
    if (!ssOrderId) {
      dispatch(clearSelectedShipment());
      return;
    }

    syncWithShipStation({ manual: false });

    const handleWindowFocus = () => {
      syncWithShipStation({ manual: false });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        syncWithShipStation({ manual: false });
      }
    };

    window.addEventListener("focus", handleWindowFocus);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.removeEventListener("focus", handleWindowFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [ssOrderId, syncWithShipStation, dispatch]);

  const processingFeesPreview = useMemo(() => {
    const config = customerCharges.length > 0 ? customerCharges[0] : {};

    const cfgBaseUpTo10 =
      config.baseFeeUpTo10lbs !== undefined
        ? Number(config.baseFeeUpTo10lbs)
        : 0;
    const cfgBase11To20 =
      config.baseFee11To20lbs !== undefined
        ? Number(config.baseFee11To20lbs)
        : 0;
    const cfgWeight =
      config.weightSurcharge !== undefined ? Number(config.weightSurcharge) : 0;
    const cfgLineItem =
      config.lineItemSurcharge !== undefined
        ? Number(config.lineItemSurcharge)
        : 0;
    const cfgPackage =
      config.packageSurcharge !== undefined
        ? Number(config.packageSurcharge)
        : 0;
    const cfgPiece =
      config.pieceSurcharge !== undefined ? Number(config.pieceSurcharge) : 0;
    const cfgCarton =
      config.cartonSurcharge !== undefined ? Number(config.cartonSurcharge) : 0;
    const cfgPallet =
      config.palletProcessingFee !== undefined
        ? Number(config.palletProcessingFee)
        : 0;
    const cfgSuppliedPalletFee =
      config.suppliedPalletFeeRate !== undefined
        ? Number(config.suppliedPalletFeeRate)
        : 0;
    const cfgRush =
      config.rushSurcharge !== undefined ? Number(config.rushSurcharge) : 0;
    const cfgIntl =
      config.internationalSurcharge !== undefined
        ? Number(config.internationalSurcharge)
        : 0;

    const activeWeightOz =
      isWeightMismatched && totalPackageWeightOz <= 16
        ? derivedItemWeightOz
        : totalPackageWeightOz;
    const weightLbs = activeWeightOz / 16;

    const lineItemsCount = items.length;
    const piecesCount = items.reduce(
      (sum, item) => sum + (Number(item.qty) || 0),
      0,
    );
    const packageCount = packages.length;
    const cartonCount = Number(cartoonsCount) || 0;
    const palletCount = Number(palletsCount) || 0;

    const baseFee = weightLbs <= 10 ? cfgBaseUpTo10 : cfgBase11To20;
    const weightSurcharge = weightLbs > 20 ? (weightLbs - 20) * cfgWeight : 0;
    const lineItemSurcharge =
      lineItemsCount > 3 ? (lineItemsCount - 3) * cfgLineItem : 0;
    const packageSurcharge =
      packageCount > 1 ? (packageCount - 1) * cfgPackage : 0;
    const pieceSurcharge = piecesCount * cfgPiece;
    const cartonSurcharge = cartonCount * cfgCarton;
    const palletFee = palletCount * cfgPallet;
    const suppliedPalletFeeRate = palletCount * cfgSuppliedPalletFee;

    const rushFee = isRushOrder ? cfgRush : 0;
    const isLocalIntl =
      address.country &&
      !["US", "USA", "UNITED STATES", "UNITED STATES OF AMERICA"].includes(
        address.country.toUpperCase().trim(),
      );
    const internationalFee = isLocalIntl ? cfgIntl : 0;

    const totalProcessingFee =
      baseFee +
      weightSurcharge +
      lineItemSurcharge +
      packageSurcharge +
      pieceSurcharge +
      cartonSurcharge +
      palletFee +
      suppliedPalletFeeRate +
      rushFee +
      internationalFee;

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
  }, [
    totalPackageWeightOz,
    derivedItemWeightOz,
    isWeightMismatched,
    items,
    packages.length,
    cartoonsCount,
    palletsCount,
    isRushOrder,
    address.country,
    customerCharges,
  ]);

  useEffect(() => {
    setNetSuiteSyncState({ synced: false, error: null });
    setPurchasedLabelId(null);
    setRecentSplitOrders([]);
    selectedRateMetaRef.current = null;
    userSelectedWarehouseRef.current = false;
    setFulfillmentData({
      shipFromId: "",
      isResidential: false,
      confirmation: "none",
    });
    if (isValidMongoId) dispatch(fetchOrderById(id));
    return () => {
      dispatch(clearCurrentOrder());
      dispatch(clearSelectedShipment());
    };
  }, [id, isValidMongoId, dispatch]);

  useEffect(() => {
    if (inventoryStatus === "idle") dispatch(fetchInventory());
  }, [inventoryStatus, dispatch]);

  useEffect(() => {
    if (usersStatus === "idle") dispatch(fetchUsers());
  }, [usersStatus, dispatch]);

  useEffect(() => {
    if (currentOrder?.division) {
      const divId = currentOrder.division._id || currentOrder.division;
      dispatch(fetchCarriers(divId));
      dispatch(fetchConfiguredFreightProviders(divId));
    }
  }, [currentOrder?.division, dispatch]);

  useEffect(() => {
    if (fulfillOpen && shipping?.carrierId) {
      const activeCarrier = carriersData.find(
        (c) => String(c._id) === String(shipping.carrierId),
      );
      if (activeCarrier && activeCarrier.shipStationId) {
        dispatch(fetchCarrierPackages(activeCarrier.shipStationId));
      }
    }
  }, [fulfillOpen, shipping?.carrierId, carriersData, dispatch]);

  useEffect(() => {
    const fetchLocations = async () => {
      setIsLoadingWarehouses(true);
      try {
        const res = await api.get("/shipstation/warehouses");
        let fetchedWarehouses = res?.data?.data?.warehouses || [];
        if (fetchedWarehouses.warehouses)
          fetchedWarehouses = fetchedWarehouses.warehouses;
        setWarehouses(fetchedWarehouses);
      } catch (err) {
        console.warn("ShipStation API Error:", err);
        toast.error("Could not load origin warehouses from ShipStation.");
      } finally {
        setIsLoadingWarehouses(false);
      }
    };
    fetchLocations();
  }, []);

  useEffect(() => {
    if (currentOrder) {
      const orderIsExternal =
        currentOrder.orderSource === "NETSUITE" ||
        currentOrder.orderSource === "WOOCOMMERCE";
      const orderHasLabel = Boolean(
        currentOrder?.shipstationDetails?.labelId ||
        currentOrder?.shipstationOrder?.labelId ||
        currentOrder?.shipstation?.labelId ||
        currentOrder?.shippingDetails?.trackingNumber,
      );

      setOrderStatus(currentOrder.status || "New");
      setSelectedUserId(currentOrder.user?._id || currentOrder.user || "");
      setCartoonsCount(currentOrder.shippingDetails?.cartoons || 0);
      setPalletsCount(currentOrder.shippingDetails?.pallets || 0);
      setManualAdjustmentOz(
        Number(currentOrder.shippingDetails?.manuallyAdjustedWeightOunces || 0),
      );
      setIsRushOrder(currentOrder.isRushOrder || false);

      // --- Map Timestamps to Local UI Inputs ---
      setShipmentCreatedAt(formatDatetimeLocal(currentOrder.shipmentCreatedAt));
      setShippedAt(formatDatetimeLocal(currentOrder.shippedAt));
      setDeliveredAt(formatDatetimeLocal(currentOrder.deliveredAt));
      setCancelledAt(formatDatetimeLocal(currentOrder.cancelledAt));

      const dbServiceCode = currentOrder.shippingDetails?.serviceCode || "";
      const dbShipStationId = currentOrder.shippingDetails?.shipStationId || "";
      const cachedMeta = selectedRateMetaRef.current;
      const matchesCachedSelection =
        cachedMeta &&
        String(cachedMeta.orderId) === String(currentOrder._id) &&
        cachedMeta.serviceCode === dbServiceCode &&
        (!dbShipStationId ||
          !cachedMeta.shipStationId ||
          normalizeSsId(cachedMeta.shipStationId) ===
            normalizeSsId(dbShipStationId));

      const resolvedServiceName =
        currentOrder.shippingDetails?.serviceName ||
        (matchesCachedSelection ? cachedMeta.serviceName : "") ||
        "";
      const resolvedAccountName =
        currentOrder.shippingDetails?.accountName ||
        (matchesCachedSelection ? cachedMeta.accountName : "") ||
        "";
      const resolvedPackageType =
        currentOrder.shippingDetails?.packages?.[0]?.packageCode ||
        (matchesCachedSelection ? cachedMeta.packageType : "") ||
        "";

      const dbShippingCost = Number(
        currentOrder.shippingDetails?.shippingCost || 0,
      );
      const resolvedShippingCost =
        orderIsExternal && !orderHasLabel && !resolvedServiceName
          ? 0
          : dbShippingCost > 0
            ? dbShippingCost
            : matchesCachedSelection && Number(cachedMeta.shippingCost) > 0
              ? Number(cachedMeta.shippingCost)
              : 0;

      setShipping({
        carrierId:
          currentOrder.shippingDetails?.carrierId?._id ||
          currentOrder.shippingDetails?.carrierId ||
          "",
        carrierType: currentOrder.shippingDetails?.carrierType || "",
        serviceCode: dbServiceCode,
        trackingNumber: currentOrder.shippingDetails?.trackingNumber || "",
        shippingCost: resolvedShippingCost,
        shipStationId:
          dbShipStationId ||
          (matchesCachedSelection ? cachedMeta.shipStationId : ""),
        serviceName: resolvedServiceName,
        accountName: resolvedAccountName,
        packageType: resolvedPackageType,
      });

      setAddress({
        name: currentOrder.shippingAddress?.recipientName || "",
        companyName: currentOrder.shippingAddress?.companyName || "",
        email: currentOrder.shippingAddress?.email || "",
        phone: currentOrder.shippingAddress?.phone || "",
        street: currentOrder.shippingAddress?.line1 || "",
        line2: currentOrder.shippingAddress?.line2 || "",
        city: currentOrder.shippingAddress?.city || "",
        state: currentOrder.shippingAddress?.state || "",
        zip: currentOrder.shippingAddress?.zip || "",
        country: currentOrder.shippingAddress?.country || "US",
      });

      setNotes(currentOrder.notes || "");

      const orderCustId =
        currentOrder.customer?._id || currentOrder.customer || null;

      const mappedItems =
        currentOrder.items?.map((i) => {
          const matchedStock = findMatchingInventoryItem(
            inventoryData,
            i.sku,
            orderCustId,
          );
          return {
            id: generateLocalId(),
            name: i.name,
            sku: i.sku,
            corporateSku: i.corporateSku || matchedStock?.corporateSku || "",
            orderLine:
              i.orderLine !== undefined && i.orderLine !== null
                ? Number(i.orderLine)
                : null,
            netSuiteItemId: i.netSuiteItemId || "",
            qty: i.quantity,
            price: i.unitPrice,
            weight: matchedStock?.weight ?? i.weight ?? 0,
            length: parsePositiveNum(
              matchedStock?.length,
              matchedStock?.dimensions?.length,
              matchedStock?.packageDimensions?.length,
              matchedStock?.shippingDimensions?.length,
              matchedStock?.itemLength,
              i.length,
              i.dimensions?.length,
            ),
            width: parsePositiveNum(
              matchedStock?.width,
              matchedStock?.dimensions?.width,
              matchedStock?.packageDimensions?.width,
              matchedStock?.shippingDimensions?.width,
              matchedStock?.itemWidth,
              i.width,
              i.dimensions?.width,
            ),
            height: parsePositiveNum(
              matchedStock?.height,
              matchedStock?.dimensions?.height,
              matchedStock?.packageDimensions?.height,
              matchedStock?.shippingDimensions?.height,
              matchedStock?.itemHeight,
              i.height,
              i.dimensions?.height,
            ),
          };
        }) || [];

      setItems(mappedItems);

      const defaultDims = deriveDefaultPackageDimensions(mappedItems);
      const hasInventoryDims = mappedItems.some(
        (m) =>
          Number(m.length) > 0 || Number(m.width) > 0 || Number(m.height) > 0,
      );
      const hasActiveShipment = Boolean(
        currentOrder?.shipstationDetails?.orderId &&
        String(
          currentOrder?.shipstationDetails?.orderStatus || "",
        ).toLowerCase() !== "cancelled",
      );

      if (
        currentOrder.shippingDetails?.packages &&
        currentOrder.shippingDetails.packages.length > 0
      ) {
        const pkgCount = currentOrder.shippingDetails.packages.length;
        const fallbackSingleOz =
          Number(currentOrder.shippingDetails?.totalWeightOunces) ||
          mappedItems.reduce(
            (acc, item) => acc + Number(item.weight) * Number(item.qty),
            0,
          ) ||
          16;

        setPackages(
          currentOrder.shippingDetails.packages.map((p) => {
            const pL = Number(p.length) || 0;
            const pW = Number(p.width) || 0;
            const pH = Number(p.height) || 0;
            const isPlaceholder = pL === 10 && pW === 10 && pH === 10;
            const shouldUseInventoryDims =
              hasInventoryDims &&
              pkgCount === 1 &&
              !hasActiveShipment &&
              isPlaceholder;

            return {
              id: generateLocalId(),
              packageCode: p.packageCode || "package",
              weightInOunces:
                Number(p.weightInOunces) > 0
                  ? Number(p.weightInOunces)
                  : pkgCount === 1
                    ? fallbackSingleOz
                    : 16,
              length: shouldUseInventoryDims
                ? defaultDims.length
                : pL > 0
                  ? pL
                  : defaultDims.length,
              width: shouldUseInventoryDims
                ? defaultDims.width
                : pW > 0
                  ? pW
                  : defaultDims.width,
              height: shouldUseInventoryDims
                ? defaultDims.height
                : pH > 0
                  ? pH
                  : defaultDims.height,
            };
          }),
        );
      } else {
        const calculatedOz =
          currentOrder.shippingDetails?.totalWeightOunces ||
          mappedItems.reduce(
            (acc, item) => acc + Number(item.weight) * Number(item.qty),
            0,
          );
        setPackages([
          {
            id: generateLocalId(),
            packageCode: "package",
            weightInOunces: calculatedOz > 0 ? calculatedOz : 16,
            length: defaultDims.length,
            width: defaultDims.width,
            height: defaultDims.height,
          },
        ]);
      }
    }
  }, [currentOrder, inventoryData]);

  // Helper: only send timestamps that are set, explicitly cleared, or overridden
  const buildLifecycleTimestampPayload = (overrides = {}) => {
    const entries = [
      ["shipmentCreatedAt", shipmentCreatedAt, currentOrder?.shipmentCreatedAt],
      ["shippedAt", shippedAt, currentOrder?.shippedAt],
      ["deliveredAt", deliveredAt, currentOrder?.deliveredAt],
      ["cancelledAt", cancelledAt, currentOrder?.cancelledAt],
    ];

    const payload = {};
    for (const [key, localVal, existingVal] of entries) {
      if (Object.prototype.hasOwnProperty.call(overrides, key)) {
        payload[key] = overrides[key];
      } else if (localVal) {
        payload[key] = new Date(localVal).toISOString();
      } else if (existingVal) {
        payload[key] = null;
      }
    }
    return payload;
  };

  const addPackage = () => {
    const defaultDims = deriveDefaultPackageDimensions(items);
    setPackages((prev) => [
      ...prev,
      {
        id: generateLocalId(),
        packageCode: "package",
        weightInOunces: 16,
        length: defaultDims.length,
        width: defaultDims.width,
        height: defaultDims.height,
      },
    ]);
  };
  const updatePackage = (pkgId, field, value) =>
    setPackages((prev) =>
      prev.map((p) => (p.id === pkgId ? { ...p, [field]: value } : p)),
    );
  const removePackage = (pkgId) =>
    setPackages((prev) => prev.filter((p) => p.id !== pkgId));

  const handleWeightChange = (pkgId, currentTotalOz, type, value) => {
    const numVal = value === "" ? "" : Number(value);
    const currentLbs = Math.floor((Number(currentTotalOz) || 0) / 16);
    const currentOz = (Number(currentTotalOz) || 0) % 16;

    let newTotal = 0;
    if (type === "lbs") {
      newTotal = (numVal === "" ? 0 : numVal * 16) + currentOz;
    } else {
      newTotal = currentLbs * 16 + (numVal === "" ? 0 : numVal);
    }

    updatePackage(pkgId, "weightInOunces", newTotal);
  };

  // --- SPLIT SHIPMENT HANDLER ---
  const handleSplitShipmentSubmit = async (shipmentsPayload) => {
    if (!currentOrder?._id) return;
    setIsSplittingShipment(true);
    try {
      const result = await dispatch(
        splitShipStationShipment({
          orderId: currentOrder._id,
          shipments: shipmentsPayload,
        }),
      ).unwrap();

      const createdChildren = Array.isArray(result?.childOrders)
        ? result.childOrders
        : [];

      setRecentSplitOrders(createdChildren);
      setSplitModalOpen(false);
      selectedRateMetaRef.current = null;

      const createdLabels = createdChildren
        .map((c) => c.orderNumber)
        .filter(Boolean)
        .join(", ");

      toast.success(
        createdChildren.length > 0
          ? `Shipment split! Created ${createdLabels}.`
          : "Shipment split successfully.",
      );

      dispatch(invalidateShipStationShipmentCache());
      await dispatch(fetchOrderById(currentOrder._id));
      dispatch(fetchOrders({}));

      if (ssOrderId) {
        dispatch(
          fetchShipStationShipmentById({
            shipmentId: ssOrderId,
            forceRefresh: true,
          }),
        );
      }
    } catch (err) {
      toast.error("Failed to split shipment", {
        description:
          typeof err === "string" ? err : err?.message || "Unknown error",
      });
    } finally {
      setIsSplittingShipment(false);
    }
  };

  // Manual retry / push fulfillment to NetSuite (sends exact mapped NetSuite products & ALL tracking numbers, WITHOUT shippingCost)
  const handleSyncToNetSuite = async () => {
    const orderIdOrTranId = nsOrderLookupKey;
    const rawTracking = String(
      shipping.trackingNumber ||
        currentOrder?.shippingDetails?.trackingNumber ||
        "",
    ).trim();

    if (!isNetSuiteOrder || !orderIdOrTranId) {
      return toast.warning("This order is not linked to a NetSuite reference.");
    }

    // Parse single or multiple tracking numbers (comma, semicolon, or newline separated)
    const trackingList = [
      ...new Set(
        rawTracking
          .split(/[,;\n]+/)
          .map((t) => t.trim())
          .filter(Boolean),
      ),
    ];

    if (trackingList.length === 0) {
      return toast.warning(
        "Add at least one tracking number before syncing to NetSuite.",
      );
    }

    const nsItemsPayload = buildNetSuiteLineItemsPayload();

    // Pair each tracking number with its corresponding package weight (falls back to even split)
    const fallbackPerBoxOz =
      (Number(finalPayloadWeightOz) ||
        Number(currentOrder?.shippingDetails?.totalWeightOunces || 0) ||
        16) / trackingList.length;

    const netSuitePackages = trackingList.map((tn, idx) => {
      const boxOz = Number(packages[idx]?.weightInOunces) || fallbackPerBoxOz;
      return {
        trackingNumber: tn,
        weightLbs: Number(Math.max(boxOz / 16, 0.1).toFixed(2)),
        description: `Box ${idx + 1}`,
      };
    });

    const fulfillmentPayload = {
      shipStatus: "C",
      trackingNumber: trackingList[0],
      trackingNumbers: trackingList,
      packages: netSuitePackages,
      totalWeightOunces:
        Number(finalPayloadWeightOz) ||
        Number(currentOrder?.shippingDetails?.totalWeightOunces || 0),
      shipDate: (shippedAt ? new Date(shippedAt) : new Date())
        .toISOString()
        .split("T")[0],
      carrierType:
        shipping.carrierType ||
        currentOrder?.shippingDetails?.carrierType ||
        "",
      memo: `Shipped via COBRA (${currentOrder?.orderNumber || "N/A"})`,
      locationId: 586,
      ...(nsItemsPayload.length > 0 ? { items: nsItemsPayload } : {}),
    };

    try {
      const syncPromise = dispatch(
        fulfillNetSuiteOrder({ orderIdOrTranId, fulfillmentPayload }),
      ).unwrap();

      toast.promise(syncPromise, {
        loading: `Syncing ${trackingList.length} tracking number(s) to NetSuite (${orderIdOrTranId})...`,
        success: `NetSuite order ${orderIdOrTranId} marked Shipped with ${trackingList.length} tracking number(s)!`,
        error: (err) => `NetSuite sync failed: ${err}`,
      });

      await syncPromise;
      setNetSuiteSyncState({ synced: true, error: null });
      dispatch(invalidateNetSuiteCache());
      dispatch(
        fetchNetSuiteOrderFulfillments({
          orderIdOrTranId,
          forceRefresh: true,
        }),
      );
    } catch (err) {
      setNetSuiteSyncState({
        synced: false,
        error:
          typeof err === "string"
            ? err
            : err?.message || "NetSuite fulfillment sync failed.",
      });
    }
  };

  // Delete/void a linked NetSuite Item Fulfillment (e.g. after voiding a shipping label)
  const handleDeleteNetSuiteFulfillment = async (fulfillmentId, tranId) => {
    if (
      !window.confirm(
        `Delete Item Fulfillment ${tranId || fulfillmentId} in NetSuite? This will reopen the order lines in NetSuite.`,
      )
    ) {
      return;
    }

    try {
      const actionPromise = dispatch(
        deleteNetSuiteFulfillment({
          fulfillmentId,
          orderId: nsOrderLookupKey,
        }),
      ).unwrap();

      toast.promise(actionPromise, {
        loading: `Deleting NetSuite Item Fulfillment ${tranId || fulfillmentId}...`,
        success: "Item Fulfillment deleted from NetSuite.",
        error: (err) => `Delete failed: ${err}`,
      });

      await actionPromise;
      setNetSuiteSyncState({ synced: false, error: null });
      dispatch(invalidateNetSuiteCache());
      dispatch(
        fetchNetSuiteOrderFulfillments({
          orderIdOrTranId: nsOrderLookupKey,
          forceRefresh: true,
        }),
      );
    } catch (err) {
      console.error(err);
    }
  };

  // Fires instantly when the "Save Metrics" button is pressed inside the ShippingPanel modal
  const handleDirectSaveMetrics = async (
    newTotalWeightOz,
    newTotalBoxes,
    newCartons,
    newPallets,
    newDimensions = null,
    explicitPackages = null,
  ) => {
    const newManualAdjustment =
      derivedItemWeightOz > 0
        ? Number((newTotalWeightOz - derivedItemWeightOz).toFixed(2))
        : 0;
    const defaultDims = deriveDefaultPackageDimensions(items);

    
    let currentPkgs = [];

    if (Array.isArray(explicitPackages) && explicitPackages.length > 0) {
      currentPkgs = explicitPackages.map((p) => ({
        id: p.id || generateLocalId(),
        packageCode: p.packageCode || "package",
        weightInOunces: Number(p.weightInOunces) || 16,
        length: Number(p.length) > 0 ? Number(p.length) : defaultDims.length,
        width: Number(p.width) > 0 ? Number(p.width) : defaultDims.width,
        height: Number(p.height) > 0 ? Number(p.height) : defaultDims.height,
      }));
    } else {
      const resolvedLength =
        newDimensions && Number(newDimensions.length) > 0
          ? Number(newDimensions.length)
          : null;
      const resolvedWidth =
        newDimensions && Number(newDimensions.width) > 0
          ? Number(newDimensions.width)
          : null;
      const resolvedHeight =
        newDimensions && Number(newDimensions.height) > 0
          ? Number(newDimensions.height)
          : null;

      currentPkgs = [...packages];

      if (newTotalBoxes !== currentPkgs.length) {
        if (newTotalBoxes > currentPkgs.length) {
          const diff = newTotalBoxes - currentPkgs.length;
          for (let i = 0; i < diff; i++) {
            currentPkgs.push({
              id: generateLocalId(),
              packageCode: "package",
              weightInOunces: 0,
              length: resolvedLength ?? defaultDims.length,
              width: resolvedWidth ?? defaultDims.width,
              height: resolvedHeight ?? defaultDims.height,
            });
          }
        } else if (newTotalBoxes > 0) {
          currentPkgs = currentPkgs.slice(0, newTotalBoxes);
        }
      }

      const weightPerBox =
        newTotalBoxes > 0 ? newTotalWeightOz / newTotalBoxes : newTotalWeightOz;

      currentPkgs = currentPkgs.map((p) => ({
        ...p,
        weightInOunces: Number(weightPerBox.toFixed(2)),
        length: resolvedLength ?? (Number(p.length) || defaultDims.length),
        width: resolvedWidth ?? (Number(p.width) || defaultDims.width),
        height: resolvedHeight ?? (Number(p.height) || defaultDims.height),
      }));
    }

    const computedTotalOz = Number(
      currentPkgs
        .reduce((sum, p) => sum + (Number(p.weightInOunces) || 0), 0)
        .toFixed(2),
    );

    setPackages(currentPkgs);
    setCartoonsCount(newCartons);
    setPalletsCount(newPallets);
    setManualAdjustmentOz(newManualAdjustment);

    const payload = {
      shippingDetails: buildShippingDetailsPayload(currentPkgs, {
        cartoons: Number(newCartons) || 0,
        pallets: Number(newPallets) || 0,
        totalBoxes: currentPkgs.length,
        totalWeightOunces: computedTotalOz,
        manuallyAdjustedWeightOunces: newManualAdjustment,
      }),
    };

    try {
      await dispatch(
        updateOrder({ id: currentOrder._id, updateData: payload }),
      ).unwrap();

      // Push updated box weights & dimensions directly to ShipStation if linked to a pending shipment
      if (canSyncShipStationOnSave) {
        setIsSyncingShipStation(true);
        try {
          const shipstationUpdatePayload = {
            packages: currentPkgs.map((p) => ({
              packageCode: p.packageCode || "package",
              weightInOunces: Number(p.weightInOunces) || 16,
              length: Number(p.length) || 10,
              width: Number(p.width) || 10,
              height: Number(p.height) || 10,
            })),
            isResidential: fulfillmentData.isResidential,
            shipFromId: fulfillmentData.shipFromId,
            confirmation: fulfillmentData.confirmation || "none",
            shippingAddress: buildLiveShippingAddressPayload(),
            carrierId: shipping.carrierId,
            shipStationId: shipping.shipStationId,
            carrierCode: shipping.carrierType,
            serviceCode: shipping.serviceCode,
            cartoons: Number(newCartons) || 0,
            pallets: Number(newPallets) || 0,
            totalBoxes: currentPkgs.length,
            totalWeightOunces: computedTotalOz,
            processingFees: processingFeesPreview,
          };

          const ssRes = await api.put(
            `/shipstation/shipments/${currentOrder._id}`,
            shipstationUpdatePayload,
          );

          const updatedShipmentId =
            ssRes.data?.data?.order?.shipstationDetails?.orderId || ssOrderId;

          dispatch(invalidateShipStationShipmentCache());
          if (updatedShipmentId) {
            dispatch(
              fetchShipStationShipmentById({
                shipmentId: updatedShipmentId,
                forceRefresh: true,
              }),
            );
          }

          toast.success("Shipment metrics saved and synced to ShipStation.");
        } catch (ssError) {
          const ssErrMsg =
            ssError?.response?.data?.message ||
            ssError?.message ||
            "ShipStation rejected the metrics update.";
          toast.warning(
            "Metrics saved in COBRA, but ShipStation update failed.",
            {
              description: ssErrMsg,
            },
          );
        } finally {
          setIsSyncingShipStation(false);
        }
      } else {
        toast.success("Shipment metrics safely saved to database.");
      }

      dispatch(fetchOrderById(currentOrder._id));
    } catch (error) {
      toast.error(`Failed to save metrics: ${error}`);
    }
  };

  const handlePrintDocsAndPick = async () => {
    setIsGeneratingDocs(true);
    try {
      const doc = new jsPDF();

      doc.setFontSize(16);
      doc.setTextColor(0, 0, 0);
      doc.setFont("helvetica", "bold");
      doc.text("PICKING LIST", 14, 20);

      doc.setLineWidth(0.5);
      doc.setDrawColor(0, 0, 0);
      doc.line(14, 22, 196, 22);

      doc.setFontSize(10);
      doc.setFont("helvetica", "normal");
      doc.setTextColor(50, 50, 50);
      doc.text(`Order Ref: ${currentOrder.orderNumber}`, 14, 28);
      doc.text(
        `Date Printed: ${new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}`,
        14,
        33,
      );

      const pickingRows = items.map((item) => {
        const invItem = findMatchingInventoryItem(
          inventoryData,
          item.sku,
          orderCustomerId,
        );
        let locationStr = "";
        if (
          invItem?.locations &&
          Array.isArray(invItem.locations) &&
          invItem.locations.length > 0
        ) {
          locationStr = invItem.locations
            .map((loc) => loc.designation || loc.name || "")
            .filter(Boolean)
            .join(", ");
        }
        if (!locationStr && invItem?.locationString) {
          locationStr = invItem.locationString;
        }

        return [
          " [    ] ",
          locationStr || "",
          item.sku,
          item.name,
          item.qty.toString(),
        ];
      });

      autoTable(doc, {
        startY: 40,
        head: [
          ["Picked", "Location", "SKU", "Item Description", "Qty Required"],
        ],
        body: pickingRows,
        theme: "grid",
        headStyles: {
          fillColor: [240, 240, 240],
          textColor: 20,
          fontStyle: "bold",
          lineWidth: 0.1,
        },
        columnStyles: {
          0: { cellWidth: 20, halign: "center", fontStyle: "bold" },
          1: { cellWidth: 30, halign: "center" },
          4: { halign: "center", fontStyle: "bold" },
        },
        styles: {
          fontSize: 9,
          cellPadding: 4,
          textColor: 20,
          font: "helvetica",
        },
      });

      doc.addPage();

      const customerName =
        currentOrder.customer?.customerName || "Customer Order";
      const divisionName =
        currentOrder.division?.divisionName || "Custom Division";
      const orderNo = currentOrder.orderNumber || "N/A";
      const orderDate = currentOrder.createdAt
        ? new Date(currentOrder.createdAt).toLocaleDateString("en-GB", {
            day: "2-digit",
            month: "short",
            year: "numeric",
          })
        : "N/A";
      const shipVia =
        `${shipping.carrierType || ""} ${shipping.serviceCode || ""}`.trim() ||
        "UPS - Ground";
      const phone = address.phone || currentOrder.customer?.contactNumber || "";

      doc.setFontSize(14);
      doc.setTextColor(0, 0, 0);
      doc.setFont("helvetica", "bold");
      doc.text(`${customerName.toUpperCase()} - ${divisionName}`, 14, 20);

      const rightColKeyX = 160;
      const rightColValX = 162;
      let rightY = 20;

      doc.setFontSize(9);
      doc.setFont("helvetica", "bold");
      doc.text(`Order ID:`, rightColKeyX, rightY, { align: "right" });
      doc.setFont("helvetica", "normal");
      doc.text(orderNo, rightColValX, rightY);
      rightY += 5;

      doc.setFont("helvetica", "bold");
      doc.text(`Order Type:`, rightColKeyX, rightY, { align: "right" });
      doc.setFont("helvetica", "normal");
      doc.text(currentOrder.orderType || "WEBORD", rightColValX, rightY);
      rightY += 5;

      doc.setFont("helvetica", "bold");
      doc.text(`Ordered:`, rightColKeyX, rightY, { align: "right" });
      doc.setFont("helvetica", "normal");
      doc.text(orderDate, rightColValX, rightY);
      rightY += 5;

      doc.setFont("helvetica", "bold");
      doc.text(`Ship Via:`, rightColKeyX, rightY, { align: "right" });
      doc.setFont("helvetica", "normal");
      doc.text(shipVia, rightColValX, rightY);

      const addressBlockY = 55;
      doc.setFontSize(10);

      doc.setFont("helvetica", "bold");
      doc.text("SHIP FROM:", 14, addressBlockY);
      doc.setFont("helvetica", "normal");
      doc.text("MI-KRO Industries", 40, addressBlockY + 5);
      doc.text("1509 RT 38, Unit 9", 40, addressBlockY + 10);
      doc.text("Hainesport, NJ 08036 US", 40, addressBlockY + 15);
      doc.text("Phone: 609-694-0521", 40, addressBlockY + 20);
      doc.text("Email: mike@mi-krologistics.com", 40, addressBlockY + 25);

      doc.setFont("helvetica", "bold");
      doc.text("SHIP TO:", 110, addressBlockY);
      doc.setFont("helvetica", "normal");

      let currentYOffset = addressBlockY;
      const recipientName = address.name;
      const companyName = address.companyName;

      if (companyName) {
        doc.text(`${companyName}`, 130, currentYOffset);
        currentYOffset += 5;
      }
      doc.text(
        `${companyName ? "c/o " : ""}${recipientName}`,
        130,
        currentYOffset,
      );
      currentYOffset += 5;

      doc.text(
        `${address.street || ""} ${address.line2 || ""}`.trim(),
        130,
        currentYOffset,
      );
      currentYOffset += 5;

      doc.text(
        `${address.city || ""}, ${address.state || ""} ${address.zip || ""}`.trim(),
        130,
        currentYOffset,
      );
      currentYOffset += 5;

      doc.text(address.country || "US", 130, currentYOffset);

      if (phone) {
        currentYOffset += 5;
        doc.setFont("helvetica", "bold");
        doc.text("Phone:", 110, currentYOffset);
        doc.setFont("helvetica", "normal");
        doc.text(phone, 130, currentYOffset);
      }

      let commentsY = 95;
      doc.setFontSize(9);
      doc.setFont("helvetica", "bold");
      doc.text("Comments:", 14, commentsY);

      if (notes) {
        doc.setFont("helvetica", "normal");
        const splitNotes = doc.splitTextToSize(notes, 150);
        doc.text(splitNotes, 40, commentsY);
        commentsY += splitNotes.length * 5;
      } else {
        commentsY += 5;
      }

      const tableRows = items.map((item) => {
        const qtyStr = (item.qty || 0).toString();
        return [item.sku, item.name, qtyStr, qtyStr, qtyStr];
      });

      autoTable(doc, {
        startY: commentsY + 5,
        head: [
          [
            "Item Code / Lot(s) #",
            "Description",
            "Qty.\nPicked",
            "Qty.\nOrdered",
            "Qty.\nShipped",
          ],
        ],
        body: tableRows,
        theme: "plain",
        headStyles: {
          fontStyle: "bold",
          textColor: 0,
          halign: "left",
          borderBottomColor: 0,
          borderBottomWidth: 0.5,
        },
        styles: {
          fontSize: 9,
          cellPadding: 3,
          textColor: 20,
          font: "helvetica",
        },
        columnStyles: {
          0: { cellWidth: 45 },
          1: { cellWidth: "auto" },
          2: { cellWidth: 20, halign: "center" },
          3: { cellWidth: 20, halign: "center" },
          4: { cellWidth: 20, halign: "center" },
        },
        willDrawCell: function (data) {
          if (data.row.section === "body") {
            doc.setDrawColor(200, 200, 200);
            doc.setLineWidth(0.1);
            doc.line(
              data.cell.x,
              data.cell.y + data.cell.height,
              data.cell.x + data.cell.width,
              data.cell.y + data.cell.height,
            );
          }
        },
      });

      const finalY = doc.lastAutoTable.finalY + 15;
      doc.setDrawColor(0);
      doc.setLineWidth(0.5);
      doc.rect(55, finalY, 100, 8);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(10);
      doc.text("*** THANK YOU FOR YOUR ORDER! ***", 105, finalY + 5.5, {
        align: "center",
      });

      doc.setLineWidth(1.5);
      doc.line(14, 280, 196, 280);

      doc.autoPrint();
      const blobUrl = doc.output("bloburl");
      window.open(blobUrl, "_blank");

      if (!shipping.trackingNumber) {
        const res = await dispatch(
          updateOrder({
            id: currentOrder._id,
            updateData: { status: "Picked" },
          }),
        ).unwrap();
        const updatedOrder = res?.data?.order || res?.order || res;

        setOrderStatus("Picked");
        applyOrderTimestamps(updatedOrder);
        if (!updatedOrder?.shipmentCreatedAt && !shipmentCreatedAt) {
          setShipmentCreatedAt(formatDatetimeLocal(new Date().toISOString()));
        }
        dispatch(fetchOrderById(currentOrder._id));
        toast.success("Documents generated and order marked as Picked.");
      } else {
        toast.success("Documents generated successfully.");
      }
    } catch (error) {
      console.error(error);
      toast.error("Failed to generate documents or update order.");
    } finally {
      setIsGeneratingDocs(false);
    }
  };

  const handleSaveOrder = async () => {
    setIsSaving(true);
    const isChangingToCancelled =
      orderStatus === "Cancelled" && currentOrder?.status !== "Cancelled";

    const isDomestic = [
      "US",
      "USA",
      "UNITED STATES",
      "UNITED STATES OF AMERICA",
    ].includes((address.country || "").toUpperCase().trim());
    if (address.state.trim().length !== 2 && isDomestic) {
      setIsSaving(false);
      return toast.error(
        "State must be exactly a 2-character code (e.g., NY, CA). Please use the dropdown selector.",
      );
    }

    try {
      const originalItems = currentOrder.items || [];
      const inventoryUpdates = [];

      for (const currentItem of items) {
        const originalItem = originalItems.find(
          (o) => o.sku === currentItem.sku,
        );
        const originalQty = originalItem ? Number(originalItem.quantity) : 0;
        const newQty = Number(currentItem.qty);

        if (newQty !== originalQty) {
          const matchedStockItem = findMatchingInventoryItem(
            inventoryData,
            currentItem.sku,
            orderCustomerId,
          );
          if (matchedStockItem) {
            const currentStock = Number(matchedStockItem.available) || 0;
            const diff = newQty - originalQty;
            const newStockLevel = currentStock - diff;

            inventoryUpdates.push(
              dispatch(
                updateInventory({
                  id: matchedStockItem._id,
                  inventoryData: { available: newStockLevel },
                }),
              ).unwrap(),
            );
          }
        }
      }

      for (const originalItem of originalItems) {
        const stillExists = items.find((i) => i.sku === originalItem.sku);
        if (!stillExists) {
          const matchedStockItem = findMatchingInventoryItem(
            inventoryData,
            originalItem.sku,
            orderCustomerId,
          );
          if (matchedStockItem) {
            const currentStock = Number(matchedStockItem.available) || 0;
            const restoredStockLevel =
              currentStock + Number(originalItem.quantity);

            inventoryUpdates.push(
              dispatch(
                updateInventory({
                  id: matchedStockItem._id,
                  inventoryData: { available: restoredStockLevel },
                }),
              ).unwrap(),
            );
          }
        }
      }

      if (inventoryUpdates.length > 0) {
        await Promise.all(inventoryUpdates);
        dispatch(fetchInventory());
      }
    } catch (err) {
      toast.error("Failed to synchronize inventory adjustments.");
      setIsSaving(false);
      return;
    }

    // Preserve exact user/Rate Browser package weights and NetSuite item mapping metadata
    const payloadPackages = [...packages];
    const liveShippingAddress = buildLiveShippingAddressPayload();

    const payload = {
      status: orderStatus,
      isRushOrder: isRushOrder,
      ...(selectedUserId ? { user: selectedUserId } : { user: null }),

      ...buildLifecycleTimestampPayload(),

      notes: notes,
      shippingAddress: liveShippingAddress,
      shippingDetails: buildShippingDetailsPayload(payloadPackages),
      processingFees: processingFeesPreview,
      items: items.map((item) => ({
        sku: item.sku,
        ...(item.corporateSku ? { corporateSku: item.corporateSku } : {}),
        ...(item.orderLine !== undefined && item.orderLine !== null
          ? { orderLine: Number(item.orderLine) }
          : {}),
        ...(item.netSuiteItemId ? { netSuiteItemId: item.netSuiteItemId } : {}),
        name: item.name,
        quantity: Number(item.qty),
        unitPrice: Number(item.price),
        totalPrice: Number(item.qty) * Number(item.price),
        weight: Number(item.weight),
      })),
    };

    try {
      const res = await dispatch(
        updateOrder({ id: currentOrder._id, updateData: payload }),
      ).unwrap();
      const updatedOrder = res?.data?.order || res?.order || res;
      applyOrderTimestamps(updatedOrder);

      if (isChangingToCancelled) {
        dispatch(fetchInventory());
        dispatch(invalidateShipStationShipmentCache());
        toast.success(
          "Order cancelled. Items returned to stock and shipment reversed.",
        );
      } else if (canSyncShipStationOnSave) {
        // Push saved COBRA changes directly to the linked pending ShipStation shipment
        setIsSyncingShipStation(true);
        try {
          const shipstationUpdatePayload = {
            packages: payloadPackages.map((p) => ({
              packageCode: p.packageCode || "package",
              weightInOunces: Number(p.weightInOunces) || 16,
              length: Number(p.length) || 10,
              width: Number(p.width) || 10,
              height: Number(p.height) || 10,
            })),
            isResidential: fulfillmentData.isResidential,
            shipFromId: fulfillmentData.shipFromId,
            confirmation: fulfillmentData.confirmation || "none",
            shippingAddress: liveShippingAddress,
            carrierId: shipping.carrierId,
            shipStationId: shipping.shipStationId,
            carrierCode: shipping.carrierType,
            serviceCode: shipping.serviceCode,
            cartoons: Number(cartoonsCount) || 0,
            pallets: Number(palletsCount) || 0,
            totalBoxes: payloadPackages.length,
            totalWeightOunces: finalPayloadWeightOz,
            processingFees: processingFeesPreview,
          };

          const ssRes = await api.put(
            `/shipstation/shipments/${currentOrder._id}`,
            shipstationUpdatePayload,
          );

          const updatedShipmentId =
            ssRes.data?.data?.order?.shipstationDetails?.orderId || ssOrderId;

          dispatch(invalidateShipStationShipmentCache());
          if (updatedShipmentId) {
            dispatch(
              fetchShipStationShipmentById({
                shipmentId: updatedShipmentId,
                forceRefresh: true,
              }),
            );
          }

          toast.success("Order saved and synced to ShipStation.");
        } catch (ssError) {
          const ssErrMsg =
            ssError?.response?.data?.message ||
            ssError?.message ||
            "ShipStation rejected the shipment update.";
          toast.warning(
            "Order saved in COBRA, but ShipStation update failed.",
            {
              description: ssErrMsg,
            },
          );
        } finally {
          setIsSyncingShipStation(false);
        }
      } else {
        toast.success("Order saved successfully.");
      }

      dispatch(fetchOrderById(currentOrder._id));
    } catch (error) {
      toast.error(`Failed to save order: ${error}`);
    } finally {
      setIsSyncingShipStation(false);
      setIsSaving(false);
    }
  };

  const handleCancelOrder = async () => {
    if (
      !window.confirm(
        "Are you sure you want to cancel this entire order? This will restock items and void any labels.",
      )
    )
      return;
    setIsCancellingOrder(true);

    const nowIso = new Date().toISOString();

    const payload = {
      status: "Cancelled",
      isRushOrder: isRushOrder,
      ...(selectedUserId ? { user: selectedUserId } : { user: null }),

      ...buildLifecycleTimestampPayload({ cancelledAt: nowIso }),

      notes: notes,
      shippingAddress: buildLiveShippingAddressPayload(),
      shippingDetails: buildShippingDetailsPayload(packages),
      processingFees: processingFeesPreview,
      items: items.map((item) => ({
        sku: item.sku,
        ...(item.corporateSku ? { corporateSku: item.corporateSku } : {}),
        ...(item.orderLine !== undefined && item.orderLine !== null
          ? { orderLine: Number(item.orderLine) }
          : {}),
        ...(item.netSuiteItemId ? { netSuiteItemId: item.netSuiteItemId } : {}),
        name: item.name,
        quantity: Number(item.qty),
        unitPrice: Number(item.price),
        totalPrice: Number(item.qty) * Number(item.price),
        weight: Number(item.weight),
      })),
    };

    try {
      const res = await dispatch(
        updateOrder({ id: currentOrder._id, updateData: payload }),
      ).unwrap();
      const updatedOrder = res?.data?.order || res?.order || res;
      dispatch(fetchInventory());
      setOrderStatus("Cancelled");
      applyOrderTimestamps(updatedOrder);
      setCancelledAt(formatDatetimeLocal(updatedOrder?.cancelledAt || nowIso));
      dispatch(invalidateShipStationShipmentCache());
      dispatch(fetchOrderById(currentOrder._id));
      toast.success("Order cancelled. Items returned to stock.");
    } catch (error) {
      toast.error(`Failed to cancel order: ${error}`);
    } finally {
      setIsCancellingOrder(false);
    }
  };

  const handleDeleteOrder = async () => {
    if (
      !window.confirm("Are you sure you want to permanently delete this order?")
    )
      return;
    setIsDeleting(true);

    const safeToDeleteStatus = ["shipped", "delivered", "cancelled", "billed"];
    const currentStatus = currentOrder?.status?.toLowerCase() || "new";
    const needsRestock = !safeToDeleteStatus.includes(currentStatus);

    try {
      await api.delete(`/orders/${currentOrder._id}`);
      if (needsRestock) dispatch(fetchInventory());

      toast.success(
        needsRestock
          ? "Order deleted and items returned to stock."
          : "Order deleted successfully.",
      );
      navigate("/orders");
    } catch (error) {
      toast.error(
        `Failed to delete order: ${error.response?.data?.message || error.message}`,
      );
    } finally {
      setIsDeleting(false);
    }
  };

  const handleCreateShipmentSubmit = async (modalCartoonsCount) => {
    if (orderStatus !== "Picked")
      return toast.warning(
        "Order status must be 'Picked' before you can create a shipment.",
      );
    if (
      (!shipping.carrierType && !shipping.shipStationId) ||
      !shipping.serviceCode
    ) {
      return toast.warning(
        "Please configure shipping carrier and service code on the order.",
      );
    }
    if (!fulfillmentData.shipFromId)
      return toast.warning("Please select a Ship From warehouse location.");

    setIsCreatingShipment(true);

    const activeCartons =
      Number(modalCartoonsCount) || Number(cartoonsCount) || 0;
    const liveShippingAddress = buildLiveShippingAddressPayload();

    const shipstationPayload = {
      packages: packages.map((p) => ({
        packageCode: p.packageCode || "package",
        weightInOunces: Number(p.weightInOunces),
        length: Number(p.length),
        width: Number(p.width),
        height: Number(p.height),
      })),
      isResidential: fulfillmentData.isResidential,
      shipFromId: fulfillmentData.shipFromId,
      confirmation: fulfillmentData.confirmation || "none",
      shippingAddress: liveShippingAddress,
      carrierId: shipping.carrierId,
      shipStationId: shipping.shipStationId,
      carrierCode: shipping.carrierType,
      serviceCode: shipping.serviceCode,
      cartoons: activeCartons,
      pallets: Number(palletsCount) || 0,
      totalBoxes: packages.length,
      totalWeightOunces: finalPayloadWeightOz,
      processingFees: processingFeesPreview,
    };

    const updatePayload = {
      status: "Picked",
      shipmentCreatedAt: shipmentCreatedAt
        ? new Date(shipmentCreatedAt).toISOString()
        : new Date().toISOString(),
      shippingAddress: liveShippingAddress,
      shippingDetails: buildShippingDetailsPayload(packages, {
        cartoons: activeCartons,
        pallets: Number(palletsCount) || 0,
      }),
    };

    try {
      await dispatch(
        updateOrder({ id: currentOrder._id, updateData: updatePayload }),
      ).unwrap();

      let updatedOrder = null;

      if (isShipStationCancelled) {
        const res = await api.put(
          `/shipstation/shipments/${currentOrder._id}`,
          shipstationPayload,
        );
        updatedOrder = res.data?.data?.order || null;
        const wasUpdatedInPlace = res.data?.data?.wasUpdatedInPlace;
        toast.success(
          wasUpdatedInPlace
            ? "Cancelled ShipStation shipment updated and set to pending."
            : `Shipment recreated as ${updatedOrder?.orderNumber || "pending"} in ShipStation.`,
        );
      } else {
        const res = await dispatch(
          createOrderShipment({
            orderId: currentOrder._id,
            fulfillmentData: shipstationPayload,
          }),
        ).unwrap();
        updatedOrder = res?.data?.order || res?.order || null;
        toast.success("Shipment successfully created in ShipStation.");
      }

      dispatch(invalidateShipStationShipmentCache());
      setCreateShipmentModalOpen(false);

      const refreshedRes = await dispatch(
        fetchOrderById(currentOrder._id),
      ).unwrap();
      const refreshedOrder =
        refreshedRes?.data?.order ||
        refreshedRes?.order ||
        refreshedRes ||
        updatedOrder;
      const newShipmentId =
        refreshedOrder?.shipstationDetails?.orderId ||
        updatedOrder?.shipstationDetails?.orderId;

      if (newShipmentId) {
        dispatch(
          fetchShipStationShipmentById({
            shipmentId: newShipmentId,
            forceRefresh: true,
          }),
        );
      }

      dispatch(fetchOrders({}));
    } catch (error) {
      const errMsg =
        error?.response?.data?.message ||
        (typeof error === "string" ? error : error.message);
      toast.error("Failed to create shipment", { description: errMsg });
    } finally {
      setIsCreatingShipment(false);
    }
  };

  const handleGenerateLabel = async () => {
    if (!fulfillmentData.shipFromId)
      return toast.warning("Please select a Ship From warehouse location.");

    setIsGeneratingLabel(true);
    const liveShippingAddress = buildLiveShippingAddressPayload();

    const payload = {
      isResidential: fulfillmentData.isResidential,
      shipFromId: fulfillmentData.shipFromId,
      confirmation: fulfillmentData.confirmation || "none",
      shippingAddress: liveShippingAddress,
      quotedShippingCost: Number(shipping.shippingCost || 0),
      carrierId: shipping.carrierId,
      shipStationId: shipping.shipStationId,
      packages: packages.map((p) => ({
        packageCode: p.packageCode || "package",
        weightInOunces: Number(p.weightInOunces),
        length: Number(p.length),
        width: Number(p.width),
        height: Number(p.height),
      })),
      carrierCode: shipping.carrierType,
      serviceCode: shipping.serviceCode,
      cartoons: Number(cartoonsCount) || 0,
      pallets: Number(palletsCount) || 0,
      totalBoxes: packages.length,
      weightInOunces: finalPayloadWeightOz,
      totalWeightOunces: finalPayloadWeightOz,
      processingFees: processingFeesPreview,
      ...(isNetSuiteOrder
        ? { netSuiteItems: buildNetSuiteLineItemsPayload() }
        : {}),
    };

    try {
      const rawRes = await dispatch(
        generateOrderLabel({
          orderId: currentOrder._id,
          fulfillmentData: payload,
        }),
      ).unwrap();
      const response = rawRes.data || rawRes;
      setFulfillOpen(false);

      let labelDownloaded = false;

      if (response.labelData) {
        try {
          downloadBase64PDF(
            response.labelData,
            `Label_${currentOrder.orderNumber || "Order"}.pdf`,
          );
          labelDownloaded = true;
        } catch (e) {
          console.error("Failed standard decode, falling back.");
        }
      }

      if (!labelDownloaded && response.labelUrl) {
        window.open(response.labelUrl, "_blank");
        labelDownloaded = true;
      }

      if (!labelDownloaded) {
        try {
          const fetchRaw = await dispatch(
            downloadPurchasedLabel(currentOrder._id),
          ).unwrap();
          const fetchRes = fetchRaw.data || fetchRaw;
          if (fetchRes.labelData) {
            downloadBase64PDF(
              fetchRes.labelData,
              `Label_${currentOrder.orderNumber || "Order"}.pdf`,
            );
            labelDownloaded = true;
          } else if (fetchRes.labelUrl) {
            window.open(fetchRes.labelUrl, "_blank");
            labelDownloaded = true;
          }
        } catch (fallbackErr) {
          console.error("Fallback download failed:", fallbackErr);
        }
      }

      const combinedTracking =
        Array.isArray(response.trackingNumbers) &&
        response.trackingNumbers.length > 0
          ? response.trackingNumbers.join(", ")
          : response.trackingNumber;

      const returnedLabelId =
        response.order?.shipstationDetails?.labelId ||
        response.labelId ||
        "purchased";

      const returnedShippingCost =
        response.order?.shippingDetails?.shippingCost ??
        response.shippingCost ??
        0;

      setPurchasedLabelId(returnedLabelId);
      setShipping((prev) => ({
        ...prev,
        trackingNumber: combinedTracking || prev.trackingNumber,
        shippingCost: Number(returnedShippingCost) || 0,
      }));

      if (combinedTracking) {
        setOrderStatus("Shipped");
      }

      applyOrderTimestamps(response.order);
      if (!response.order?.shippedAt) {
        setShippedAt(formatDatetimeLocal(new Date().toISOString()));
      }

      if (labelDownloaded) {
        toast.success("Label Purchased & Downloaded!", {
          description: `Tracking Number: ${combinedTracking || "N/A"}`,
        });
      } else {
        toast.warning(
          "Label Purchased, but failed to automatically download.",
          {
            description: "Try downloading manually using the button below.",
          },
        );
      }

      if (Math.abs(Number(response.costDelta || 0)) >= 0.01) {
        toast.info(
          `Carrier billed $${Number(returnedShippingCost).toFixed(2)} (quoted $${Number(
            response.quotedShippingCost,
          ).toFixed(2)}).`,
        );
      }

      // Surface server-side NetSuite fulfillment sync result
      if (response.netSuiteSync?.attempted) {
        if (response.netSuiteSync.synced) {
          setNetSuiteSyncState({ synced: true, error: null });
          dispatch(invalidateNetSuiteCache());
          if (nsOrderLookupKey) {
            dispatch(
              fetchNetSuiteOrderFulfillments({
                orderIdOrTranId: nsOrderLookupKey,
                forceRefresh: true,
              }),
            );
          }
          toast.success(
            `NetSuite order ${response.netSuiteSync.data?.tranId || currentOrder.legacyNumber} marked Shipped with tracking.`,
          );
        } else {
          const syncErr =
            response.netSuiteSync.error || "NetSuite fulfillment sync failed.";
          setNetSuiteSyncState({ synced: false, error: syncErr });
          toast.warning("Label created, but NetSuite sync failed", {
            description: syncErr,
          });
        }
      }

      dispatch(invalidateShipStationShipmentCache());
      dispatch(fetchOrderById(currentOrder._id));
    } catch (error) {
      toast.error(`Label Generation Failed`, {
        description: typeof error === "string" ? error : error.message,
      });
    } finally {
      setIsGeneratingLabel(false);
    }
  };

  const handlePrintPurchasedLabel = async () => {
    setIsDownloadingLabel(true);
    try {
      const rawRes = await dispatch(
        downloadPurchasedLabel(currentOrder._id),
      ).unwrap();
      const response = rawRes.data || rawRes;
      const labelUrl = response.labelUrl || response.downloadUrl;
      const labelData = response.labelData;

      if (labelData) {
        downloadBase64PDF(
          labelData,
          `Label_${currentOrder.orderNumber || "Order"}.pdf`,
        );
        toast.success("Label downloaded.");
      } else if (labelUrl) {
        window.open(labelUrl, "_blank");
        toast.success("Label downloaded.");
      } else {
        toast.error("Label URL not found in response.");
      }
    } catch (error) {
      toast.error("Print Failed", {
        description: error || "Failed to fetch label.",
      });
    } finally {
      setIsDownloadingLabel(false);
    }
  };

  const handleVoidLabel = async () => {
    if (
      !window.confirm(
        "Are you sure you want to void this shipping label? This action cannot be undone.",
      )
    )
      return;
    setIsVoidingLabel(true);
    try {
      await dispatch(voidOrderLabel(currentOrder._id)).unwrap();
      toast.success("Label successfully voided.");
      setPurchasedLabelId(null);
      setShipping((prev) => ({ ...prev, trackingNumber: "", shippingCost: 0 }));
      setOrderStatus("Pending");
      setShippedAt("");
      setNetSuiteSyncState({ synced: false, error: null });
      setFulfillOpen(false);
      dispatch(invalidateShipStationShipmentCache());
      dispatch(fetchOrderById(currentOrder._id));
      if (isNetSuiteOrder && nsOrderLookupKey) {
        dispatch(
          fetchNetSuiteOrderFulfillments({
            orderIdOrTranId: nsOrderLookupKey,
            forceRefresh: true,
          }),
        );
      }
    } catch (err) {
      toast.error("Failed to void label", {
        description: typeof err === "string" ? err : err.message,
      });
    } finally {
      setIsVoidingLabel(false);
    }
  };

  const handleCancelShipment = async () => {
    if (
      !window.confirm(
        "Are you sure you want to cancel the ShipStation shipment? This will also mark the order as Cancelled in COBRA.",
      )
    )
      return;
    setIsCancellingShipment(true);
    try {
      const res = await dispatch(
        cancelOrderShipment(currentOrder._id),
      ).unwrap();
      const updatedOrder = res?.data?.order || res?.order || res;
      toast.success(
        "Shipment cancelled in ShipStation and order marked as Cancelled.",
      );
      setOrderStatus("Cancelled");
      setShippedAt("");
      setCancelledAt(
        formatDatetimeLocal(
          updatedOrder?.cancelledAt || new Date().toISOString(),
        ),
      );
      setFulfillOpen(false);
      dispatch(invalidateShipStationShipmentCache());
      dispatch(fetchOrderById(currentOrder._id));
      dispatch(fetchOrders({}));
      dispatch(fetchInventory());
    } catch (err) {
      toast.error("Failed to cancel shipment", {
        description: typeof err === "string" ? err : err.message,
      });
    } finally {
      setIsCancellingShipment(false);
    }
  };

  if (!isValidMongoId) return <NotFoundPage />;
  if (orderLoadStatus === "failed" || orderError) return <NotFoundPage />;

  if (orderLoadStatus === "loading" || !currentOrder || isSaving) {
    return (
      <div className="h-full flex items-center justify-center min-h-[600px]">
        <div className="flex flex-col items-center gap-3 text-slate-400">
          <Loader2 className="animate-spin text-brand-gold" size={32} />
          <p className="text-xs font-black uppercase tracking-widest">
            {isSyncingShipStation
              ? "Syncing Shipment with ShipStation..."
              : isSaving
                ? "Processing Securely..."
                : "Loading Details..."}
          </p>
        </div>
      </div>
    );
  }

  const creationDate = currentOrder.createdAt
    ? formatDisplayDateTime(currentOrder.createdAt)
    : "Unknown Date";

  const isCurrentlyInternational = currentOrder?.isInternational || false;

  return (
    <div className="h-full flex flex-col gap-5 animate-fade-in max-w-[1400px] mx-auto pb-10 px-4 box-border text-slate-900">
      <OrderHeaderActions
        orderStatus={orderStatus}
        isSaving={isSaving}
        isSyncingShipStation={isSyncingShipStation}
        canSyncShipStationOnSave={canSyncShipStationOnSave}
        isDeleting={isDeleting}
        isCancellingOrder={isCancellingOrder}
        isGeneratingDocs={isGeneratingDocs}
        isShipmentCreated={isShipmentCreated}
        isLabelPurchased={isLabelPurchased}
        isShipStationCancelled={isShipStationCancelled}
        isCheckingShipStation={isCheckingShipStation}
        isSyncingNetSuite={isSyncingNetSuite}
        canSplitOrder={canSplitOrder}
        onOpenSplitModal={() => setSplitModalOpen(true)}
        handleDeleteOrder={handleDeleteOrder}
        handleCancelOrder={handleCancelOrder}
        handlePrintDocsAndPick={handlePrintDocsAndPick}
        handleSaveOrder={handleSaveOrder}
        setCreateShipmentModalOpen={setCreateShipmentModalOpen}
        setFulfillOpen={setFulfillOpen}
      />

      {/* Newly Created Split Orders Quick-Open Banner */}
      {recentSplitOrders.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-2xl border bg-emerald-50/90 border-emerald-200 text-emerald-900 backdrop-blur-xl shadow-sm">
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            <GitFork
              size={16}
              className="text-emerald-600 shrink-0 mt-0.5 sm:mt-0"
            />
            <div className="text-xs min-w-0">
              <p className="font-black uppercase tracking-wider text-[10px]">
                Shipment Split Successfully
              </p>
              <div className="flex flex-wrap items-center gap-2 mt-1">
                {recentSplitOrders.map((child) => (
                  <button
                    key={child._id}
                    type="button"
                    onClick={() => navigate(`/orders/${child._id}`)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-emerald-200 hover:border-emerald-400 text-emerald-800 font-mono text-[11px] font-black transition-colors cursor-pointer"
                  >
                    <span>{child.orderNumber}</span>
                    {child.status && (
                      <span className="font-sans text-[9px] uppercase text-emerald-600">
                        ({child.status})
                      </span>
                    )}
                    <ExternalLink size={11} />
                  </button>
                ))}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setRecentSplitOrders([])}
            className="p-1.5 rounded-lg text-emerald-600 hover:bg-emerald-100 transition-colors self-end sm:self-center shrink-0 cursor-pointer"
            title="Dismiss"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Alert when ShipStation shipment is cancelled */}
      {isShipStationCancelled &&
        (orderStatus === "Picked" || orderStatus === "Cancelled") && (
          <div
            className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-2xl border backdrop-blur-xl shadow-sm ${
              orderStatus === "Picked"
                ? "bg-amber-50/90 border-amber-200 text-amber-900"
                : "bg-rose-50/90 border-rose-200 text-rose-900"
            }`}
          >
            <div className="flex items-start sm:items-center gap-2.5 min-w-0">
              <AlertTriangle
                size={16}
                className={`shrink-0 mt-0.5 sm:mt-0 ${
                  orderStatus === "Picked" ? "text-amber-600" : "text-rose-600"
                }`}
              />
              <div className="text-xs min-w-0">
                <p className="font-black uppercase tracking-wider text-[10px]">
                  ShipStation Shipment Cancelled
                </p>
                <p className="text-[11px] font-medium opacity-85">
                  {orderStatus === "Picked"
                    ? "This order is marked Picked in COBRA, but its shipment is cancelled in ShipStation. Recreate the shipment to push updated details as pending."
                    : "This shipment was cancelled in ShipStation and the COBRA order has been marked Cancelled. To recreate the shipment, change the order status back to Picked."}
                </p>
              </div>
            </div>

            {orderStatus === "Picked" && (
              <button
                onClick={() => setCreateShipmentModalOpen(true)}
                disabled={isSaving || isCreatingShipment}
                className="flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 text-white text-[10px] font-black uppercase tracking-widest hover:bg-amber-700 transition-all shadow-sm disabled:opacity-60 shrink-0"
              >
                <RefreshCw size={12} /> Recreate Shipment
              </button>
            )}
          </div>
        )}

      {/* NetSuite Fulfillment Sync Status / Live Item Fulfillments / Manual Retry Bar */}
      {isNetSuiteOrder &&
        nsOrderLookupKey &&
        (netSuiteSyncState.error ||
          isAlreadyFulfilledInNetSuite ||
          shipping.trackingNumber) && (
          <div
            className={`flex flex-col gap-3 px-4 py-3.5 rounded-2xl border backdrop-blur-xl shadow-sm ${
              netSuiteSyncState.error
                ? "bg-amber-50/90 border-amber-200 text-amber-900"
                : isAlreadyFulfilledInNetSuite
                  ? "bg-emerald-50/90 border-emerald-200 text-emerald-900"
                  : "bg-purple-50/80 border-purple-200 text-purple-900"
            }`}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                {netSuiteSyncState.error ? (
                  <AlertTriangle
                    size={16}
                    className="text-amber-600 shrink-0 mt-0.5 sm:mt-0"
                  />
                ) : (
                  <CheckCircle2
                    size={16}
                    className={
                      isAlreadyFulfilledInNetSuite
                        ? "text-emerald-600 shrink-0"
                        : "text-purple-600 shrink-0"
                    }
                  />
                )}
                <div className="text-xs min-w-0">
                  <p className="font-black uppercase tracking-wider text-[10px]">
                    {netSuiteSyncState.error
                      ? `NetSuite Sync Failed (${currentOrder.legacyNumber || nsOrderLookupKey})`
                      : isAlreadyFulfilledInNetSuite
                        ? `NetSuite Fulfilled (${currentOrder.legacyNumber || nsOrderLookupKey})`
                        : `NetSuite Order Ready to Sync (${currentOrder.legacyNumber || nsOrderLookupKey})`}
                  </p>
                  <p className="text-[11px] font-medium opacity-80 truncate">
                    {netSuiteSyncState.error
                      ? netSuiteSyncState.error
                      : isAlreadyFulfilledInNetSuite
                        ? `${linkedNsFulfillments.length || 1} Item Fulfillment record(s) synced in NetSuite${shipping.trackingNumber ? ` (Tracking: ${shipping.trackingNumber})` : ""}.`
                        : `Tracking ${shipping.trackingNumber} and ${items.length} product line(s) ready to push to NetSuite as Shipped.`}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    dispatch(
                      fetchNetSuiteOrderFulfillments({
                        orderIdOrTranId: nsOrderLookupKey,
                        forceRefresh: true,
                      }),
                    )
                  }
                  disabled={nsFulfillmentsListStatus === "loading"}
                  className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-white/80 border border-slate-200 text-slate-700 text-[10px] font-black uppercase tracking-widest hover:bg-white transition-all disabled:opacity-60 cursor-pointer"
                  title="Refresh NetSuite fulfillments"
                >
                  <RefreshCw
                    size={11}
                    className={
                      nsFulfillmentsListStatus === "loading"
                        ? "animate-spin"
                        : ""
                    }
                  />
                </button>

                {(!isAlreadyFulfilledInNetSuite || netSuiteSyncState.error) && (
                  <button
                    type="button"
                    onClick={handleSyncToNetSuite}
                    disabled={isSyncingNetSuite}
                    className="flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 text-brand-gold text-[10px] font-black uppercase tracking-widest hover:bg-slate-800 transition-all shadow-sm disabled:opacity-60 cursor-pointer"
                  >
                    {isSyncingNetSuite ? (
                      <>
                        <Loader2 size={12} className="animate-spin" />{" "}
                        Syncing...
                      </>
                    ) : (
                      <>
                        <RefreshCw size={12} />{" "}
                        {netSuiteSyncState.error
                          ? "Retry NetSuite Sync"
                          : "Sync to NetSuite"}
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>

            {linkedNsFulfillments.length > 0 && (
              <div className="space-y-2.5 pt-3 border-t border-emerald-200/70">
                <p className="text-[10px] font-black uppercase tracking-widest text-emerald-700">
                  Linked NetSuite Item Fulfillments (
                  {linkedNsFulfillments.length})
                </p>
                <div className="grid grid-cols-1 gap-2.5">
                  {linkedNsFulfillments.map((f) => (
                    <div
                      key={f.id}
                      className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-white border border-emerald-200/90 shadow-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                        <span className="text-sm font-mono font-black text-emerald-900">
                          {f.tranid || `IF #${f.id}`}
                        </span>
                        <span className="text-[10px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200">
                          {f.status_name || f.status || "Shipped"}
                        </span>
                        {f.trandate && (
                          <span className="text-xs font-semibold text-slate-400">
                            {f.trandate}
                          </span>
                        )}
                        {f.linkedtrackingnumberlist && (
                          <span className="text-xs font-mono font-bold px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 border border-slate-200/80">
                            {f.linkedtrackingnumberlist}
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          handleDeleteNetSuiteFulfillment(f.id, f.tranid)
                        }
                        disabled={isSyncingNetSuite}
                        title="Delete Item Fulfillment in NetSuite"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-600 text-rose-700 hover:text-white border border-rose-200 hover:border-rose-600 text-[11px] font-black uppercase tracking-wider transition-all cursor-pointer disabled:opacity-40 shrink-0"
                      >
                        <Trash2 size={14} />
                        <span>Delete</span>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

      <CreateShipmentModal
        isOpen={createShipmentModalOpen}
        onClose={() => setCreateShipmentModalOpen(false)}
        onSubmit={handleCreateShipmentSubmit}
        isCreatingShipment={isCreatingShipment}
        address={address}
        shipping={shipping}
        packages={packages}
        notes={notes}
        onAddPackage={addPackage}
        onUpdatePackage={updatePackage}
        onRemovePackage={removePackage}
        onWeightChange={handleWeightChange}
        cartoonsCount={cartoonsCount}
        setCartoonsCount={setCartoonsCount}
        items={items}
        inventoryData={inventoryData}
      />

      <SplitShipmentModal
        isOpen={splitModalOpen}
        onClose={() => setSplitModalOpen(false)}
        onSubmit={handleSplitShipmentSubmit}
        isSplitting={isSplittingShipment}
        orderNumber={currentOrder?.orderNumber}
        orderSource={currentOrder?.orderSource}
        orderItems={currentOrder?.items || []}
        liveShipStationShipment={liveShipStationShipment}
        isShipmentCreated={isShipmentCreated}
      />

      <LabelDrawer
        fulfillOpen={fulfillOpen}
        setFulfillOpen={setFulfillOpen}
        fulfillmentData={fulfillmentData}
        setFulfillmentData={(updater) => {
          userSelectedWarehouseRef.current = true;
          setFulfillmentData(updater);
        }}
        warehouses={warehouses}
        isLoadingWarehouses={isLoadingWarehouses}
        isLabelPurchased={isLabelPurchased}
        isShipmentCreated={isShipmentCreated}
        handleGenerateLabel={handleGenerateLabel}
        isGeneratingLabel={isGeneratingLabel}
        handleCancelShipment={handleCancelShipment}
        isCancellingShipment={isCancellingShipment}
        handlePrintPurchasedLabel={handlePrintPurchasedLabel}
        isDownloadingLabel={isDownloadingLabel}
        handleVoidLabel={handleVoidLabel}
        isVoidingLabel={isVoidingLabel}
        shipping={shipping}
        packages={packages}
        totalWeightOz={finalPayloadWeightOz}
      />

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 items-start mt-2">
        <div className="xl:col-span-2 space-y-6 w-full min-w-0">
          <OrderInfoPanel
            currentOrder={currentOrder}
            isRushOrder={isRushOrder}
            isInternational={isCurrentlyInternational}
            orderCreatorName={orderCreatorName}
            creationDate={creationDate}
          />

          {isWooCommerceOrder && (
            <div className="flex flex-wrap items-center justify-between gap-3 bg-sky-50/80 border border-sky-200/80 px-5 py-3.5 rounded-2xl backdrop-blur-xl shadow-sm">
              <div className="flex flex-wrap items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-sky-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                  <ShoppingBag size={16} />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[10px] font-black uppercase tracking-widest text-sky-700">
                      ShipStation / WooCommerce Order #
                    </span>
                    {wooOrderNumber ? (
                      <button
                        type="button"
                        onClick={handleCopyWooOrderNumber}
                        title="Click to copy ShipStation / WooCommerce Order #"
                        className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-white border border-sky-200 text-slate-900 font-mono text-xs font-black hover:border-sky-400 transition-colors cursor-pointer"
                      >
                        <span>{wooOrderNumber}</span>
                        {copiedWooRef ? (
                          <Check size={12} className="text-emerald-600" />
                        ) : (
                          <Copy size={12} className="text-sky-600" />
                        )}
                      </button>
                    ) : (
                      <span className="text-xs font-bold text-slate-500">
                        N/A
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] font-semibold text-slate-600 mt-0.5 truncate">
                    {currentOrder.customer?.customerName || "WooCommerce Store"}
                    {currentOrder.division?.divisionName
                      ? ` • ${currentOrder.division.divisionName}`
                      : ""}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {liveShipStationStatus && (
                  <span className="text-[10px] font-black uppercase tracking-widest px-2.5 py-1 rounded-lg bg-white/90 border border-sky-200 text-sky-800">
                    ShipStation: {liveShipStationStatus}
                  </span>
                )}
                {ssOrderId && (
                  <button
                    type="button"
                    onClick={() => syncWithShipStation({ manual: true })}
                    disabled={isManualSsSyncing || isCheckingShipStation}
                    title="Sync latest status & label changes from ShipStation"
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[10px] font-black uppercase tracking-widest transition-all shadow-2xs disabled:opacity-60 cursor-pointer"
                  >
                    <RefreshCw
                      size={11}
                      className={
                        isManualSsSyncing || isCheckingShipStation
                          ? "animate-spin"
                          : ""
                      }
                    />
                    <span>Sync</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {isNetSuiteOrder && (
            <NetSuiteOrderMetadataBar
              netSuiteId={currentOrder.netSuiteId}
              legacyNumber={currentOrder.legacyNumber}
              orderSource={currentOrder.orderSource}
              customerName={currentOrder.customer?.customerName}
              divisionName={currentOrder.division?.divisionName}
              recordType={
                currentOrder.orderType === "TRANSFER"
                  ? "transferOrder"
                  : "salesOrder"
              }
              fulfillmentsCount={linkedNsFulfillments.length}
            />
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            <OrderStatusPanel
              orderStatus={orderStatus}
              setOrderStatus={setOrderStatus}
              isRushOrder={isRushOrder}
              setIsRushOrder={setIsRushOrder}
            />

            <ShippingPanel
              shipping={shipping}
              setShipping={setShipping}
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
              shipmentId={
                isShipmentCreated
                  ? currentOrder?.shipstationDetails?.orderId || ""
                  : ""
              }
              orderId={currentOrder?._id}
              orderNumber={currentOrder?.orderNumber}
              address={address}
              warehouses={warehouses}
              selectedShipFromId={fulfillmentData.shipFromId}
              isResidential={fulfillmentData.isResidential}
              confirmation={fulfillmentData.confirmation}
              onRateApplied={(rateMeta) => {
                selectedRateMetaRef.current = {
                  orderId: currentOrder?._id,
                  ...rateMeta,
                };
              }}
              onUpdateFulfillmentData={(patch) => {
                if (
                  patch &&
                  Object.prototype.hasOwnProperty.call(patch, "shipFromId")
                ) {
                  userSelectedWarehouseRef.current = true;
                }
                setFulfillmentData((prev) => ({ ...prev, ...patch }));
              }}
              onApplyRateConfig={(configUsed) => {
                if (!configUsed) return;

                if (
                  configUsed.city ||
                  configUsed.postalCode ||
                  configUsed.country
                ) {
                  setAddress((prev) => ({
                    ...prev,
                    ...(configUsed.city ? { city: configUsed.city } : {}),
                    ...(configUsed.postalCode
                      ? { zip: configUsed.postalCode }
                      : {}),
                    ...(configUsed.country
                      ? { country: configUsed.country }
                      : {}),
                  }));
                }

                if (
                  Array.isArray(configUsed.packages) &&
                  configUsed.packages.length > 0
                ) {
                  setPackages((prev) =>
                    configUsed.packages.map((cfgPkg, idx) => ({
                      id: prev[idx]?.id || generateLocalId(),
                      packageCode: cfgPkg.packageCode || "package",
                      weightInOunces: Number(cfgPkg.weightInOunces) || 16,
                      length: Number(cfgPkg.length) || prev[idx]?.length || 10,
                      width: Number(cfgPkg.width) || prev[idx]?.width || 10,
                      height: Number(cfgPkg.height) || prev[idx]?.height || 10,
                    })),
                  );
                  const newTotalOz = configUsed.packages.reduce(
                    (sum, p) => sum + (Number(p.weightInOunces) || 0),
                    0,
                  );
                  if (derivedItemWeightOz > 0) {
                    setManualAdjustmentOz(
                      Number((newTotalOz - derivedItemWeightOz).toFixed(2)),
                    );
                  }
                }
              }}
              handleDirectSaveMetrics={handleDirectSaveMetrics}
              manuallyAdjustedWeightOunces={manualAdjustmentOz}
            />
          </div>

          <LifecycleTimestampsPanel
            createdAt={currentOrder.createdAt}
            shipmentCreatedAt={shipmentCreatedAt}
            setShipmentCreatedAt={setShipmentCreatedAt}
            shippedAt={shippedAt}
            setShippedAt={setShippedAt}
            deliveredAt={deliveredAt}
            setDeliveredAt={setDeliveredAt}
            cancelledAt={cancelledAt}
            setCancelledAt={setCancelledAt}
            isSaving={isSaving}
          />

          <AddressPanel address={address} setAddress={setAddress} />

          <NotesAndFeesPanel
            notes={notes}
            setNotes={setNotes}
            currentOrder={currentOrder}
            processingFeesPreview={processingFeesPreview}
            processingStatus={processingStatus}
          />
        </div>


        <div className="space-y-6">
          {canSplitOrder && (
            <div className="bg-white/60 backdrop-blur-2xl border border-white/80 px-4 py-3 rounded-2xl shadow-sm flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                  Partial Fulfillment
                </p>
                <p className="text-xs font-bold text-slate-700 truncate">
                  {savedTotalItemUnits} units ready to split
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSplitModalOpen(true)}
                disabled={isSaving || isSplittingShipment}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-brand-gold text-[10px] font-black uppercase tracking-widest shadow-sm transition-all active:scale-95 disabled:opacity-50 cursor-pointer shrink-0"
              >
                <GitFork size={13} />
                <span>Split Shipment</span>
              </button>
            </div>
          )}

          <ManifestPanel
            items={items}
            setItems={setItems}
            inventoryData={inventoryData}
            inventoryStatus={inventoryStatus}
          />

          <InvoicePanel
            currentOrder={currentOrder}
            shipping={shipping}
            setShipping={setShipping}
            processingFeesPreview={processingFeesPreview}
            liveWeightOz={finalPayloadWeightOz}
            isLabelPurchased={isLabelPurchased}
          />
        </div>
      </div>
    </div>
  );
}
