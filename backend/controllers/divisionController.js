import Division from '../models/Division.js';
import Carrier from '../models/Carrier.js';
import TypePiece from '../models/TypePiece.js';
import Inventory from '../models/Inventory.js';
import { catchAsync } from '../utils/catchAsync.js';
import AppError from '../utils/AppError.js';
import { createTag } from '../services/shipStationService.js';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import crypto from 'crypto';
import path from 'path';

// --- AWS S3 CONFIGURATION ---
const s3 = new S3Client({
  region: process.env.AWS_REGION,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
});

// Helper: safely sync a division tag to ShipStation without blocking DB saves
const syncDivisionTagToShipStation = async (tagString, divisionId) => {
  const cleanedTag = String(tagString || '').trim();
  if (!cleanedTag) return;

  try {
    await createTag({
      name: cleanedTag,
      color: '#3b82f6',
    });
  } catch (ssError) {
    console.error(
      `[ShipStation Warning]: Failed to sync tag "${cleanedTag}" for division ${divisionId}`,
      ssError.message,
    );
  }
};

// @desc    Upload division logo to S3
// @route   PUT /api/v1/divisions/:id/logo
export const uploadDivisionLogo = catchAsync(async (req, res, next) => {
  if (!req.file) {
    return next(new AppError('Please provide an image file.', 400));
  }

  // Authorization Check
  if (req.user && req.user.role !== 'admin' && req.user.role !== 'super_admin') {
    const isAuthorized = req.user.divisions.some(
      (assignedId) => assignedId.toString() === req.params.id,
    );
    if (!isAuthorized) {
      return next(
        new AppError('You do not have permission to modify this division.', 403),
      );
    }
  }

  const division = await Division.findById(req.params.id);
  if (!division) {
    return next(new AppError('No division found with that ID', 404));
  }

  // Generate unique filename
  const fileExtension = path.extname(req.file.originalname);
  const randomString = crypto.randomBytes(8).toString('hex');
  const s3FileName = `division-logos/${division._id}-${randomString}${fileExtension}`;

  // S3 Upload Parameters
  const params = {
    Bucket: process.env.AWS_S3_BUCKET_NAME,
    Key: s3FileName,
    Body: req.file.buffer,
    ContentType: req.file.mimetype,
  };

  // Upload to S3
  const command = new PutObjectCommand(params);
  await s3.send(command);

  // The public URL formulation
  const logoUrl = `https://${process.env.AWS_S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/${s3FileName}`;

  // Update Database
  division.divisionLogo = logoUrl;
  await division.save();

  // Repopulate user access before returning to match standard update responses
  await division.populate('customer', 'customerName contactEmail');
  await division.populate({
    path: 'users',
    select: 'name email role portal isActive',
  });

  res.status(200).json({
    status: 'success',
    data: { division },
  });
});

// @desc    Create a new division
// @route   POST /api/v1/divisions
// @route   POST /api/v1/customers/:customerId/divisions
export const createDivision = catchAsync(async (req, res, next) => {
  // Support nested routing creation
  if (!req.body.customer && req.params.customerId) {
    req.body.customer = req.params.customerId;
  }

  if (Object.prototype.hasOwnProperty.call(req.body, 'tagName')) {
    req.body.tagName = String(req.body.tagName ?? '').trim();
  }

  const division = await Division.create(req.body);

  // Populate customer before returning
  await division.populate('customer', 'customerName contactEmail');

  // ==========================================
  // SHIPSTATION INTEGRATION: Auto-Create Tag
  // ==========================================
  const tagString =
    division.tagName || division.divisionCode || division.divisionName;
  await syncDivisionTagToShipStation(tagString, division._id);

  res.status(201).json({
    status: 'success',
    data: { division },
  });
});

// @desc    Get all divisions
// @route   GET /api/v1/divisions
// @route   GET /api/v1/customers/:customerId/divisions
export const getAllDivisions = catchAsync(async (req, res, next) => {
  let filter = {};

  // Support fetching exclusively for one customer
  if (req.params.customerId) {
    filter.customer = req.params.customerId;
  }

  // ==========================================
  // SECURITY: TENANT ISOLATION
  // ==========================================
  if (req.user && req.user.role !== 'admin' && req.user.role !== 'super_admin') {
    filter._id = { $in: req.user.divisions };
  }

  const divisions = await Division.find(filter)
    .populate('customer', 'customerName contactEmail')
    .populate({
      path: 'users',
      select: 'name email role portal isActive',
    })
    .sort('divisionName');

  res.status(200).json({
    status: 'success',
    results: divisions.length,
    data: { divisions },
  });
});

// @desc    Get a single division by ID
// @route   GET /api/v1/divisions/:id
export const getDivision = catchAsync(async (req, res, next) => {
  const division = await Division.findById(req.params.id)
    .populate('customer', 'customerName contactEmail')
    .populate({
      path: 'users',
      select: 'name email role portal isActive',
    });

  if (!division) {
    return next(new AppError('No division found with that ID', 404));
  }

  // ==========================================
  // SECURITY: ID GUESSING PREVENTION
  // ==========================================
  if (req.user && req.user.role !== 'admin' && req.user.role !== 'super_admin') {
    const isAuthorized = req.user.divisions.some(
      (assignedId) => assignedId.toString() === division._id.toString(),
    );

    if (!isAuthorized) {
      return next(
        new AppError(
          'You do not have permission to access this division workspace.',
          403,
        ),
      );
    }
  }

  res.status(200).json({
    status: 'success',
    data: { division },
  });
});

// @desc    Update a division (supports updating tagName + syncing tag to ShipStation)
// @route   PUT /api/v1/divisions/:id
export const updateDivision = catchAsync(async (req, res, next) => {
  // Check authorization before allowing update
  if (req.user && req.user.role !== 'admin' && req.user.role !== 'super_admin') {
    const isAuthorized = req.user.divisions.some(
      (assignedId) => assignedId.toString() === req.params.id,
    );
    if (!isAuthorized) {
      return next(
        new AppError('You do not have permission to modify this division.', 403),
      );
    }
  }

  const existingDivision = await Division.findById(req.params.id);
  if (!existingDivision) {
    return next(new AppError('No division found with that ID', 404));
  }

  const updatePayload = { ...req.body };
  const hasTagUpdate = Object.prototype.hasOwnProperty.call(
    updatePayload,
    'tagName',
  );

  if (hasTagUpdate) {
    updatePayload.tagName = String(updatePayload.tagName ?? '').trim();
  }

  const division = await Division.findByIdAndUpdate(
    req.params.id,
    updatePayload,
    {
      new: true,
      runValidators: true,
    },
  )
    .populate('customer', 'customerName contactEmail')
    .populate({
      path: 'users',
      select: 'name email role portal isActive',
    });

  // If a new/changed tagName was saved, ensure it exists in ShipStation as well
  if (
    hasTagUpdate &&
    division.tagName &&
    division.tagName !== existingDivision.tagName
  ) {
    await syncDivisionTagToShipStation(division.tagName, division._id);
  }

  res.status(200).json({
    status: 'success',
    data: { division },
  });
});

// @desc    Delete a division and cascade delete its scoped assets
// @route   DELETE /api/v1/divisions/:id
export const deleteDivision = catchAsync(async (req, res, next) => {
  // Restrict destructive actions to system administrators
  if (req.user && req.user.role !== 'admin' && req.user.role !== 'super_admin') {
    return next(
      new AppError('Only system administrators can delete divisions.', 403),
    );
  }

  const division = await Division.findById(req.params.id);

  if (!division) {
    return next(new AppError('No division found with that ID', 404));
  }

  // ==========================================
  // CASCADING DELETES (Data Integrity)
  // ==========================================
  await Carrier.deleteMany({ division: division._id });
  await TypePiece.deleteMany({ division: division._id });
  await Inventory.deleteMany({ division: division._id });

  await division.deleteOne();

  res.status(204).json({
    status: 'success',
    data: null,
  });
});