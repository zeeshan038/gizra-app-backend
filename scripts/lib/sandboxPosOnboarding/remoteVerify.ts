export type RemoteRestaurantSnapshot = {
  id: number;
  name: string;
  latitude: string;
  longitude: string;
  source: 'consumer_api';
};

/**
 * Verify restaurant exists on the live dev API (backend-dev), independent of local DB clones.
 */
export async function fetchRemoteRestaurant(
  apiBase: string,
  restaurantId: number
): Promise<RemoteRestaurantSnapshot> {
  const url = `${apiBase.replace(/\/$/, '')}/api/consumer/restaurants/${restaurantId}`;
  const res = await fetch(url, { method: 'GET', headers: { Accept: 'application/json' } });
  if (!res.ok) {
    throw new Error(`Remote restaurant check failed: HTTP ${res.status} from ${url}`);
  }
  const body = (await res.json()) as {
    status?: boolean;
    data?: { id?: string | number; name?: string; latitude?: string | number; longitude?: string | number };
    msg?: string;
  };
  if (!body.status || !body.data?.name) {
    throw new Error(
      `Remote restaurant check failed: ${body.msg ?? 'missing data'} (${url})`
    );
  }
  const id = Number(body.data.id);
  if (!Number.isFinite(id) || id !== restaurantId) {
    throw new Error(
      `Remote restaurant id mismatch: expected ${restaurantId}, got ${body.data.id}`
    );
  }
  const latitude = body.data.latitude != null ? String(body.data.latitude) : '';
  const longitude = body.data.longitude != null ? String(body.data.longitude) : '';
  if (!latitude || !longitude) {
    throw new Error(`Remote restaurant check failed: missing coordinates (${url})`);
  }
  return { id, name: String(body.data.name), latitude, longitude, source: 'consumer_api' };
}

export function assertRemoteRestaurantMatches(
  remote: RemoteRestaurantSnapshot,
  expectedName: string
): void {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  if (norm(remote.name) !== norm(expectedName)) {
    throw new Error(
      `Remote restaurant name mismatch on dev API: expected "${expectedName}", got "${remote.name}"`
    );
  }
}