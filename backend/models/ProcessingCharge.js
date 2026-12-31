import mongoose from 'mongoose';

const processingChargeSchema = new mongoose.Schema(
  {
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Customer',
      required: [
        true,
        'A customer reference is required for processing charges.',
      ],
      unique: true, // Ensures only one configuration exists per customer
    },
    baseFeeUpTo10lbs: {
      type: Number,
      required: [true, 'Base fee for up to 10 lbs is required'],
      default: 5.07,
      min: 0,
    },
    baseFee11To20lbs: {
      type: Number,
      required: [true, 'Base fee for 11-20 lbs is required'],
      default: 5.68,
      min: 0,
    },
    weightSurcharge: {
      type: Number,
      required: [true, 'Weight surcharge is required'],
      default: 0.15,
      min: 0,
    },
    lineItemSurcharge: {
      type: Number,
      required: [true, 'Line item surcharge is required'],
      default: 0.81,
      min: 0,
    },
    packageSurcharge: {
      type: Number,
      required: [true, 'Package surcharge is required'],
      default: 0.71,
      min: 0,
    },
    pieceSurcharge: {
      type: Number,
      required: [true, 'Piece surcharge is required'],
      default: 0.03,
      min: 0,
    },
    shippingSurcharge: {
      type: Number,
      default: 0
    },
    cartonSurcharge: {
      type: Number,
      required: [true, 'Carton surcharge is required'],
      default: 2.05,
      min: 0,
    },
    palletProcessingFee: {
      type: Number,
      required: [true, 'Pallet processing fee is required'],
      default: 8.4,
      min: 0,
    },
    // Cost of a physical wooden pallet
    suppliedPalletFeeRate: {
      type: Number,
      default: 0.0,
      min: 0,
    },
    rushSurcharge: {
      type: Number,
      required: [true, 'Rush surcharge is required'],
      default: 20.0,
      min: 0,
    },
    internationalSurcharge: {
      type: Number,
      required: [true, 'International surcharge is required'],
      default: 0.0,
      min: 0,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  },
);

const ProcessingCharge = mongoose.model(
  'ProcessingCharge',
  processingChargeSchema,
);

export default ProcessingCharge;