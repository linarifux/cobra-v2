import ProcessingCharge from '../models/ProcessingCharge.js';
import { catchAsync } from '../utils/catchAsync.js';
import AppError from '../utils/AppError.js';

const NUMERIC_FEE_FIELDS = [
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

const buildProcessingChargePayload = (body = {}, isPartial = false) => {
  const payload = {};

  if (!isPartial || Object.prototype.hasOwnProperty.call(body, 'customer')) {
    if (body.customer !== undefined && body.customer !== '') {
      payload.customer = body.customer;
    }
  }

  for (const field of NUMERIC_FEE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, field)) {
      const parsed = Number(body[field]);
      if (Number.isFinite(parsed) && parsed >= 0) {
        payload[field] = parsed;
      }
    }
  }

  if (Object.prototype.hasOwnProperty.call(body, 'isActive')) {
    payload.isActive = Boolean(body.isActive);
  }

  return payload;
};

// @desc    Create a new processing charge configuration
export const createProcessingCharge = catchAsync(async (req, res, next) => {
  const payload = buildProcessingChargePayload(req.body, false);
  const newCharge = await ProcessingCharge.create(payload);

  res.status(201).json({
    status: 'success',
    data: {
      processingCharge: newCharge,
    },
  });
});

// @desc    Get processing charges by Customer ID
export const getProcessingChargesByCustomer = catchAsync(
  async (req, res, next) => {
    const processingCharges = await ProcessingCharge.find({
      customer: req.params.customerId,
    });

    res.status(200).json({
      status: 'success',
      results: processingCharges.length,
      data: {
        processingCharges,
      },
    });
  },
);

// @desc    Get a single processing charge by ID
export const getProcessingCharge = catchAsync(async (req, res, next) => {
  const processingCharge = await ProcessingCharge.findById(req.params.id);

  if (!processingCharge) {
    return next(
      new AppError('No processing charge configuration found with that ID', 404),
    );
  }

  res.status(200).json({
    status: 'success',
    data: {
      processingCharge,
    },
  });
});

// @desc    Update a processing charge configuration
export const updateProcessingCharge = catchAsync(async (req, res, next) => {
  const payload = buildProcessingChargePayload(req.body, true);

  const processingCharge = await ProcessingCharge.findByIdAndUpdate(
    req.params.id,
    payload,
    { new: true, runValidators: true },
  );

  if (!processingCharge) {
    return next(
      new AppError('No processing charge configuration found with that ID', 404),
    );
  }

  res.status(200).json({
    status: 'success',
    data: {
      processingCharge,
    },
  });
});

// @desc    Delete a processing charge configuration
export const deleteProcessingCharge = catchAsync(async (req, res, next) => {
  const processingCharge = await ProcessingCharge.findByIdAndDelete(
    req.params.id,
  );

  if (!processingCharge) {
    return next(
      new AppError('No processing charge configuration found with that ID', 404),
    );
  }

  res.status(204).json({
    status: 'success',
    data: null,
  });
});
