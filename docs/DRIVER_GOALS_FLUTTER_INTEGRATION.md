# Driver Goals & Rewards: Flutter integration

For the driver app. Server rules are in [DRIVER_GOALS.md](DRIVER_GOALS.md).

The feature is **off by default**. Ship the app so that it hides the feature until the server says
it is on. All endpoints are read-only: the app never claims, approves or redeems a reward.

## Basics

| Item | Value |
|---|---|
| Base path | `/api/delivery-man` |
| Auth | `Authorization: Bearer <driver token>`, the same token as other driver APIs |
| Envelope | `{ "status": bool, "msg": string, "data": ... }` |
| Timestamps | ISO 8601 in UTC. Show them in `Asia/Jerusalem`. |
| Money | `reward_amount_nis` is a **string** with two decimals (`"300.00"`), or `null` |

## `GET /goals`

The driver's current goals. No parameters, no paging.

```json
{
  "status": true,
  "msg": "Success",
  "data": {
    "feature_enabled": true,
    "in_program": true,
    "timezone": "Asia/Jerusalem",
    "goals": [
      {
        "id": 4,
        "name": "Weekly 40",
        "description": "Complete 40 deliveries this week",
        "period_type": "weekly",
        "period_key": "W2026-12-27",
        "period_starts_at": "2026-12-31T22:00:00.000Z",
        "period_ends_at": "2027-01-02T22:00:00.000Z",
        "target_deliveries": 40,
        "completed_deliveries": 12,
        "remaining_deliveries": 28,
        "achieved": false,
        "achieved_at": null,
        "reward_type": "cash",
        "reward_amount_nis": "150.00",
        "reward_title": null,
        "reward_description": null
      },
      {
        "id": 7,
        "name": "Quarter champion",
        "description": null,
        "period_type": "quarterly",
        "period_key": "Q2027-1",
        "period_starts_at": "2026-12-31T22:00:00.000Z",
        "period_ends_at": "2027-03-31T21:00:00.000Z",
        "target_deliveries": 500,
        "completed_deliveries": 500,
        "remaining_deliveries": 0,
        "achieved": true,
        "achieved_at": "2027-03-20T14:05:11.000Z",
        "reward_type": "custom",
        "reward_amount_nis": null,
        "reward_title": "Thermal delivery bag",
        "reward_description": "Collect from the office"
      }
    ]
  }
}
```

The two entries are independent illustrations, not one moment in time.

Feature off, or the driver is not in the program:

```json
{
  "status": true,
  "msg": "Success",
  "data": { "feature_enabled": false, "in_program": false, "timezone": "Asia/Jerusalem", "goals": [] }
}
```

| Field | Notes |
|---|---|
| `feature_enabled` | `false` means hide the goals entry point. `in_program` is then always `false`. |
| `in_program` | `false` for drivers who are not approved zone-wise drivers. |
| `id` | The **goal** id (not a reward id). |
| `period_type` | `weekly`, `monthly`, `quarterly`, `half_yearly` |
| `period_key` | Opaque. Use it only to match a reward. Formats today: `W2026-12-27`, `M2027-01`, `Q2027-1`, `H2027-1`. |
| `period_starts_at`, `period_ends_at` | The start is the latest of the calendar period start, the goal's start date and the time the goal was first enabled, so it may not be midnight. The end is trimmed to the goal's end date. The end is **exclusive**: an end of Sunday 00:00 means "until Saturday night". |
| `completed_deliveries` | Can be higher than the target. It can also go **down** after a cancel or refund. |
| `achieved` | Target currently met. It is not a promise of payment: check the reward status. |
| `reward_type` | `cash` or `custom` |

An admin can switch a single goal off. It then leaves this list. If switched on again it returns
with the earlier progress; deliveries made in between do not count.

The list is sorted by goal end date, soonest first. Goals can overlap, and one delivery counts for
each of them. Deliveries count by the **order's** zone, so a goal can appear because the driver
delivered in its zone, even if it is not their home zone.

## `GET /goals/rewards`

The driver's reward history, newest first.

| Query | Default | Range |
|---|---|---|
| `page` | 1 | 1 and up |
| `limit` | 15 | 1 to 50 |

```json
{
  "status": true,
  "msg": "Success",
  "data": {
    "total_size": 2,
    "page": 1,
    "limit": 15,
    "rewards": [
      {
        "id": 31,
        "goal_id": 4,
        "goal_name": "Weekly 40",
        "period_type": "weekly",
        "period_key": "W2027-01-03",
        "reward_type": "cash",
        "reward_amount_nis": "150.00",
        "reward_title": null,
        "status": "paid",
        "achieved_at": "2027-01-07T17:41:02.000Z",
        "approved_at": "2027-01-10T08:00:00.000Z",
        "paid_at": "2027-01-10T08:02:00.000Z",
        "fulfilled_at": null,
        "rejected_at": null,
        "revoked_at": null
      }
    ]
  }
}
```

(One of the two rewards is shown.) History is returned even after the feature is switched off.

## Reward statuses

| `status` | Meaning | Suggested label | Applies to |
|---|---|---|---|
| `pending` | Earned, waiting for approval after the period ends | Awaiting approval | cash, custom |
| `approved` | Approved, not yet paid or handed over | Approved | cash, custom |
| `paid` | Added to the driver wallet | Paid to wallet | cash |
| `fulfilled` | Reward handed over | Received | custom |
| `rejected` | Refused by an admin. Final. | Not approved | cash, custom |
| `revoked` | Cancellations or refunds dropped the driver below target | Withdrawn: target no longer met | cash, custom |

```
pending → approved → paid | fulfilled
pending | approved → rejected
pending | approved → revoked → pending (if the target is reached again)
```

Treat any unknown value as a neutral "In review" state. Rejection reasons and admin notes are not
sent to the app.

## Errors

| HTTP | `msg` | App action |
|---|---|---|
| 401 | `Session expired. Logged in from another device.` or another "Not authorized" message | Use the existing logout flow |
| 500 | `Failed to load goals` | Show retry; keep the last data on screen |

## Push and inbox

Sent once when a target is first reached, if the driver's push setting is on.

- FCM `notification`: title `Goal achieved`, body such as
  `You reached "Weekly 40". Your reward (₪150.00) will be reviewed after the period ends.`
- FCM `data`: `type = driver_goal_achieved`, plus `title`, `description`, `body`, `body_loc_key`
  (same as `type`) and `sound`. There is **no goal or reward id**.
- Android channel `stackfood`, sound `notification.wav`.
- Inbox (`GET /notifications`): an item with `source: "user_notification"` whose `data` is a
  **JSON string** containing `title`, `description` and `type`.

On tap (push or inbox), open the goals screen and reload. No notification is sent for approval,
payment, rejection or revocation. Text is English only.

## UI requirements

**Entry point**
- Show it when `feature_enabled && in_program`.
- If not, but `GET /goals/rewards` returns `total_size > 0`, keep a way to reach the history.

**Goals screen**
- One card per goal: name, period label, date range, progress bar, `completed / target`,
  deliveries remaining, reward, and time left.
- Cap the bar at 100%.
- Reward text: `₪{reward_amount_nis}` for cash, `reward_title` (plus description) for custom.
- To label an achieved card, find the reward with the same `goal_id` and `period_key` and show its
  status. Without a match, show "Target reached".
- Say that rewards need approval after the period ends.
- Empty state: "No active goals right now".

**History screen**
- Rows: goal name, period, reward, status chip, and the date for that status (`paid_at`,
  `fulfilled_at`, `rejected_at`, `revoked_at`, `approved_at`, otherwise `achieved_at`).
- Load more with `page` until the number loaded reaches `total_size`.

**Behaviour**
- Refresh on open, on pull-to-refresh and after a goal notification. Counting can lag a delivery
  by about a minute, so do not increment the count locally.
- A paid cash reward is part of the normal wallet balance. Do not add it a second time, and refresh
  the wallet screen when showing it.
- Goals are separate from the weekly target and monthly leaderboard screens. Do not merge counts.
- Support Hebrew and RTL layout for app strings. `name`, `description` and `reward_title` are shown
  as the admin typed them.
- Ignore unknown fields and unknown `period_type` values (show the goal without a period label).
