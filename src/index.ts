import './loadEnv';
import { swaggerUiCustomerOptions } from './utils/swaggerUiCustomerOptions';
import http from 'http';
import express, { NextFunction, Request, Response } from 'express';
import { initSocketServer } from './sockets';
import cors from 'cors';
import apiRouter from './routes/index';
import hyperPayRoutes from './routes/payment/hyperpay';
import './config/firebase';
import { connectDB, startKeepalive } from './config/database';
import { startPosWebhookWorker } from './utils/pos/queue/worker';
import { startAbandonedCartWorker } from './utils/analytics/worker';
import { startWhatsappWorker } from './utils/whatsapp/worker';
import swaggerUi from 'swagger-ui-express';
import fs from 'fs';
import path from 'path';

const app = express();
const origins =[
  "http://localhost:5174",
  "http://localhost:5173",
  "http://localhost:5175",
  "https://vendor.gizra.app",
  "https://gizra-restaurant-pannel.vercel.app",
  'https://restaurant.gizra.app',
  'https://admin.gizra.app',
  'https://driver.gizra.app',
  'https://gizra.app',
  'https://www.gizra.app',
  "https://dev.admin.gizra.app",
  'https://dev.restaurant.gizra.app',
]
app.use(cors({
  origin: origins,
  credentials: true
}));

// Patch BigInt toJSON to prevent serialization errors globally
(BigInt.prototype as any).toJSON = function () {
    return this.toString();
};

// Middleware to parse JSON bodies
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Mount our routes
app.use('/api', apiRouter);
/** PHP parity: /payment/hyperpay/* (not under /api) — register notify URL with HYP as-is */
app.use('/payment/hyperpay', hyperPayRoutes);

/** Always JSON for API failures (avoid HTML "<!DOCTYPE" parse errors in clients). */
app.use('/api', (err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    return next(err);
  }
  console.error('[api]', err);
  const msg = err instanceof Error ? err.message : 'Internal Server Error';
  return res.status(500).json({ status: false, msg });
});

// Swagger Setup (role specs at repo root — same pattern as Jikanzo)
const openApiDir = path.join(__dirname, '..');

function loadOpenApi(filename: string) {
  return JSON.parse(fs.readFileSync(path.join(openApiDir, filename), 'utf-8'));
}

const swaggerCustomer = loadOpenApi('swagger-customer.json');
const swaggerVendor = loadOpenApi('swagger-vendor.json');
const swaggerDriver = loadOpenApi('swagger-driver.json');
const swaggerAdmin = loadOpenApi('swagger-admin.json');
const swaggerPos = loadOpenApi('swagger-pos.json');
const swaggerCombined = loadOpenApi('swagger.json');

const sendJson =
  (doc: object) =>
  (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'application/json');
    res.send(doc);
  };

app.get('/swagger-customer.json', sendJson(swaggerCustomer));
app.get('/swagger-vendor.json', sendJson(swaggerVendor));
app.get('/swagger-driver.json', sendJson(swaggerDriver));
app.get('/swagger-admin.json', sendJson(swaggerAdmin));
app.get('/swagger-pos.json', sendJson(swaggerPos));
app.get('/swagger.json', sendJson(swaggerCombined));

// serveFiles embeds each spec in its own swagger-ui-init.js (shared swaggerUi.serve breaks multi-spec)
const swaggerExplorerOpts = {
  swaggerOptions: {
    ...swaggerUiCustomerOptions.swaggerOptions,
    urls: [
      { url: '/swagger-customer.json', name: 'Customer' },
      { url: '/swagger-vendor.json', name: 'Vendor' },
      { url: '/swagger-driver.json', name: 'Driver' },
      { url: '/swagger-admin.json', name: 'Admin' },
      { url: '/swagger-pos.json', name: 'POS Partner' },
    ],
  },
};

app.use(
  '/swagger/customer',
  ...swaggerUi.serveFiles(swaggerCustomer),
  swaggerUi.setup(swaggerCustomer, swaggerUiCustomerOptions)
);
app.use(
  '/swagger/vendor',
  ...swaggerUi.serveFiles(swaggerVendor),
  swaggerUi.setup(swaggerVendor, { customSiteTitle: 'Gizra Vendor API' })
);
app.use(
  '/swagger/driver',
  ...swaggerUi.serveFiles(swaggerDriver),
  swaggerUi.setup(swaggerDriver, { customSiteTitle: 'Gizra Driver API' })
);
app.use(
  '/swagger/admin',
  ...swaggerUi.serveFiles(swaggerAdmin),
  swaggerUi.setup(swaggerAdmin, { customSiteTitle: 'Gizra Admin API' })
);
app.use(
  '/swagger/pos',
  ...swaggerUi.serveFiles(swaggerPos),
  swaggerUi.setup(swaggerPos, { customSiteTitle: 'Gizra Third-Party POS API' })
);
app.use(
  '/swagger',
  ...swaggerUi.serveFiles(undefined, swaggerExplorerOpts),
  swaggerUi.setup(null, { ...swaggerExplorerOpts, explorer: true, customSiteTitle: 'Gizra API' })
);

const port = process.env.PORT || 3000;

connectDB()
  .then(async () => {
    startKeepalive();
    startPosWebhookWorker();
    startAbandonedCartWorker();
    startWhatsappWorker();
    const httpServer = http.createServer(app);
    await initSocketServer(httpServer);
    httpServer.listen(port, () => {
      console.log(`Server is running on port ${port}`);
    });
  })
  .catch(() => {
    process.exit(1);
  });

export default app;
