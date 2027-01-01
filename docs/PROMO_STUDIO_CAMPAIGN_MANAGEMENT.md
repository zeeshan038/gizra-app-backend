# Promo Studio — Campaign management (implementation report)

**Audience:** Backend, Super Admin web, Restaurant web (not Flutter consumer — see [FLUTTER_PROMO_STUDIO_CAROUSEL.md](./FLUTTER_PROMO_STUDIO_CAROUSEL.md) for customer app carousel only).

**Production:** Not deployed.

---

## Requirement checklist

| # | Requirement | Status | Notes |
|---|-------------|--------|--------|
| **Super Admin UI** |
| 1 | Modern campaign listing (banners, spacing, badges, responsive) | Done | Card grid replaces table — `adminPannel/.../PromoStudioQueuePage.jsx` |
| 2 | Pinned visually distinct + sort first | Done | Golden pin, “Pinned to #1”, amber ring; API `orderBy is_pinned desc` |
| 3 | Full action set + menu | Done | Preview, analytics, approve/reject, pin, end, delete |
| 4 | Summary stats | Done | `summary` on `GET /admin/promo-studio/campaigns` |
| 5 | Search, restaurant, status, pinned-only filters | Done | Query params + UI filters |
| **Restaurant panel** |
| 6 | Status-based card actions | Done | `CampaignsTab.jsx` dropdown |
| 7 | Confirm modals + credit messaging | Done | `CampaignActionConfirmModal.jsx` + EN/HE strings |
| **Backend** |
| 8 | Lifecycle investigation before new endpoints | Done | Built on existing `campaignService` approve/reject/pin/submit |
| 9 | Soft delete fields | Done | Migration `20261220240000_promo_studio_campaign_soft_delete` |
| 10 | Credit rules | Done | See table below |
| 11 | Carousel excludes deleted/ended; clear pin | Done | `deleted_at` filter; end/delete clears `is_pinned` |
| 12 | Vendor ownership + Super Admin auth | Done | `getVendorContext`, `verifySuperAdmin` on routes |
| 13 | Locks + idempotency | Done | Advisory locks; `promo_studio:pending_release:{id}` |
| 14 | Preserve purchases, settlements, analytics | Done | Soft delete only; no hard deletes |

**Design:** Premium SaaS styling, Ant Design icons, skeletons/empty states, no hardcoded campaigns. Restaurant: EN/HE RTL via `promoStudioI18n.js`. Super Admin queue: English UI (global admin shell has En/He toggle; Promo Studio strings not yet localized).

**Swagger:** `swagger.promo-studio.overlay.json` defines request/response schemas (`PromoStudioCampaignDeleteBody`, `PromoStudioCampaignManagementResponse`, admin list `summary` + `pinned_only`). Regenerate: `npm run swagger:gen`.

---

## Backend reference

### Schema

- `deleted_at`, `deleted_by_id`, `deleted_by_actor` (`vendor` | `admin`), `deletion_reason`, `ended_early_at`

### Endpoints

| Actor | Method | Path |
|-------|--------|------|
| Vendor | POST | `/api/vendor/promo-studio/campaigns/:id/withdraw` |
| Vendor | POST | `/api/vendor/promo-studio/campaigns/:id/end` |
| Vendor | DELETE | `/api/vendor/promo-studio/campaigns/:id` |
| Admin | POST | `/api/admin/promo-studio/campaigns/:id/end` |
| Admin | DELETE | `/api/admin/promo-studio/campaigns/:id` |

List: `summary`, filters `status`, `restaurant_id`, `search`, `pinned_only`.

Destructive responses: `data.credit_effect` → `none` | `released_reserved` | `no_refund`.

### Credit rules

| Action | Credits |
|--------|---------|
| Delete draft | No change |
| Delete / withdraw pending | Release reserved once |
| End or delete active | No refund (already consumed on approve) |
| Delete rejected/expired | No extra refund |

### Consumer carousel (Flutter)

No new mobile APIs. Server omits soft-deleted and ended campaigns from `GET /api/consumer/promo-studio/carousel`. Documented in FLUTTER carousel guide under eligibility.

### Code paths

- `src/utils/promoStudio/campaignManagementService.ts`
- `src/utils/promoStudio/campaignService.ts` (list + summary)
- `src/utils/promoStudio/carousel/carouselService.ts`

---

## Tests (dev DB port **5434**)

```bash
export DATABASE_URL='postgresql://postgres:YOUR_LOCAL_DB_PASSWORD@127.0.0.1:5434/gizra_db?schema=public'
npm run test:promo-studio-campaign-management:integration
npm run test:promo-studio-campaigns:integration
```

---

## Frontend builds

```bash
cd adminPannel && npm run build
cd "Restaurant Pannel" && npm run build
```

---

## Screenshots (capture locally)

1. **Super Admin** — Promo Studio queue: stats, pinned card, actions menu  
   → `adminPannel/docs/promo-studio-campaign-queue.png`

2. **Restaurant** — My Campaigns: actions dropdown + delete confirm  
   → `Restaurant Pannel/docs/promo-studio-campaign-actions.png`

Requires API on `localhost:3000` and logged-in Super Admin / vendor sessions.