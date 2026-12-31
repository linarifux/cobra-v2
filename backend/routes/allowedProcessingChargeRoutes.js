import express from 'express';
import {
  getAllowedChargesByDivision,
  upsertAllowedChargesByDivision,
  getVisibleChargesForDivision,
} from '../controllers/allowedProcessingChargeController.js';
import { protect, restrictTo } from '../middlewares/authMiddleware.js';

const router = express.Router();

router.use(protect);

// Order Portal & Admin: fetch only the allowed fields + their rates for a division
router.get('/division/:divisionId/visible', getVisibleChargesForDivision);

// Admin: read & save which fields are visible for a division
router
  .route('/division/:divisionId')
  .get(getAllowedChargesByDivision)
  .put(restrictTo('super_admin', 'admin', 'staff'), upsertAllowedChargesByDivision);

export default router;
