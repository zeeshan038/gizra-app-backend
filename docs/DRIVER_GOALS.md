# Driver Goals & Rewards

Goals are separate from the weekly target and monthly leaderboard, which are unchanged.
Only **Pay** on an approved cash reward writes to a wallet.

## Rules

| Topic | Rule |
|---|---|
| Feature flag | Business setting `dm_goals_enabled`, off by default. Goals can be set up while off; nothing is counted. |
| Drivers | Approved `zone_wise` drivers, as for the weekly and monthly features. |
| Deliveries | `delivery` orders only (no POS, no take-away). Each order is counted once. |
| Overlapping goals | They stack: one delivery counts toward every matching goal, and each earns its own reward. |
| Cancel or refund | Progress is reversed. A `pending` or `approved` reward is `revoked`; a `paid` or `fulfilled` one is flagged for review. A requested or rejected refund still counts. |
| Zones | The zone of the order (the restaurant's zone if the order has none), not the driver's zone. |
| Periods | Israel calendar week (from Sunday), month, quarter, half-year. Only deliveries between `start_date` and `end_date` (inclusive) count, subject to the activation and disabling rules below. Targets are not pro-rated. |
| Feature activation | Deliveries made before the feature was switched on, or while it was off, are not counted. |
| Backdating | `start_date` cannot be in the past. |
| Activation of a goal | A delivery counts only if completed at or after the goal was first enabled, and on or after `start_date`. This applies whether the goal was created enabled or disabled. Enabled after the start of a period, that period counts from the activation time; the target is not reduced. |
| Disabling | Progress and rewards earned before stay, and cancellations still reverse them. Deliveries completed while disabled never count. |
| Re-enabling | Counting resumes from that moment, in the same period record, so a goal still has at most one reward per driver and period. Applies to any number of disable and re-enable cycles. |
| Ended goals | Once `end_date` has passed it cannot be changed. |
| Editing | Once a driver has progress, period, target, reward, zones and start date are locked. Delete is refused; disable instead. |

## Admin API (super admin)

Base path: `/api/admin/delivery-men/goals`

| Method and path | Purpose |
|---|---|
| `GET /settings` | `{ enabled, activated_at }` |
| `PATCH /settings` | `{ "enabled": true }` |
| `GET /` | List. Query: `page`, `limit`, `period_type`, `is_enabled` |
| `POST /` | Create |
| `GET /:id` | One goal, with `rules_locked` |
| `PATCH /:id` | Update, including `is_enabled` |
| `DELETE /:id` | Delete a goal that has no driver records |
| `GET /progress` | Progress records. Query: `goal_id`, `delivery_man_id`, `page`, `limit` |
| `GET /grants` | Reward grants. Also filters by `status` (`pending`, `revoked`) |

Create body:

```json
{
  "name": "Monthly 100",
  "period_type": "monthly",
  "target_deliveries": 100,
  "reward_type": "cash",
  "reward_amount_nis": 300,
  "all_zones": false,
  "zone_ids": [3, 5],
  "start_date": "2027-02-01",
  "end_date": "2027-12-31",
  "is_enabled": false
}
```

`period_type` is `weekly`, `monthly`, `quarterly` or `half_yearly`. A custom reward uses
`"reward_type": "custom"` with `reward_title` and optional `reward_description`.

## Rewards and payment

```
pending ──approve──▶ approved ──pay──────▶ paid        (cash)
   │                    │      └─fulfill─▶ fulfilled   (custom)
   └──────reject────────┴──▶ rejected (final)
revoked: set automatically when the driver drops below target; returns to pending if re-earned
```

| Topic | Rule |
|---|---|
| Who | Super admin only. |
| When | Approval opens once the period, or the goal's end date if earlier, has passed. |
| Approve, then pay | Two separate actions. Approval moves no money. |
| Fresh check | Approve, pay and fulfil first re-read order statuses and recount. |
| Payment | Adds to the driver's `total_earning`, with a `wallet_transactions` row (`dm_goal_reward`, reference `dm_goal_grant:<id>`) and an `expenses` row. It is then withdrawable through the existing payout flow and offsets cash the driver holds. |
| No double pay | One grant per goal, driver and period; a one-time status change; and a unique index on the wallet reference. |
| Reject | Allowed before payment, reason required, final. |
| After payment | A later reversal sets `needs_review`. The admin records a note. Money is never taken back by this feature. |
| Feature off | No counting, approving, fulfilling or paying. Rejecting and reviewing still work. Reversals are picked up when switched on again. |

Reward endpoints, under the admin base path:

| Method and path | Body |
|---|---|
| `POST /grants/:grantId/approve` | – |
| `POST /grants/:grantId/pay` | – |
| `POST /grants/:grantId/fulfill` | `{ "note": "optional" }` |
| `POST /grants/:grantId/reject` | `{ "reason": "required" }` |
| `POST /grants/:grantId/review` | `{ "note": "required" }` |

`GET /grants` also filters by `needs_review`, and `GET /progress` by `achieved`. `status` is any
value in the diagram above.

## Driver API

Driver bearer token, base path `/api/delivery-man`.

`GET /goals` returns `{ feature_enabled, in_program, timezone, goals: [] }`. Each goal has
`id`, `name`, `description`, `period_type`, `period_key`, `period_starts_at`, `period_ends_at`,
`target_deliveries`, `completed_deliveries`, `remaining_deliveries`, `achieved`, `achieved_at`,
`reward_type`, `reward_amount_nis`, `reward_title` and `reward_description`.

`GET /goals/rewards?page=1&limit=15` returns `{ total_size, page, limit, rewards: [] }`, including
after the feature is switched off. Admin notes, rejection reasons and review flags are not included.
Apps should ignore unknown `status` and `period_type` values.

## Notifications

When a target is first reached, the driver gets an inbox entry and, if their push setting is on, a
device push (`type: driver_goal_achieved`). Sent at most once per goal, driver and period. A failed
send is logged and not retried. Messages are in English only.

## Admin panel

**Delivery Man → Goals & Rewards** (`/delivery/delivery-man/goals`), super admin only.

## How counting works

A worker runs every minute. It adds newly delivered orders to `dm_goal_delivery_credits`, reverses
or restores credits whose order status changed, then recounts `dm_goal_progress` and updates
`dm_goal_reward_grants`. Both are unique per goal, driver and period.

Each time a goal is disabled, a row in `dm_goal_pauses` records the interval; re-enabling closes it.
Every recount leaves out deliveries whose `delivered` time falls inside one (from the disable,
up to but not including the re-enable). A delivery made just before a disable is still counted if
the worker picks it up afterwards.

## Deploying

1. Run `prisma generate` and a type check.
2. Apply `20270101120000_dm_goals_foundation`, `20270101130000_dm_goal_rewards_payout` and
   `20270101140000_dm_goal_pauses`. The second builds a small index on `wallet_transactions`, which briefly blocks writes to it.
3. Deploy the backend, then the admin panel.
4. For a large `orders` table, add this index by hand (`CONCURRENTLY` cannot run in a migration):

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS orders_delivered_index ON orders (delivered);
```

5. Create goals, then switch the feature on.

## Not built yet

Flutter screens, translated notifications, and a notification when a reward is approved or paid.
