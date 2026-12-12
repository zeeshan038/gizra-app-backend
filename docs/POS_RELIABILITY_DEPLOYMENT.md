# Gizra POS reliability — deployment and rollout

Phases 2–4 backend only. **Do not enable escalation** until Flutter POS ack + poll recovery are in production.

---

## Migration order

Apply on each environment **before** relying on new APIs:

| Order | Migration folder | Purpose |
|-------|------------------|---------|
| 1 | `20261212210000_pos_acknowledgement_phase2` | Outbox: `pos_delivery_eligible_at`, `pos_acknowledged_at`, indexes |
| 2 | `20261212300000_pos_ack_escalation_phase3` | Table `pos_escalation_deliveries` |
| 3 | `20261212400000_pos_terminals_phase4` | Table `pos_terminals` |
| 4 | `20261212500000_pos_voice_callback_correlation` | Voice callback URL correlation columns |

### Commands

Production/staging (preferred):

```bash
cd gizra-backend
npx prisma migrate deploy
```

If SQL was applied manually earlier, register without re-running:

```bash
npx prisma migrate resolve --applied 20261212210000_pos_acknowledgement_phase2
npx prisma migrate resolve --applied 20261212300000_pos_ack_escalation_phase3
npx prisma migrate resolve --applied 20261212400000_pos_terminals_phase4
npx prisma migrate resolve --applied 20261212500000_pos_voice_callback_correlation
```

Deploy **backend** after migrations. Restart Node processes so workers load new code.

### Verify

```bash
npx prisma migrate status
# All three POS migrations should show applied.

# Optional DB checks:
# - order_fulfillment_outbox.pos_acknowledged_at
# - pos_escalation_deliveries
# - pos_terminals
```

---

## Environment variables

### Phase 2 — acknowledgement (no new required flags)

Uses existing fulfillment outbox / marketplace dispatch.

### Phase 4 — terminal presence

| Variable | Default | Notes |
|----------|---------|--------|
| `POS_TERMINAL_ONLINE_THRESHOLD_SEC` | `30` | Admin online/offline window |

### Phase 3 — escalation (**default OFF**)

| Variable | Default | Notes |
|----------|---------|--------|
| `POS_ESCALATION_ENABLED` | off | Master worker |
| `POS_ESCALATION_VOICE_ENABLED` | off | Outbound voice |
| `POS_ESCALATION_WHATSAPP_ENABLED` | off | Escalation WA legs |
| `WHATSAPP_POS_UNACKED_ESCALATION_ENABLED` | off | Template gate |
| `POS_ESCALATION_THRESHOLD_SEC` | `45` | Unacked before enqueue |
| `POS_ESCALATION_WORKER_MS` | `5000` | Worker tick |
| `POS_ESCALATION_MAX_ATTEMPTS` | `5` | Per delivery row |

Twilio shared:

| Variable | Notes |
|----------|--------|
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` | Existing account |
| `TWILIO_VALIDATE_SIGNATURE` | Keep `1` in prod |
| `TWILIO_VOICE_FROM` | E.164 voice-capable number |
| `TWILIO_VOICE_STATUS_CALLBACK_URL` | `https://<API>/api/webhooks/twilio/voice/status` |
| `TWILIO_VOICE_WEBHOOK_PUBLIC_URL` | Optional signature URL override |
| `TWILIO_WHATSAPP_FROM` | Existing WhatsApp sender |
| `TWILIO_CONTENT_SID_POS_UNACKED_ESCALATION_HE` | Approved template |
| `TWILIO_CONTENT_SID_POS_UNACKED_ESCALATION_EN` | Approved template |
| `GIZRA_RESTAURANT_PANEL_URL` | Optional link for WA template `{{3}}` |

Copy defaults from `.env.example`.

---

## Twilio Voice setup

1. Provision or assign a **Voice**-capable number → `TWILIO_VOICE_FROM`.
2. Point status callback base URL to `POST /api/webhooks/twilio/voice/status` (form-encoded, signed).
3. The backend appends **per-attempt** query params to each outbound call’s `StatusCallback` URL: `delivery_id`, `attempt`, `token` (HMAC from `TWILIO_AUTH_TOKEN`). Twilio must reach the **full URL including query string**; set `TWILIO_VOICE_WEBHOOK_PUBLIC_URL` to the callback **path only** (query is forwarded from the request) or to the full URL pattern your proxy expects.
4. **Ambiguous outcomes** (network timeout, HTTP 502–504, missing Call SID in JSON): delivery → `reconciliation_required` — **no automatic second dial**. SID may still arrive via status callback correlation.
5. **Explicit 4xx/5xx** (non-ambiguous HTTP body): `failed` with backoff; safe worker retry when `next_attempt_at` elapses.
6. Stale `dialing` rows after worker crash → `reconciliation_required` via `releaseStaleVoiceDialingAttempts` (no blind re-dial).
7. No new TwiML app required — inline TwiML (EN: Polly.Joanna, HE: Polly.Hila).
8. Test in staging with mocked providers or test numbers only.

---

## WhatsApp escalation templates

Separate from **immediate** new-order templates:

- Message type: `restaurant_pos_unacked_escalation`
- Variables (typical): `{{1}}` restaurant name, `{{2}}` order id, `{{3}}` panel link or order id
- Approve HE + EN Content SIDs in Twilio; map to env vars above.
- Immediate `restaurant_new_order` / v3 flows unchanged.

---

## Safe rollout sequence

1. **Migrate** DB (all three POS migrations).
2. **Deploy backend** (escalation flags remain OFF).
3. **Ship Flutter POS** with poll recovery + `terminal_id` + pos-ack (see Flutter guide).
4. **Verify** on staging: poll, ack, admin `pos_status`, no escalation traffic.
5. **Ship React Admin** list columns + terminal drawer (read-only).
6. **Production soak** 1–2 weeks with escalation still OFF.
7. **Optional — escalation:** enable in staging first, then prod per restaurant pilot.

---

## Enable escalation (pilot)

```env
POS_ESCALATION_ENABLED=1
POS_ESCALATION_WHATSAPP_ENABLED=1
WHATSAPP_POS_UNACKED_ESCALATION_ENABLED=1
# Voice only after Twilio voice number + callback verified:
# POS_ESCALATION_VOICE_ENABLED=1
```

Restart backend. Monitor `pos_escalation_deliveries` and Twilio logs.

### Disable quickly

```env
POS_ESCALATION_ENABLED=0
```

Restart. Worker stops enqueueing; in-flight rows drain or fail safe. Toggle voice/WhatsApp independently if needed.

---

## Rollback strategy

| Scope | Action |
|-------|--------|
| Escalation mis-fire | Set `POS_ESCALATION_ENABLED=0`, restart. |
| Flutter bug | Disable only client rollout; backend Phases 2–4 are backward compatible. |
| Migration rollback | **Do not drop columns/tables in prod without DBA plan.** Prefer forward-fix. Phase 2 columns are additive; dropping breaks ack. |
| Code rollback | Deploy previous image; leave DB migrated (older code ignores new columns if pre-phase2 — test before reverting code). |

---

## Live acceptance checklist (staging → prod)

### Phase 2

- [ ] Place COD order → appears in poll; `event_id` stable; pos-ack succeeds.
- [ ] Kill FCM → poll recovery still delivers order.
- [ ] Unpaid HYP not in incremental poll; paid HYP recovered when eligible.
- [ ] `latest_id` / `unacked_after_id` pagination under load.

### Phase 4

- [ ] Poll with `terminal_id` → admin `pos_status` online within 30s.
- [ ] Tablet offline &gt; threshold → `offline`.
- [ ] pos-ack updates `pos_last_ack_at`.
- [ ] Multi-terminal counts in admin list.

### Phase 3 (only when enabled)

- [ ] No voice/WhatsApp before 45s if ack early.
- [ ] Escalation fires after 45s without ack on `pos_system` restaurant.
- [ ] Ack during escalation stops further sends (revalidation).
- [ ] Manual dispatch / non–`pos_system` excluded.
- [ ] Twilio voice status webhook updates delivery row.

---

## Automated tests (CI / local dev)

```bash
npm run build
npm run test:pos-ack-poll
npm run test:pos-escalation
npm run test:pos-terminal
TS_NODE_TRANSPILE_ONLY=1 npm run test:pos-ack-poll:integration
TS_NODE_TRANSPILE_ONLY=1 npm run test:pos-escalation:integration
TS_NODE_TRANSPILE_ONLY=1 npm run test:pos-voice-escalation-correlation:integration
TS_NODE_TRANSPILE_ONLY=1 npm run test:pos-terminal:integration
TS_NODE_TRANSPILE_ONLY=1 npm run test:fulfillment-channel-dispatch
TS_NODE_TRANSPILE_ONLY=1 npm run test:marketplace-fulfillment-outbox
```

Requires local Postgres (`DATABASE_URL` localhost). Uses mocked Twilio in escalation tests — no real sends.

---

## Related docs

- `docs/POS_RELIABILITY_FLUTTER_GUIDE.md`
- `docs/POS_RELIABILITY_ADMIN_GUIDE.md`