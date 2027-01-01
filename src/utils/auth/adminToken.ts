/**
 * Every app signs JWTs with the same secret, and account ids overlap between tables, so a valid
 * signature plus a matching `admins.id` is not proof of an admin.
 *
 * Only admin login issues `role_id` without a `role` claim. Driver, vendor, customer and guest
 * tokens all carry `role` and never `role_id`. Existing admin sessions stay valid.
 */
export function isAdminTokenPayload(decoded: unknown): boolean {
  if (!decoded || typeof decoded !== 'object') return false;
  const { role, role_id } = decoded as { role?: unknown; role_id?: unknown };
  return role == null && role_id != null && String(role_id).trim() !== '';
}
