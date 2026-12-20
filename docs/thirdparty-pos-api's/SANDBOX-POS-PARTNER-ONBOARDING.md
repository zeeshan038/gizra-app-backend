# Sandbox third-party POS partner onboarding

Idempotent onboarding for sandbox POS partners (e.g. HaTaboon) on **development only**, using the same tables and APIs as Super Admin:

- `partner_api_keys` + token vault (`gz_test_…`)
- `partner_webhooks` + signing secret
- No parallel integration layer

**Script:** `scripts/onboardSandboxPosPartner.ts`  
**npm:** `npm run onboard:sandbox-pos-partner -- --dry-run`

---

## HaTaboon (Path A) — reference

| Field | Value |
|--------|--------|
| API base | `https://backend-dev.gizra.app` |
| Restaurant ID | `11` |
| Zone ID | `8` (Hebron) |
| Provider | `generic` |
| External merchant ID | `HATABOON-SBX-11` |
| Webhook | Placeholder URL, **`active: false`** until partner HTTPS endpoint |
| Events | `order.created`, `order.updated`, `order.cancelled` |

---

## Prerequisites

1. **`POS_API_ENV=sandbox`** on the machine running the script **and** on `backend-dev` (never rely on `NODE_ENV` alone).
2. **Development database** — same data as `backend-dev` (tunnel to `gizra-dev-postgres` or run on the dev server).
3. Confirm you are **not** on production:
   ```bash
   export SANDBOX_ONBOARDING_ACK_DEV_DATABASE=1
   ```
4. When targeting `backend-dev.gizra.app`, confirm **server** side-effect flags (not your laptop `.env`):
   ```bash
   export SANDBOX_ONBOARDING_CONFIRM_REMOTE_DEV_SIDE_EFFECTS=1
   ```
   Optional: `SANDBOX_ONBOARDING_AUDIT_LOCAL_ENV=1` to also audit the local process environment.
5. Optional: `SANDBOX_ONBOARDING_DATABASE_URL=postgresql://…/gizra_db` if different from `DATABASE_URL`.
5. `POS_TOKEN_SECRET` or `JWT_SECRET` must match **backend-dev** if you need vault decrypt after reuse.

---

## Procedure

### 1) Dry-run (no writes)

```bash
cd gizra-backend
export POS_API_ENV=sandbox
export SANDBOX_ONBOARDING_ACK_DEV_DATABASE=1
# export SANDBOX_ONBOARDING_DATABASE_URL=postgresql://postgres:PASSWORD@127.0.0.1:5435/gizra_db

npm run onboard:sandbox-pos-partner -- --partner=hataboon --dry-run
```

Dry-run:

- Verifies restaurant on **remote** dev API (`GET /api/consumer/restaurants/{id}`)
- Verifies `id`, `name`, `zone_id` in the **development database**
- Audits side-effect env flags (WhatsApp, voice escalation, Hyp live)
- Prints **planned actions** (create vs reuse credentials)

### 2) Apply (development DB only)

```bash
npm run onboard:sandbox-pos-partner -- --partner=hataboon --apply
```

On success:

- Writes **`credentials/sandbox-pos/hataboon-r11-YYYY-MM-DD.credentials.json`** (`chmod 0600`, gitignored)
- Console shows a **redacted** summary only
- Runs **DB + HTTP** restaurant isolation checks

### 3) Rotate credentials (explicit)

```bash
npm run onboard:sandbox-pos-partner -- --partner=hataboon --apply --rotate-token
npm run onboard:sandbox-pos-partner -- --partner=hataboon --apply --rotate-signing-secret
```

Without these flags, existing sandbox token and signing secret are **not** regenerated.

### 4) Enable webhooks (after Yehuda provides URL)

Super Admin → **3rd Party POS** → edit connection, set HTTPS URL, enable active  
—or— `PATCH /api/admin/pos/connections/:id` with `{ "url": "https://…", "active": true }`.

### 5) Partner handoff

Share the credentials file through a secure channel (1Password, etc.). Include:

- API base, store ID (`restaurant_id`), `external_merchant_id`, Bearer token, signing secret
- `PARTNER-API.md` and `https://backend-dev.gizra.app/swagger/pos`

---

## Verification checklist

- [ ] Dry-run passes remote + DB restaurant checks
- [ ] Side-effect audit has no blocking errors on dev
- [ ] Apply created or reused single `partner_api_keys` row for restaurant 11
- [ ] Webhook inactive, three events subscribed
- [ ] Token prefix `gz_test_`
- [ ] Foreign order returns **404** on `GET /api/v1/pos/orders/{foreignId}`
- [ ] Test orders use COD/wallet or Hyp **TEST** only on dev
- [ ] Webhooks stay off until partner URL is set

---

## Adding another preset

Extend `SANDBOX_POS_PARTNER_PRESETS` in `scripts/lib/sandboxPosOnboarding/presets.ts`, then:

```bash
npm run onboard:sandbox-pos-partner -- --partner=<slug> --dry-run
```

---

## Related docs

- `HOW-TO-TEST.md` — manual POS UAT
- `PARTNER-AND-GO-LIVE.md` — production cutover (separate `gz_live_` tokens)
- `PARTNER-API.md` — partner reference