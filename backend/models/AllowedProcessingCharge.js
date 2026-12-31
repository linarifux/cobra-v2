import mongoose from 'mongoose';

export const PROCESSING_CHARGE_FIELDS = [
  'baseFeeUpTo10lbs',
  'baseFee11To20lbs',
  'weightSurcharge',
  'lineItemSurcharge',
  'packageSurcharge',
  'pieceSurcharge',
  'shippingSurcharge',
  'cartonSurcharge',
  'palletProcessingFee',
  'suppliedPalletFeeRate',
  'rushSurcharge',
  'internationalSurcharge',
];

const allowedProcessingChargeSchema = new mongoose.Schema(
  {
    division: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Division',
      required: [true, 'A division reference is required.'],
      unique: true, // One visibility config per division
    },
    allowedFields: {
      type: [
        {
          type: String,
          enum: {
            values: PROCESSING_CHARGE_FIELDS,
            message: '{VALUE} is not a valid processing charge field.',
          },
        },
      ],
      default: [],
      set: (fields) =>
        Array.isArray(fields) ? [...new Set(fields.filter(Boolean))] : [],
    },
  },
  {
    timestamps: true,
  },
);

const AllowedProcessingCharge = mongoose.model(
  'AllowedProcessingCharge',
  allowedProcessingChargeSchema,
);

export default AllowedProcessingCharge;
