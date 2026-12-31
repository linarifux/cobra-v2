import AllowedProcessingCharge, {
  PROCESSING_CHARGE_FIELDS,
} from '../models/AllowedProcessingCharge.js';
import Division from '../models/Division.js';
import ProcessingCharge from '../models/ProcessingCharge.js';
import { catchAsync } from '../utils/catchAsync.js';
import AppError from '../utils/AppError.js';

// @desc    Get allowed processing charge fields for a division (Admin & Portal)
// @route   GET /api/v1/allowed-processing-charges/division/:divisionId
export const getAllowedChargesByDivision = catchAsync(async (req, res, next) => {
  const { divisionId } = req.params;

  const config = await AllowedProcessingCharge.findOne({
    division: divisionId,
  }).lean();

  res.status(200).json({
    status: 'success',
    data: {
      config: config || {
        division: divisionId,
        allowedFields: [],
      },
      availableFields: PROCESSING_CHARGE_FIELDS,
    },
  });
});

// @desc    Create or update allowed processing charge fields for a division (Admin)
// @route   PUT /api/v1/allowed-processing-charges/division/:divisionId
export const upsertAllowedChargesByDivision = catchAsync(
  async (req, res, next) => {
    const { divisionId } = req.params;
    const { allowedFields } = req.body;

    if (!Array.isArray(allowedFields)) {
      return next(
        new AppError('allowedFields must be an array of field names.', 400),
      );
    }

    const divisionExists = await Division.exists({ _id: divisionId });
    if (!divisionExists) {
      return next(new AppError('Division not found.', 404));
    }

    const sanitizedFields = [
      ...new Set(
        allowedFields.filter((f) => PROCESSING_CHARGE_FIELDS.includes(f)),
      ),
    ];

    const config = await AllowedProcessingCharge.findOneAndUpdate(
      { division: divisionId },
      { division: divisionId, allowedFields: sanitizedFields },
      {
        new: true,
        upsert: true,
        runValidators: true,
        setDefaultsOnInsert: true,
      },
    );

    res.status(200).json({
      status: 'success',
      data: {
        config,
      },
    });
  },
);

// @desc    Get only the visible processing charge values for a division (Order Portal)
// @route   GET /api/v1/allowed-processing-charges/division/:divisionId/visible
export const getVisibleChargesForDivision = catchAsync(
  async (req, res, next) => {
    const { divisionId } = req.params;

    const division = await Division.findById(divisionId)
      .select('customer divisionName')
      .lean();

    if (!division) {
      return next(new AppError('Division not found.', 404));
    }

    const [visibilityConfig, chargeConfig] = await Promise.all([
      AllowedProcessingCharge.findOne({ division: divisionId }).lean(),
      ProcessingCharge.findOne({
        customer: division.customer,
        isActive: true,
      }).lean(),
    ]);

    const allowedFields = visibilityConfig?.allowedFields || [];
    const visibleCharges = {};

    if (chargeConfig) {
      for (const field of allowedFields) {
        if (chargeConfig[field] !== undefined) {
          visibleCharges[field] = chargeConfig[field];
        }
      }
    }

    res.status(200).json({
      status: 'success',
      data: {
        division: divisionId,
        allowedFields,
        charges: visibleCharges,
      },
    });
  },
);
