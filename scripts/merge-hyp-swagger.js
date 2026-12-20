#!/usr/bin/env node
/* eslint-disable no-console */
const fs = require('fs');
const path = require('path');

const swaggerPath = path.join(__dirname, '..', 'swagger-customer.json');
const snippetsPath = path.join(__dirname, '..', 'docs', 'HYP_SWAGGER_SNIPPETS.json');

const swagger = JSON.parse(fs.readFileSync(swaggerPath, 'utf8'));
const snippets = JSON.parse(fs.readFileSync(snippetsPath, 'utf8'));

Object.assign(swagger.paths, snippets);

const track = swagger.paths['/consumer/order/track'];
if (track?.get) {
  track.get.tags = ['Consumer Digital Payment (HyperPay)', 'Consumer Orders'];
}

const gen = swagger.paths['/consumer/order/generate-payment-link'];
if (gen?.post) {
  gen.post.parameters = gen.post.parameters || [];
  const hasIdem = gen.post.parameters.some((p) => p.name === 'Idempotency-Key');
  if (!hasIdem) {
    gen.post.parameters.push({
      name: 'Idempotency-Key',
      in: 'header',
      required: false,
      schema: { type: 'string' },
      description: 'Customer-scoped checkout idempotency (payment-first flow).',
    });
  }
  const nativeWalletNote =
    '**Native wallets:** checkout_mode native_wallet when HYP_NATIVE_WALLET_CHECKOUT=1 — returns native_wallet_config; POST /consumer/order/hyperpay/native-wallet with wallet_token.';
  if (!String(gen.post.description || '').includes('native_wallet')) {
    gen.post.description =
      `${gen.post.description || ''}\n\n**Payment-first (no order_id):** full checkout body + hyper_pay; may return order_id when pending-order checkout is enabled server-side.\n**B2:** pass order_id for unpaid order.\n**Embed:** checkout_mode embed when HYP_EMBED_CHECKOUT=1 — returns embedded_checkout_url; see GET /payment/hyperpay/embed.\n**${nativeWalletNote}`;
  }
}

function patchCheckoutModeEnums(components) {
  const req = components?.schemas?.ConsumerGeneratePaymentLinkRequest;
  const res = components?.schemas?.ConsumerGeneratePaymentLinkResponse;
  const modes = ['redirect', 'embed', 'native_wallet'];
  if (req?.properties?.checkout_mode) {
    req.properties.checkout_mode.enum = modes;
    req.properties.checkout_mode.description =
      'embed requires HYP_EMBED_CHECKOUT=1. native_wallet requires HYP_NATIVE_WALLET_CHECKOUT=1 and returns native_wallet_config.';
  }
  if (res?.properties?.checkout_mode) {
    res.properties.checkout_mode.enum = modes;
  }
  if (res?.properties && !res.properties.native_wallet_config) {
    res.properties.native_wallet_config = {
      type: 'object',
      description: 'Present when checkout_mode is native_wallet',
      properties: {
        gateway: { type: 'string', example: 'hyp' },
        gateway_merchant_id: { type: 'string', description: 'Hyp masof for gatewayMerchantId + Soft API' },
        google_merchant_id: {
          type: 'string',
          description: 'Google Pay & Wallet Console merchant id (merchantInfo.merchantId)',
        },
        google_pay_environment: { type: 'string', enum: ['TEST', 'PRODUCTION'] },
        allowed_auth_methods: { type: 'array', items: { type: 'string' } },
        allowed_card_networks: { type: 'array', items: { type: 'string' } },
      },
    };
    res.properties.next_step_native_wallet = { type: 'string' };
  }
}

patchCheckoutModeEnums(swagger.components);

swagger.paths['/consumer/order/complete-checkout-payment'] = swagger.paths[
  '/consumer/order/complete-checkout-payment'
] || {};
swagger.paths['/consumer/order/complete-checkout-payment'].post = {
  ...(swagger.paths['/consumer/order/complete-checkout-payment'].post || {}),
  tags: ['Consumer Digital Payment (HyperPay)', 'Consumer Orders'],
  summary: 'Complete legacy payment-first checkout after HYP success',
  security: [{ bearerAuth: [] }],
  requestBody: {
    required: true,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['payment_request_id'],
          properties: {
            payment_request_id: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
  },
};

swagger.paths['/consumer/order/attach-checkout-payment'].post = {
  ...(swagger.paths['/consumer/order/attach-checkout-payment']?.post || {}),
  tags: ['Consumer Digital Payment (HyperPay)', 'Consumer Orders'],
  summary: 'Attach verified paid checkout to existing unpaid order',
  security: [{ bearerAuth: [] }],
  requestBody: {
    required: true,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['order_id', 'payment_request_id'],
          properties: {
            order_id: { oneOf: [{ type: 'integer' }, { type: 'string', pattern: '^\\d+$' }] },
            payment_request_id: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
  },
};

const out = `${JSON.stringify(swagger, null, 2)}\n`;
fs.writeFileSync(swaggerPath, out);

const openapiPath = path.join(__dirname, '..', 'gizra_customer.openapi.json');
fs.writeFileSync(openapiPath, out);
console.log('Merged HYP paths into swagger-customer.json and gizra_customer.openapi.json');
