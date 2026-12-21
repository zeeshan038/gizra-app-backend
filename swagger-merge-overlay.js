const fs = require('fs');
const path = require('path');

const OVERLAY_FILE = path.join(__dirname, 'swagger.openapi-overlay.json');
const CHAT_OVERLAY_FILE = path.join(__dirname, 'swagger.chat.overlay.json');
const REVIEWS_OVERLAY_FILE = path.join(__dirname, 'swagger.reviews.overlay.json');
const PAYMENT_OVERLAY_FILE = path.join(__dirname, 'swagger.payment.overlay.json');
const COUPON_OVERLAY_FILE = path.join(__dirname, 'swagger.coupon.overlay.json');
const ADMIN_COUPON_OVERLAY_FILE = path.join(__dirname, 'swagger.admin.coupon.overlay.json');
const CATALOG_OVERLAY_FILE = path.join(__dirname, 'swagger.catalog.overlay.json');
const HOME_CATEGORIES_OVERLAY_FILE = path.join(__dirname, 'swagger.homeCategories.overlay.json');
const ANALYTICS_OVERLAY_FILE = path.join(__dirname, 'swagger.analytics.overlay.json');
const POS_OVERLAY_FILE = path.join(__dirname, 'swagger.pos.overlay.json');
const ADMIN_POS_OVERLAY_FILE = path.join(__dirname, 'swagger.admin.pos.overlay.json');
const ADMIN_DM_COURIER_PERFORMANCE_OVERLAY_FILE = path.join(
  __dirname,
  'swagger.admin.dm-courier-performance.overlay.json'
);
const VENDOR_POS_INTEGRATION_OVERLAY_FILE = path.join(
  __dirname,
  'swagger.vendor.pos-integration.overlay.json'
);
const VENDOR_DISPATCH_OVERLAY_FILE = path.join(
  __dirname,
  'swagger.vendor.dispatch.overlay.json'
);
const TEMPORARY_PAUSE_OVERLAY_FILE = path.join(__dirname, 'swagger.temporary-pause.overlay.json');
const APP_FEEDBACK_OVERLAY_FILE = path.join(__dirname, 'swagger.app-feedback.overlay.json');
const SCHEDULED_ORDERS_OVERLAY_FILE = path.join(__dirname, 'swagger.scheduled-orders.overlay.json');
const PROMO_STUDIO_OVERLAY_FILE = path.join(__dirname, 'swagger.promo-studio.overlay.json');
const CUSTOMER_WALLET_OVERLAY_FILE = path.join(__dirname, 'swagger.customer.wallet.overlay.json');
const ADMIN_CUSTOMER_WALLET_OVERLAY_FILE = path.join(
  __dirname,
  'swagger.admin.customer-wallet.overlay.json'
);

function normalizePathKey(routePath) {
  if (!routePath) return routePath;
  let p = routePath;
  if (p.startsWith('/api/')) p = p.slice(4);
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p;
}

/** Match autogen path keys that differ only by a trailing slash. */
function resolveExistingPathKey(paths, rawPath) {
  if (paths[rawPath]) return rawPath;
  const normalized = normalizePathKey(rawPath);
  if (paths[normalized]) return normalized;
  for (const key of Object.keys(paths)) {
    if (normalizePathKey(key) === normalized) return key;
  }
  return rawPath;
}

function loadOverlayFile(filePath, label) {
  if (!fs.existsSync(filePath)) {
    console.warn(`${label} not found — skip`);
    return null;
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

function loadOverlay() {
  const main = loadOverlayFile(OVERLAY_FILE, 'swagger.openapi-overlay.json');
  if (!main) return null;

  const chat = loadOverlayFile(CHAT_OVERLAY_FILE, 'swagger.chat.overlay.json');
  if (chat) {
    main.paths = { ...(main.paths || {}), ...(chat.paths || {}) };
    mergeComponents(main, chat.components);
    if (Array.isArray(chat.tags) && chat.tags.length) {
      main.tags = [...(main.tags || []), ...chat.tags];
    }
  }

  const reviews = loadOverlayFile(REVIEWS_OVERLAY_FILE, 'swagger.reviews.overlay.json');
  if (reviews) {
    main.paths = { ...(main.paths || {}), ...(reviews.paths || {}) };
    mergeComponents(main, reviews.components);
    if (Array.isArray(reviews.tags) && reviews.tags.length) {
      main.tags = [...(main.tags || []), ...reviews.tags];
    }
  }

  const payment = loadOverlayFile(PAYMENT_OVERLAY_FILE, 'swagger.payment.overlay.json');
  if (payment) {
    main.paths = { ...(main.paths || {}), ...(payment.paths || {}) };
    mergeComponents(main, payment.components);
    if (Array.isArray(payment.tags) && payment.tags.length) {
      main.tags = [...(main.tags || []), ...payment.tags];
    }
  }

  const coupon = loadOverlayFile(COUPON_OVERLAY_FILE, 'swagger.coupon.overlay.json');
  if (coupon) {
    main.paths = { ...(main.paths || {}), ...(coupon.paths || {}) };
    mergeComponents(main, coupon.components);
    if (Array.isArray(coupon.tags) && coupon.tags.length) {
      main.tags = [...(main.tags || []), ...coupon.tags];
    }
  }

  const adminCoupon = loadOverlayFile(ADMIN_COUPON_OVERLAY_FILE, 'swagger.admin.coupon.overlay.json');
  if (adminCoupon) {
    main.paths = { ...(main.paths || {}), ...(adminCoupon.paths || {}) };
    mergeComponents(main, adminCoupon.components);
    if (Array.isArray(adminCoupon.tags) && adminCoupon.tags.length) {
      main.tags = [...(main.tags || []), ...adminCoupon.tags];
    }
  }

  const catalog = loadOverlayFile(CATALOG_OVERLAY_FILE, 'swagger.catalog.overlay.json');
  if (catalog) {
    main.paths = { ...(main.paths || {}), ...(catalog.paths || {}) };
    mergeComponents(main, catalog.components);
    if (Array.isArray(catalog.tags) && catalog.tags.length) {
      main.tags = [...(main.tags || []), ...catalog.tags];
    }
  }

  const homeCategories = loadOverlayFile(HOME_CATEGORIES_OVERLAY_FILE, 'swagger.homeCategories.overlay.json');
  if (homeCategories) {
    main.paths = { ...(main.paths || {}), ...(homeCategories.paths || {}) };
    mergeComponents(main, homeCategories.components);
    if (Array.isArray(homeCategories.tags) && homeCategories.tags.length) {
      main.tags = [...(main.tags || []), ...homeCategories.tags];
    }
  }

  const analytics = loadOverlayFile(ANALYTICS_OVERLAY_FILE, 'swagger.analytics.overlay.json');
  if (analytics) {
    main.paths = { ...(main.paths || {}), ...(analytics.paths || {}) };
    mergeComponents(main, analytics.components);
    if (Array.isArray(analytics.tags) && analytics.tags.length) {
      main.tags = [...(main.tags || []), ...analytics.tags];
    }
  }

  const pos = loadOverlayFile(POS_OVERLAY_FILE, 'swagger.pos.overlay.json');
  if (pos) {
    main.paths = { ...(main.paths || {}), ...(pos.paths || {}) };
    mergeComponents(main, pos.components);
    if (Array.isArray(pos.tags) && pos.tags.length) {
      main.tags = [...(main.tags || []), ...pos.tags];
    }
    if (pos.info && typeof pos.info === 'object') {
      main.info = { ...(main.info || {}), ...pos.info, title: main.info?.title || pos.info.title };
    }
  }

  const adminPos = loadOverlayFile(ADMIN_POS_OVERLAY_FILE, 'swagger.admin.pos.overlay.json');
  if (adminPos) {
    main.paths = { ...(main.paths || {}), ...(adminPos.paths || {}) };
    mergeComponents(main, adminPos.components);
    if (Array.isArray(adminPos.tags) && adminPos.tags.length) {
      main.tags = [...(main.tags || []), ...adminPos.tags];
    }
  }

  const adminDmCourierPerformance = loadOverlayFile(
    ADMIN_DM_COURIER_PERFORMANCE_OVERLAY_FILE,
    'swagger.admin.dm-courier-performance.overlay.json'
  );
  if (adminDmCourierPerformance) {
    main.paths = { ...(main.paths || {}), ...(adminDmCourierPerformance.paths || {}) };
    mergeComponents(main, adminDmCourierPerformance.components);
    if (Array.isArray(adminDmCourierPerformance.tags) && adminDmCourierPerformance.tags.length) {
      main.tags = [...(main.tags || []), ...adminDmCourierPerformance.tags];
    }
  }

  const vendorPos = loadOverlayFile(
    VENDOR_POS_INTEGRATION_OVERLAY_FILE,
    'swagger.vendor.pos-integration.overlay.json'
  );
  if (vendorPos) {
    main.paths = { ...(main.paths || {}), ...(vendorPos.paths || {}) };
    mergeComponents(main, vendorPos.components);
    if (Array.isArray(vendorPos.tags) && vendorPos.tags.length) {
      main.tags = [...(main.tags || []), ...vendorPos.tags];
    }
  }

  const vendorDispatch = loadOverlayFile(
    VENDOR_DISPATCH_OVERLAY_FILE,
    'swagger.vendor.dispatch.overlay.json'
  );
  if (vendorDispatch) {
    main.paths = { ...(main.paths || {}), ...(vendorDispatch.paths || {}) };
    mergeComponents(main, vendorDispatch.components);
    if (Array.isArray(vendorDispatch.tags) && vendorDispatch.tags.length) {
      main.tags = [...(main.tags || []), ...vendorDispatch.tags];
    }
  }

  const temporaryPause = loadOverlayFile(
    TEMPORARY_PAUSE_OVERLAY_FILE,
    'swagger.temporary-pause.overlay.json'
  );
  if (temporaryPause) {
    main.paths = { ...(main.paths || {}), ...(temporaryPause.paths || {}) };
    mergeComponents(main, temporaryPause.components);
    if (Array.isArray(temporaryPause.tags) && temporaryPause.tags.length) {
      main.tags = [...(main.tags || []), ...temporaryPause.tags];
    }
  }

  const appFeedback = loadOverlayFile(
    APP_FEEDBACK_OVERLAY_FILE,
    'swagger.app-feedback.overlay.json'
  );
  if (appFeedback) {
    main.paths = { ...(main.paths || {}), ...(appFeedback.paths || {}) };
    mergeComponents(main, appFeedback.components);
    if (Array.isArray(appFeedback.tags) && appFeedback.tags.length) {
      main.tags = [...(main.tags || []), ...appFeedback.tags];
    }
  }

  const scheduledOrders = loadOverlayFile(
    SCHEDULED_ORDERS_OVERLAY_FILE,
    'swagger.scheduled-orders.overlay.json'
  );
  if (scheduledOrders) {
    main.paths = { ...(main.paths || {}), ...(scheduledOrders.paths || {}) };
    mergeComponents(main, scheduledOrders.components);
    if (Array.isArray(scheduledOrders.tags) && scheduledOrders.tags.length) {
      main.tags = [...(main.tags || []), ...scheduledOrders.tags];
    }
  }

  const promoStudio = loadOverlayFile(PROMO_STUDIO_OVERLAY_FILE, 'swagger.promo-studio.overlay.json');
  if (promoStudio) {
    main.paths = { ...(main.paths || {}), ...(promoStudio.paths || {}) };
    mergeComponents(main, promoStudio.components);
    if (Array.isArray(promoStudio.tags) && promoStudio.tags.length) {
      main.tags = [...(main.tags || []), ...promoStudio.tags];
    }
  }

  const customerWallet = loadOverlayFile(
    CUSTOMER_WALLET_OVERLAY_FILE,
    'swagger.customer.wallet.overlay.json'
  );
  if (customerWallet) {
    main.paths = { ...(main.paths || {}), ...(customerWallet.paths || {}) };
    mergeComponents(main, customerWallet.components);
    if (Array.isArray(customerWallet.tags) && customerWallet.tags.length) {
      main.tags = [...(main.tags || []), ...customerWallet.tags];
    }
  }

  const adminCustomerWallet = loadOverlayFile(
    ADMIN_CUSTOMER_WALLET_OVERLAY_FILE,
    'swagger.admin.customer-wallet.overlay.json'
  );
  if (adminCustomerWallet) {
    main.paths = { ...(main.paths || {}), ...(adminCustomerWallet.paths || {}) };
    mergeComponents(main, adminCustomerWallet.components);
    if (Array.isArray(adminCustomerWallet.tags) && adminCustomerWallet.tags.length) {
      main.tags = [...(main.tags || []), ...adminCustomerWallet.tags];
    }
  }

  return main;
}

function indexOverlayPaths(overlay) {
  const index = new Map();
  for (const [rawPath, methods] of Object.entries(overlay.paths || {})) {
    if (rawPath.startsWith('/swagger')) continue;
    const key = normalizePathKey(rawPath);
    if (!index.has(key)) index.set(key, {});
    const bucket = index.get(key);
    for (const [method, operation] of Object.entries(methods)) {
      if (method === 'parameters' || !operation || typeof operation !== 'object') continue;
      bucket[method.toLowerCase()] = operation;
    }
  }
  return index;
}

function mergeResponses(baseResponses, overlayResponses) {
  if (!overlayResponses) return baseResponses;
  const out = baseResponses ? JSON.parse(JSON.stringify(baseResponses)) : {};
  for (const [code, overlayRes] of Object.entries(overlayResponses)) {
    if (!overlayRes || typeof overlayRes !== 'object') continue;
    if (!out[code]) {
      out[code] = JSON.parse(JSON.stringify(overlayRes));
      continue;
    }
    const merged = { ...out[code], ...overlayRes };
    if (overlayRes.content) merged.content = overlayRes.content;
    if (overlayRes.description) merged.description = overlayRes.description;
    out[code] = merged;
  }
  return out;
}

function mergeOperation(baseOp, overlayOp) {
  if (!overlayOp) return baseOp;
  if (!baseOp) return JSON.parse(JSON.stringify(overlayOp));

  const merged = { ...baseOp };

  for (const field of ['summary', 'description', 'operationId', 'deprecated']) {
    if (overlayOp[field] != null && overlayOp[field] !== '') {
      merged[field] = overlayOp[field];
    }
  }

  if (overlayOp.tags?.length) merged.tags = overlayOp.tags;
  if (overlayOp.security) merged.security = overlayOp.security;
  if (overlayOp.parameters === false) {
    delete merged.parameters;
  } else if (overlayOp.parameters?.length) {
    merged.parameters = overlayOp.parameters;
  }
  if (overlayOp.requestBody === false) {
    delete merged.requestBody;
  } else if (overlayOp.requestBody) {
    merged.requestBody = overlayOp.requestBody;
  }
  merged.responses = mergeResponses(baseOp.responses, overlayOp.responses);

  return merged;
}

function mergeComponents(target, overlayComponents) {
  if (!overlayComponents) return;
  if (!target.components) target.components = {};
  if (overlayComponents.securitySchemes) {
    target.components.securitySchemes = {
      ...(target.components.securitySchemes || {}),
      ...overlayComponents.securitySchemes
    };
  }
  if (overlayComponents.parameters) {
    target.components.parameters = {
      ...(target.components.parameters || {}),
      ...overlayComponents.parameters
    };
  }
  if (overlayComponents.schemas) {
    target.components.schemas = {
      ...(target.components.schemas || {}),
      ...overlayComponents.schemas
    };
  }
  if (overlayComponents.responses) {
    target.components.responses = {
      ...(target.components.responses || {}),
      ...overlayComponents.responses
    };
  }
}

/**
 * Apply hand-maintained OpenAPI (bodies, schemas, examples) onto autogen paths.
 * Overlay wins on conflicts; autogen-only routes keep generated docs.
 */
function applyOpenApiOverlay(swaggerDoc, paths) {
  const overlay = loadOverlay();
  if (!overlay) return 0;

  mergeComponents(swaggerDoc, overlay.components);

  if (Array.isArray(overlay.tags) && overlay.tags.length) {
    swaggerDoc.tags = overlay.tags;
  }

  const overlayIndex = indexOverlayPaths(overlay);
  let mergedOps = 0;

  for (const [routePath, methods] of Object.entries(paths)) {
    const overlayMethods = overlayIndex.get(normalizePathKey(routePath));
    if (!overlayMethods) continue;

    for (const [method, endpoint] of Object.entries(methods)) {
      if (method === 'parameters' || !endpoint || typeof endpoint !== 'object') continue;
      const overlayOp = overlayMethods[method.toLowerCase()];
      if (!overlayOp) continue;
      paths[routePath][method] = mergeOperation(endpoint, overlayOp);
      mergedOps++;
    }
  }

  // Routes documented only in overlay (e.g. new consumer endpoints before autogen picks them up)
  for (const [rawPath, overlayMethods] of Object.entries(overlay.paths || {})) {
    if (rawPath.startsWith('/swagger')) continue;
    const routePath = resolveExistingPathKey(paths, rawPath);
    if (!paths[routePath]) paths[routePath] = {};
    for (const [method, overlayOp] of Object.entries(overlayMethods)) {
      if (method === 'parameters' || !overlayOp || typeof overlayOp !== 'object') continue;
      const m = method.toLowerCase();
      if (!paths[routePath][m]) {
        paths[routePath][m] = JSON.parse(JSON.stringify(overlayOp));
        mergedOps++;
        continue;
      }
      paths[routePath][m] = mergeOperation(paths[routePath][m], overlayOp);
      mergedOps++;
    }
  }

  return mergedOps;
}

module.exports = {
  applyOpenApiOverlay,
  normalizePathKey,
  OVERLAY_FILE
};
