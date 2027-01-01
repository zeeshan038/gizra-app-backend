import express from 'express';
import { prismaPing } from '../config/database';

const router = express.Router();

/** Same pool as the running API (startup already called connectDB). Never $disconnect here. */
router.get('/health/db', async (_req, res) => {
  try {
    await prismaPing();
    return res.status(200).json({ status: true, db: 'ok' });
  } catch (err) {
    console.error('[health/db]', err);
    return res.status(503).json({ status: false, db: 'unavailable' });
  }
});

//vendor
import vendorUserRoutes from './vendor/user';
import vendorCatalogRoutes from './vendor/catalog';
import vendorOrderRoutes from './vendor/order';
import vendorRestaurantRoutes from './vendor/restaurant';
import vendorShopRoutes from './vendor/shop';
import vendorDispatchRoutes from './vendor/dispatch';
import vendorMessageRoutes from './vendor/message';
import vendorDashboardRoutes from './vendor/dashboard';
import vendorCouponRoutes from './vendor/coupon';
import vendorReviewRoutes from './vendor/review';
import vendorWalletRoutes from './vendor/wallet';
import vendorWithdrawMethodRoutes from './vendor/withdrawMethod';
import vendorReportRoutes from './vendor/reports';
import vendorConfigRoutes from './vendor/config';
import vendorPromoStudioRoutes from './vendor/promo-studio';
//consumer
import consumerUserRoutes from './consumer/user';
//deliveryman
import dmUserRoutes from './deliveryman/user';
import dmOrderRoutes from './deliveryman/order';
import dmMessageRoutes from './deliveryman/message';
import deliveryManConfigRoutes from './deliveryman/config';

//admin
import adminAuthRoutes from './admin/auth';
import adminVendorRoutes from './admin/vendors';
import adminBannerRoutes from './admin/banners';
import adminZoneRoutes from './admin/zones';
import adminDashboardRoutes from './admin/dashboard';
import adminOrderRoutes from './admin/orders';
import adminRestaurantRoutes from './admin/restaurants';
import adminCustomerRoutes from './admin/customers';
import adminCampaignRoutes from './admin/campaigns';
import adminDeliveryMenRoutes from './admin/delivery-men';
import adminDmWeeklyTargetRoutes from './admin/dm-weekly-target';
import adminDmMonthlyLeaderboardRoutes from './admin/dm-monthly-leaderboard';
import adminDmWeeklyHighlightsRoutes from './admin/dm-weekly-highlights';
import adminDmGoalsRoutes from './admin/dm-goals';
import adminCouponRoutes from './admin/coupons';
import adminDisbursementRoutes from './admin/disbursement';
import adminTransactionsRoutes from './admin/transactions';
import adminBusinessSetupRoutes from './admin/business-setup';
import adminPushNotificationRoutes from './admin/push-notifications';
import adminDispatchRoutes from './admin/dispatch';
import adminHomeCategoryRoutes from './admin/home-categories';
import adminReportRoutes from './admin/reports';
import adminMerchantInquiryRoutes from './admin/merchant-inquiries';
import adminDeliveryDistanceTimeRestrictionRoutes from './admin/delivery-distance-time-restriction';
import adminEmergencyServicePauseRoutes from './admin/emergency-service-pause';
import adminPosRoutes from './admin/pos';
import adminAnalyticsRoutes from './admin/analytics';
import adminWhatsappRoutes from './admin/whatsapp';
import adminPaymentReliabilityRoutes from './admin/payment-reliability';
import adminAppFeedbackRoutes from './admin/app-feedback';
import adminPromoStudioRoutes from './admin/promo-studio';
import twilioWebhookRoutes from './webhooks/twilio';
import posRoutes from './pos';
import consumerAnalyticsRoutes from './consumer/analytics';

//vendor
router.use('/vendor/config', vendorConfigRoutes);
router.use('/vendor',vendorUserRoutes);
router.use('/vendor/catalog', vendorCatalogRoutes);
router.use('/vendor/orders', vendorOrderRoutes);
router.use('/vendor/restaurant', vendorRestaurantRoutes);
router.use('/vendor/shop', vendorShopRoutes);
router.use('/vendor/dispatch', vendorDispatchRoutes);
router.use('/vendor/message', vendorMessageRoutes);
router.use('/vendor/dashboard', vendorDashboardRoutes);
router.use('/vendor/coupons', vendorCouponRoutes);
router.use('/vendor/reviews', vendorReviewRoutes);
router.use('/vendor/wallet', vendorWalletRoutes);
router.use('/vendor/withdraw-method', vendorWithdrawMethodRoutes);
router.use('/vendor/reports', vendorReportRoutes);
router.use('/vendor/promo-studio', vendorPromoStudioRoutes);

//consumer
import consumerCartRoutes from './consumer/cart';
import consumerCouponRoutes from './consumer/coupon';
import consumerReviewRoutes from './consumer/review';
import consumerOrderRoutes from './consumer/order';
import consumerRestaurantRoutes from './consumer/restaurant';
import consumerFoodRoutes from './consumer/food';
import consumerDashboardRoutes from './consumer/dashboard';
import consumerAddressRoutes from './consumer/address';
import consumerFavouriteRoutes from './consumer/favourite';
import consumerZoneRoutes from './consumer/zone';
import consumerConfigRoutes from './consumer/config';
import consumerMessageRoutes from './consumer/message';
import consumerWalletRoutes from './consumer/wallet';
import consumerLoyaltyRoutes from './consumer/loyalty';
import consumerCashbackRoutes from './consumer/cashback';
import consumerBannerRoutes from './consumer/banner';
import consumerCampaignRoutes from './consumer/campaign';
import consumerCuisineRoutes from './consumer/cuisine';
import consumerAdvertisementRoutes from './consumer/advertisement';
import consumerPromoStudioRoutes from './consumer/promo-studio';
import consumerAppFeedbackRoutes from './consumer/app-feedback';
import consumerAppReviewAliasRoutes from './consumer/app-review-alias';
import sharedConfigRoutes from './config';
import legalPagesRoutes from './pages';
import publicLandingRoutes from './public/landing';

//consumer — public discover/config first; `/consumer` user router last (auth is per-route, not a catch-all)
router.use('/config', sharedConfigRoutes);
router.use('/pages', legalPagesRoutes);
router.use('/public', publicLandingRoutes);
router.use('/consumer/config', consumerConfigRoutes);
router.use('/consumer/zone', consumerZoneRoutes);
router.use('/consumer/restaurants', consumerRestaurantRoutes);
router.use('/consumer/foods', consumerFoodRoutes);
router.use('/consumer', consumerDashboardRoutes);
router.use('/consumer/cart', consumerCartRoutes);
router.use('/consumer/analytics', consumerAnalyticsRoutes);
router.use('/consumer/coupon', consumerCouponRoutes);
router.use('/consumer/reviews', consumerReviewRoutes);
router.use('/consumer/order', consumerOrderRoutes);
router.use('/consumer/addresses', consumerAddressRoutes);
router.use('/consumer/favourites', consumerFavouriteRoutes);
router.use('/consumer/message', consumerMessageRoutes);
router.use('/consumer/wallet', consumerWalletRoutes);
router.use('/consumer/loyalty-point', consumerLoyaltyRoutes);
router.use('/consumer/cashback', consumerCashbackRoutes);
router.use('/consumer/banners', consumerBannerRoutes);
router.use('/consumer/campaigns', consumerCampaignRoutes);
router.use('/consumer/cuisines', consumerCuisineRoutes);
router.use('/consumer/advertisements', consumerAdvertisementRoutes);
router.use('/consumer/promo-studio', consumerPromoStudioRoutes);
router.use('/consumer/app-feedback', consumerAppFeedbackRoutes);
router.use('/consumer/app-review', consumerAppReviewAliasRoutes);
router.use('/consumer', consumerUserRoutes);

//general upload
import uploadRouter from './upload';
import storageRouter from './storage';

//deliveryman
router.use('/delivery-man/config', deliveryManConfigRoutes);
router.use('/delivery-man', dmUserRoutes);
router.use('/delivery-man/orders', dmOrderRoutes);
router.use('/delivery-man/message', dmMessageRoutes);

//admin
router.use('/admin/auth', adminAuthRoutes);
router.use('/admin/vendors', adminVendorRoutes);
router.use('/admin/banners', adminBannerRoutes);
router.use('/admin/zones', adminZoneRoutes);
router.use('/admin/dashboard', adminDashboardRoutes);
router.use('/admin/orders', adminOrderRoutes);
router.use('/admin/restaurants', adminRestaurantRoutes);
router.use('/admin/customers', adminCustomerRoutes);
router.use('/admin/campaigns', adminCampaignRoutes);
router.use('/admin/delivery-men/weekly-target', adminDmWeeklyTargetRoutes);
router.use('/admin/delivery-men/monthly-leaderboard', adminDmMonthlyLeaderboardRoutes);
router.use('/admin/delivery-men/weekly-highlights', adminDmWeeklyHighlightsRoutes);
router.use('/admin/delivery-men/goals', adminDmGoalsRoutes);
router.use('/admin/delivery-men', adminDeliveryMenRoutes);
router.use('/admin/coupons', adminCouponRoutes);
router.use('/admin/disbursement', adminDisbursementRoutes);
router.use('/admin/transactions', adminTransactionsRoutes);
router.use('/admin/business-setup', adminBusinessSetupRoutes);
router.use('/admin/push-notifications', adminPushNotificationRoutes);
router.use('/admin/dispatch', adminDispatchRoutes);
router.use('/admin/home-categories', adminHomeCategoryRoutes);
router.use('/admin/reports', adminReportRoutes);
router.use('/admin/merchant-inquiries', adminMerchantInquiryRoutes);
router.use('/admin/delivery-distance-time-restriction', adminDeliveryDistanceTimeRestrictionRoutes);
router.use('/admin/emergency-service-pause', adminEmergencyServicePauseRoutes);
router.use('/admin/pos', adminPosRoutes);
router.use('/admin/analytics', adminAnalyticsRoutes);
router.use('/admin/whatsapp', adminWhatsappRoutes);
router.use('/admin/payment-reliability', adminPaymentReliabilityRoutes);
router.use('/admin/app-feedback', adminAppFeedbackRoutes);
router.use('/admin/promo-studio', adminPromoStudioRoutes);

/** Twilio WhatsApp status + inbound (STOP / הסרה) — no admin auth */
router.use('/webhooks/twilio', twilioWebhookRoutes);

/** Third-party POS partner APIs (Bearer API token — not vendor JWT) */
router.use('/v1/pos', posRoutes);

router.use('/upload', uploadRouter);
router.use('/storage', storageRouter);

export default router;