import mongoose from 'mongoose';
import Carrier from '../models/Carrier.js';
import { catchAsync } from '../utils/catchAsync.js';
import AppError from '../utils/AppError.js';

const formatShipStationId = (id) => {
  const cleaned = String(id || '').trim();
  if (!cleaned) return '';
  return /^se-/i.test(cleaned) ? cleaned : `se-${cleaned}`;
};

const getShipStationIdVariants = (id) => {
  const formatted = formatShipStationId(id);
  if (!formatted) return [];
  return [...new Set([formatted, formatted.replace(/^se-/i, '')])];
};

// Strictly sanitize enabledServices to match carrierServiceSchema
const sanitizeEnabledServices = (services) => {
  if (!Array.isArray(services)) return [];
  return services
    .filter((svc) => svc && String(svc.serviceCode || '').trim())
    .map((svc) => {
      const serviceCode = String(svc.serviceCode).trim();
      const serviceName = String(svc.serviceName || serviceCode).trim();
      return {
        serviceCode,
        serviceName,
        isActive: Boolean(svc.isActive),
      };
    });
};

// Build a clean payload strictly matching models/Carrier.js
const buildCarrierPayload = (
  body = {},
  fallbackDivisionId = null,
  isPartial = false,
) => {
  const payload = {};

  const division = body.division || fallbackDivisionId;
  if (division !== undefined && division !== null && division !== '') {
    payload.division = division;
  }

  if (!isPartial || Object.prototype.hasOwnProperty.call(body, 'shipStationId')) {
    if (body.shipStationId !== undefined) {
      payload.shipStationId = formatShipStationId(body.shipStationId);
    }
  }

  if (!isPartial || Object.prototype.hasOwnProperty.call(body, 'carrierType')) {
    if (body.carrierType !== undefined) {
      payload.carrierType = String(body.carrierType).trim();
    }
  }

  if (!isPartial || Object.prototype.hasOwnProperty.call(body, 'accountName')) {
    if (body.accountName !== undefined) {
      payload.accountName = String(body.accountName).trim();
    }
  }

  if (!isPartial || Object.prototype.hasOwnProperty.call(body, 'nickname')) {
    payload.nickname = String(body.nickname ?? '').trim();
  }

  if (!isPartial || Object.prototype.hasOwnProperty.call(body, 'accountNumber')) {
    payload.accountNumber = String(body.accountNumber ?? '').trim();
  }

  if (!isPartial || Object.prototype.hasOwnProperty.call(body, 'orderOfServices')) {
    const parsedOrder = Number(body.orderOfServices);
    payload.orderOfServices = Number.isFinite(parsedOrder) ? parsedOrder : 0;
  }

  if (!isPartial || Object.prototype.hasOwnProperty.call(body, 'isActive')) {
    payload.isActive = body.isActive !== undefined ? Boolean(body.isActive) : true;
  }

  if (!isPartial || Object.prototype.hasOwnProperty.call(body, 'enabledServices')) {
    payload.enabledServices = sanitizeEnabledServices(body.enabledServices);
  }

  return payload;
};

// @desc    Configure/Add a new carrier integration (Division Scoped)
// @route   POST /api/v1/carriers
// @route   POST /api/v1/divisions/:divisionId/carriers
export const createCarrier = catchAsync(async (req, res, next) => {
  const payload = buildCarrierPayload(req.body, req.params.divisionId, false);

  if (!payload.division) {
    return next(
      new AppError('A division ID is required to configure a carrier.', 400),
    );
  }
  if (!payload.shipStationId || !payload.carrierType || !payload.accountName) {
    return next(
      new AppError(
        'ShipStation ID, carrier code, and account display name are required.',
        400,
      ),
    );
  }

  // Enforce uniqueness per { division, shipStationId }
  const idVariants = getShipStationIdVariants(payload.shipStationId);
  const existingCarrier = await Carrier.findOne({
    division: payload.division,
    shipStationId: { $in: idVariants },
  });

  if (existingCarrier) {
    return next(
      new AppError(
        `ShipStation account ${payload.shipStationId} is already configured for this division. Please update the existing profile instead.`,
        400,
      ),
    );
  }

  const carrier = await Carrier.create(payload);
  await carrier.populate('division', 'divisionName divisionCode');

  res.status(201).json({
    status: 'success',
    data: { carrier },
  });
});

// @desc    Get all configured carriers (Globally OR by Division)
// @route   GET /api/v1/carriers
// @route   GET /api/v1/divisions/:divisionId/carriers
export const getAllCarriers = catchAsync(async (req, res, next) => {
  const filter = {};
  const divisionFilter = req.params.divisionId || req.query.division;
  if (divisionFilter) {
    filter.division = divisionFilter;
  }

  const carriers = await Carrier.find(filter)
    .populate('division', 'divisionName divisionCode')
    .sort({ orderOfServices: 1, carrierType: 1 });

  res.status(200).json({
    status: 'success',
    results: carriers.length,
    data: { carriers },
  });
});

// @desc    Get a single carrier configuration by ID
// @route   GET /api/v1/carriers/:id
export const getCarrierById = catchAsync(async (req, res, next) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return next(new AppError('Invalid carrier ID format', 400));
  }

  const carrier = await Carrier.findById(req.params.id).populate(
    'division',
    'divisionName divisionCode',
  );

  if (!carrier) {
    return next(
      new AppError('No carrier configuration found with that ID', 404),
    );
  }

  res.status(200).json({
    status: 'success',
    data: { carrier },
  });
});

// @desc    Update credentials or services for a carrier
// @route   PUT /api/v1/carriers/:id
export const updateCarrier = catchAsync(async (req, res, next) => {
  const updatePayload = buildCarrierPayload(req.body, req.params.divisionId, true);

  let targetCarrier = null;

  // 1. Primary lookup by MongoDB _id
  if (mongoose.Types.ObjectId.isValid(req.params.id)) {
    targetCarrier = await Carrier.findById(req.params.id);
  }

  // 2. Fallback lookup by { division, shipStationId } if the client sent a stale _id
  if (!targetCarrier && updatePayload.division && updatePayload.shipStationId) {
    const idVariants = getShipStationIdVariants(updatePayload.shipStationId);
    targetCarrier = await Carrier.findOne({
      division: updatePayload.division,
      shipStationId: { $in: idVariants },
    });
  }

  // 3. Recover cleanly when a full valid Carrier payload is provided, else return 404
  if (!targetCarrier) {
    const hasFullPayload = Boolean(
      updatePayload.division &&
        updatePayload.shipStationId &&
        updatePayload.carrierType &&
        updatePayload.accountName,
    );

    if (hasFullPayload) {
      const created = await Carrier.create(
        buildCarrierPayload(req.body, req.params.divisionId, false),
      );
      await created.populate('division', 'divisionName divisionCode');

      return res.status(201).json({
        status: 'success',
        data: { carrier: created },
      });
    }

    return next(new AppError('No carrier found with that ID', 404));
  }

  // Prevent colliding with another carrier's { division, shipStationId } unique index
  const nextDivision = updatePayload.division || targetCarrier.division;
  const nextShipStationId =
    updatePayload.shipStationId || targetCarrier.shipStationId;

  if (nextDivision && nextShipStationId) {
    const idVariants = getShipStationIdVariants(nextShipStationId);
    const conflict = await Carrier.findOne({
      _id: { $ne: targetCarrier._id },
      division: nextDivision,
      shipStationId: { $in: idVariants },
    });

    if (conflict) {
      return next(
        new AppError(
          `ShipStation account ${nextShipStationId} is already configured for this division on another profile.`,
          400,
        ),
      );
    }
  }

  const carrier = await Carrier.findByIdAndUpdate(
    targetCarrier._id,
    updatePayload,
    {
      new: true,
      runValidators: true,
    },
  ).populate('division', 'divisionName divisionCode');

  res.status(200).json({
    status: 'success',
    data: { carrier },
  });
});

// @desc    Remove a carrier integration profile
// @route   DELETE /api/v1/carriers/:id
export const deleteCarrier = catchAsync(async (req, res, next) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return next(new AppError('Invalid carrier ID format', 400));
  }

  const carrier = await Carrier.findByIdAndDelete(req.params.id);

  if (!carrier) {
    return next(new AppError('No carrier profile found with that ID', 404));
  }

  res.status(204).json({
    status: 'success',
    data: null,
  });
});