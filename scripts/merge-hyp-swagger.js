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
  track.get.parameters = track.get.parameters || [];
  const hasPayment = track.get.parameters.some((p) => p.name === 'payment_request_id');
  if (!hasPayment) {
    track.get.parameters.push({
      name: 'payment_request_id',
      in: 'query',
      required: false,
      schema: { type: 'string', format: 'uuid' },
      description: 'Track by payment (xor order_id). Owner must match JWT user.',
    });
  }
  const orderIdParam = track.get.parameters.find((p) => p.name === 'order_id');
  if (orderIdParam) orderIdParam.required = false;
  track.get.description =
    `${track.get.description || ''}\n\nProvide **order_id** or **payment_request_id** (not both).`;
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
  gen.post.description =
    `${gen.post.description || ''}\n\n**Payment-first (no order_id):** full checkout body + hyper_pay; may return order_id when pending-order checkout is enabled server-side.\n**B2:** pass order_id for unpaid order.`;
}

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

fs.writeFileSync(swaggerPath, `${JSON.stringify(swagger, null, 2)}\n`);
console.log('Merged HYP paths into swagger-customer.json');