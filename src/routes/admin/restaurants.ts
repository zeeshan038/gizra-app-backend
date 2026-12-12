import express from 'express';
import multer from 'multer';
import {
  bulkExportAdminRestaurants,
  bulkImportAdminRestaurants,
  createAdminRestaurantHandler,
  downloadBulkImportTemplate,
  duplicateAdminRestaurantHandler,
  getAdminRestaurant,
  getAdminRestaurantPosTerminals,
  getAdminRestaurantStats,
  listAdminRestaurantCuisines,
  listAdminRestaurantJoinRequests,
  listAdminRestaurants,
  patchAdminRestaurant,
  patchAdminRestaurantStatus,
} from '../../controllers/admin/restaurant';
import { verifyAdmin } from '../../middlewares/verifyAdmin';

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

router.use(verifyAdmin);

router.get('/list', listAdminRestaurants);
router.get('/stats', getAdminRestaurantStats);
router.get('/join-requests', listAdminRestaurantJoinRequests);
router.get('/cuisines', listAdminRestaurantCuisines);
router.post('/create', createAdminRestaurantHandler);
router.post('/bulk-import', upload.single('upload_excel'), bulkImportAdminRestaurants);
router.post('/bulk-export', bulkExportAdminRestaurants);
router.get('/bulk-import/template', downloadBulkImportTemplate);
router.post('/:id/duplicate', duplicateAdminRestaurantHandler);
router.get('/:id/pos-terminals', getAdminRestaurantPosTerminals);
router.get('/:id', getAdminRestaurant);
router.patch('/:id/status', patchAdminRestaurantStatus);
router.patch('/:id', patchAdminRestaurant);

export default router;
