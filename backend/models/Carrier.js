import mongoose from 'mongoose';

// Sub-schema for strict validation of the shipping services array
const carrierServiceSchema = new mongoose.Schema(
  {
    serviceCode: {
      type: String,
      required: [true, 'Service code is required'],
      trim: true,
    },
    serviceName: {
      type: String,
      required: [true, 'Service name is required'],
      trim: true,
    },
    isActive: {
      type: Boolean,
      default: false,
    },
  },
  { _id: false },
);

const carrierSchema = new mongoose.Schema(
  {
    // Scope this carrier configuration to a specific division
    division: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Division',
      required: [true, 'A division reference is required'],
    },
    // The ShipStation internal ID (e.g., "se-4069268")
    shipStationId: {
      type: String,
      required: [true, 'ShipStation ID is required'],
      trim: true,
    },
    // The ShipStation carrier code (e.g., "stamps_com", "ups")
    carrierType: {
      type: String,
      required: [true, 'Carrier code is required'],
      trim: true,
    },
    // Your local display name for the UI
    accountName: {
      type: String,
      required: [true, 'Account display name is required'],
      trim: true,
    },
    // Optional ShipStation account nickname
    nickname: {
      type: String,
      trim: true,
      default: '',
    },
    // Read-only account number mapped from ShipStation
    accountNumber: {
      type: String,
      trim: true,
      default: '',
    },
    orderOfServices: {
      type: Number,
      default: 0,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    // The validated array of active/inactive services
    enabledServices: [carrierServiceSchema],
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

// Unique per { division, shipStationId } so a division can connect multiple distinct
// ShipStation accounts of the same carrier type (e.g. UPS Invoiced + UPS by WWEX)
carrierSchema.index({ division: 1, shipStationId: 1 }, { unique: true });

const Carrier = mongoose.model('Carrier', carrierSchema);

Carrier.syncIndexes().catch((err) =>
  console.error('❌ Carrier index sync error:', err),
);

export default Carrier;