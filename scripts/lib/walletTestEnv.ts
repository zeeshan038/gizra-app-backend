/** Import first in wallet tests: local throwaway database only, and no other network access. */
import net from 'net';

export const TEST_JWT_SECRET = 'wallet-test-secret';

const dbUrl = new URL(process.env.DATABASE_URL ?? 'postgresql://unset/unset');
if (!['127.0.0.1', 'localhost'].includes(dbUrl.hostname) || !/test/.test(dbUrl.pathname)) {
  console.error('Set DATABASE_URL to a local throwaway database whose name contains "test".');
  process.exit(1);
}
process.env.JWT_SECRET = TEST_JWT_SECRET;

// .env holds real push/WhatsApp credentials, so only the database and local test servers are reachable.
export const allowedPorts = new Set([Number(dbUrl.port || 5432)]);
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (this: net.Socket, ...args: any[]) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = first?.host ?? 'localhost';
  const port = Number(first?.port ?? first);
  if (!['127.0.0.1', 'localhost'].includes(host) || !allowedPorts.has(port)) {
    process.nextTick(() => this.destroy(new Error(`Blocked by test: ${host}:${port}`)));
    return this;
  }
  return (realConnect as any).apply(this, args);
} as any;
