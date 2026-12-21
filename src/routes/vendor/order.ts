//NPM Packages
import express from 'express';

//Middlewares
import { verifyVendor } from '../../middlewares/verifyVendor';

//Controllers
import {
  getOrderCounts,
  getOrderDetails,
  getOrderInvoice,
  getPosOrderHistory,
  acknowledgePosOrder,
  listOrders,
  pollRecentOrders,
  posTerminalHeartbeat,
  sendKitchenNote,
  streamVendorOrderEvents,
  updateOrderStatus,
  updateOrderCookingTime,
} from '../../controllers/vendor/Order';

const router = express.Router();

router.use(verifyVendor);

router.get('/counts', getOrderCounts);
router.get('/events', streamVendorOrderEvents);
router.get('/recent', pollRecentOrders);
router.post('/pos-heartbeat', posTerminalHeartbeat);
router.get('/pos-history', getPosOrderHistory);
router.get('/', listOrders);
router.get('/:id/invoice', getOrderInvoice);
router.post('/:id/kitchen-note', sendKitchenNote);
router.post('/:id/pos-ack', acknowledgePosOrder);
router.get('/:id', getOrderDetails);
router.put('/:id/status', updateOrderStatus);
router.put('/:id/cooking-time', updateOrderCookingTime);

export default router;
