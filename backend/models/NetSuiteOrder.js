import mongoose from 'mongoose';

// Map NetSuite's item.items array to COBRA's order item format
const netSuiteOrderItemSchema = new mongoose.Schema(
  {
    sku: { type: String, required: true }, // COBRA SKU or item.item.refName
    corporateSku: { type: String, default: '' }, // Raw NetSuite item.item.refName
    transferSku: { type: String, default: '' }, // Transfer SKU mapping
    transferConversion: { type: Number, default: 1, min: 0 }, // Divisor for transfer quantity conversion
    orderLine: { type: Number }, // NetSuite line number (for exact Item Fulfillment matching)
    netSuiteItemId: { type: String, default: '' }, // NetSuite internal item.id
    name: { type: String, required: true }, // Maps to: item.description
    quantity: { type: Number, required: true, min: 1 }, // Maps to: item.quantity
    quantityFulfilled: { type: Number, default: 0 }, // Maps to: item.quantityFulfilled
    quantityBackOrdered: { type: Number, default: 0 }, // Maps to: item.quantityBackOrdered
    unitPrice: { type: Number, required: true, min: 0 }, // Maps to: item.rate (Sales Order only)
    totalPrice: { type: Number, required: true }, // Maps to: item.amount (Sales Order only)
    weight: { type: Number, default: 0 }, // Weight in ounces
  },
  { _id: false },
);

// Track NetSuite Item Fulfillments created from this Sales Order or Transfer Order
const netSuiteFulfillmentSchema = new mongoose.Schema(
  {
    fulfillmentId: { type: String, required: true },
    tranId: { type: String, default: '' },
    shipStatus: { type: String, enum: ['A', 'B', 'C'], default: 'C' }, // A=Picked, B=Packed, C=Shipped
    trackingNumbers: [{ type: String }],
    shippingCost: { type: Number, default: 0 },
    shipDate: { type: Date },
    memo: { type: String, default: '' },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const netSuiteOrderSchema = new mongoose.Schema(
  {
    // Maps to: tranId (e.g. SO16305425 or TO115071)
    orderNumber: {
      type: String,
      required: [true, 'Order number is required'],
      unique: true,
      trim: true,
    },
    // Maps to: otherRefNum (e.g. #6821)
    legacyNumber: {
      type: String,
      required: false,
      unique: false,
      trim: true,
    },
    // Maps to: id (The core NetSuite internal ID)
    netSuiteId: {
      type: String,
      required: [true, 'NetSuite internal ID is required'],
      unique: true,
      index: true,
    },
    // Distinguish between NetSuite's 'salesOrder' and 'transferOrder'
    netSuiteRecordType: {
      type: String,
      enum: ['salesOrder', 'transferOrder'],
      required: true,
    },
    // Maps to: location.id (e.g., 586)
    locationId: {
      type: Number,
      required: false,
    },
    // The 3PL Client/Brand (Maps to: entity.id)
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Customer',
      required: false, // Kept false because TransferOrders DO NOT have customers
    },
    // The End-Consumer / Shopper
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: false,
    },
    // Scope this order to a specific division
    division: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Division',
      required: false,
    },
    // COBRA Status Pipeline
    status: {
      type: String,
      enum: [
        'New',
        'Pending',
        'Picked',
        'Shipped',
        'Hold',
        'Cancelled',
        'Delivered',
        'Billed',
        'Backorder',
      ],
      default: 'New',
    },
    // Maps to: status.refName (The raw NetSuite status for debugging, e.g. "Pending Fulfillment")
    netSuiteRawStatus: {
      type: String,
      required: false,
    },
    orderType: {
      type: String,
      enum: ['WEBORD', 'PRODUCTION', 'SCRAP', 'TRADESHOW', 'TRANSFER'],
      default: 'WEBORD',
    },
    // Maps to: externalId
    chargeCode: {
      type: String,
      required: false,
    },
    items: [netSuiteOrderItemSchema],

    // Maps to: subtotal
    subtotal: {
      type: Number,
      required: true,
      default: 0,
    },

    // Maps to: total (Grand Total)
    totalAmount: {
      type: Number,
      required: true,
      default: 0,
    },
    qtyLimitExceeds: {
      type: Boolean,
      default: false,
    },
    isRushOrder: {
      type: Boolean,
      default: false,
    },
    isInternational: {
      type: Boolean,
      default: false,
    },

    // --- Order Lifecycle Timestamps ---
    orderDate: { type: Date },
    shipmentCreatedAt: { type: Date, default: null },
    shippedAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },

    // Maps to: shippingAddress payload
    shippingAddress: {
      companyName: { type: String, default: '' },
      recipientName: { type: String, required: false },
      email: { type: String, required: false },
      phone: { type: String, required: false },
      line1: { type: String, required: false },
      line2: { type: String, default: '' },
      city: { type: String, required: false },
      state: { type: String, required: false },
      zip: { type: String, required: false },
      country: { type: String, default: 'US' },
    },

    // Comprehensive Order Processing Fees Breakdown (COBRA Logic)
    processingFees: {
      baseFee: { type: Number, default: 0 },
      weightSurcharge: { type: Number, default: 0 },
      lineItemSurcharge: { type: Number, default: 0 },
      packageSurcharge: { type: Number, default: 0 },
      pieceSurcharge: { type: Number, default: 0 },
      cartonSurcharge: { type: Number, default: 0 },
      rushFee: { type: Number, default: 0 },
      internationalFee: { type: Number, default: 0 },
      palletFee: { type: Number, default: 0 },
      suppliedPalletFeeRate: { type: Number, default: 0 }, // Cost of a physical wooden pallet
      totalProcessingFee: { type: Number, default: 0 },
    },


    // Integration with the Carrier module & ShipStation Rate Browser
    shippingDetails: {
      carrierId: { type: mongoose.Schema.Types.ObjectId, ref: 'Carrier' },
      carrierType: { type: String },
      serviceCode: { type: String },
      serviceName: { type: String, default: '' },
      accountName: { type: String, default: '' },
      shipStationId: { type: String, default: '' },
      trackingNumber: { type: String, default: '' },
      shippingCost: { type: Number, default: 0 },
      cartoons: { type: Number, default: 0 },
      pallets: { type: Number, default: 0 },
      totalBoxes: { type: Number, default: 0 },
      manuallyAdjustedWeightOunces: { type: Number, default: 0 },
      totalWeightOunces: { type: Number, default: 0 },
      packages: [
        {
          packageCode: { type: String, default: 'package' },
          weightInOunces: { type: Number, default: 16 },
          length: { type: Number, default: 10 },
          width: { type: Number, default: 10 },
          height: { type: Number, default: 10 },
        },
      ],
    },
    // Maps to: memo
    notes: {
      type: String,
      default: '',
    },
    // ShipStation Integration Data
    shipstationDetails: {
      orderId: { type: String },
      labelId: { type: String },
      orderKey: { type: String },
      orderStatus: { type: String },
      externalShipmentId: { type: String },
    },
    // NetSuite Item Fulfillment Tracking
    latestFulfillmentId: {
      type: String,
      default: null,
    },
    itemFulfillments: [netSuiteFulfillmentSchema],
  },
  {
    timestamps: true,
  },
);

const round2 = (num) => Math.round((Number(num) || 0) * 100) / 100;

netSuiteOrderSchema.pre('save', function () {
  // 1. Calculate Product Subtotal
  if (this.items && this.items.length > 0) {
    this.subtotal = round2(
      this.items.reduce(
        (acc, item) =>
          acc + (Number(item.quantity) || 0) * (Number(item.unitPrice) || 0),
        0,
      ),
    );
  }

  // 2. Auto-calculate Grand Total for Processing Fees
  if (this.processingFees) {
    this.processingFees.totalProcessingFee = round2(
      (this.processingFees.baseFee || 0) +
        (this.processingFees.weightSurcharge || 0) +
        (this.processingFees.lineItemSurcharge || 0) +
        (this.processingFees.packageSurcharge || 0) +
        (this.processingFees.pieceSurcharge || 0) +
        (this.processingFees.cartonSurcharge || 0) +
        (this.processingFees.rushFee || 0) +
        (this.processingFees.internationalFee || 0) +
        (this.processingFees.palletFee || 0) +
        (this.processingFees.suppliedPalletFeeRate || 0),
    );
  }

  // 3. Keep Grand Total synced with Subtotal + Shipping + Processing
  this.totalAmount = round2(
    (this.subtotal || 0) +
      (this.shippingDetails?.shippingCost || 0) +
      (this.processingFees?.totalProcessingFee || 0),
  );

  // 4. Auto-populate Lifecycle Timestamps based on Status Changes
  if (this.isModified('status')) {
    if (this.status === 'Picked' && !this.shipmentCreatedAt) {
      this.shipmentCreatedAt = new Date();
    }
    if (this.status === 'Shipped' && !this.shippedAt) {
      this.shippedAt = new Date();
    }
    if (this.status === 'Delivered' && !this.deliveredAt) {
      this.deliveredAt = new Date();
    }
    if (this.status === 'Cancelled' && !this.cancelledAt) {
      this.cancelledAt = new Date();
    }
  }
});

// INDEXING FOR PERFORMANCE
netSuiteOrderSchema.index({ customer: 1, division: 1, status: 1 });
netSuiteOrderSchema.index({ user: 1 });
netSuiteOrderSchema.index({ latestFulfillmentId: 1 });

export default mongoose.model('NetSuiteOrder', netSuiteOrderSchema);