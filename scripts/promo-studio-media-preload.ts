/** Test preload: keeps promo-studio media in memory so tests never write to the real R2 bucket. */
import http from 'http';
import type { PutObjectCommand } from '@aws-sdk/client-s3';

const PORT = Number(process.env.PROMO_TEST_MEDIA_PORT || 45931);
process.env.CLOUDFLARE_PUBLIC_URL = `http://127.0.0.1:${PORT}`;
process.env.PROMO_STUDIO_BANNER_MOCK = '1';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { s3 } = require('../src/utils/cloudflare');
export const media = new Map<string, Buffer>();
s3.send = async (command: PutObjectCommand) => {
  media.set(String(command.input.Key), command.input.Body as Buffer);
  return {};
};

http
  .createServer((req, res) => {
    const body = media.get(decodeURIComponent((req.url ?? '').slice(1)));
    res.writeHead(body ? 200 : 404, { 'content-type': 'image/jpeg' });
    res.end(body);
  })
  .listen(PORT, '127.0.0.1')
  .unref();
