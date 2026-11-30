import express from 'express';
import posOrderRoutes from './orders';
import posRestaurantRoutes from './restaurant';
import posDispatchRoutes from './dispatch';

const router = express.Router();

router.use('/orders', posOrderRoutes);
router.use('/restaurant', posRestaurantRoutes);
router.use('/dispatch', posDispatchRoutes);

export default router;
