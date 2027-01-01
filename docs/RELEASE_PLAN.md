# Release plan: wallet notifications, driver goals, cart reminders

Covers the backend and the React Admin panel. Prepared 2027-01-01. Nothing in it has been run.

## What ships

| Area | State after release |
|---|---|
| Customer wallet credit notifications | On |
| Driver payout safety and login hardening | On |
| Driver Goals & Rewards | Off (`dm_goals_enabled` setting) |
| Abandoned cart detection | On, as before |
| Abandoned cart WhatsApp reminders | **Off** until `ABANDONED_CART_REMINDERS_ENABLED=1` |
| Campaign discounts, phone verification, WhatsApp consent (commit `e0221fc`) | Included because it is on `zeeshan-dev` but not on `main` |

If production sends cart reminders today, this release stops them until the switch is set.

## 1. Security (do first, independent of the release)

- [ ] Change the production database password. It was committed in `test_db.js` and reused in local files. Update `DATABASE_URL` in the server `.env`, then run `npm run deploy:server`, which applies the password to Postgres.
- [ ] Check who can, or could, read the GitHub repository.
- [ ] Stop tracking the backup and personal files (local copies are kept; a `git pull` removes them from server checkouts):

      git rm --cached gizra_pg_backup_before_migrate_2026-10-24_2319.dump tmp/zones_only.sql .claude/settings.local.json

- [ ] Decide whether to rewrite Git history to purge the backup and the password. This needs a force push and every clone and worktree re-synced.
- [ ] Treat the customer data in the backup as exposed and decide whether anyone must be told.

## 2. Branches

Backend `zeeshan-dev` is missing the delivery hotfix that is on `main`. The seven uncommitted delivery files are identical to it, so committing them and then merging `main` resolves without conflicts.

- [ ] Commit the security changes on their own.
- [ ] Commit the rest (payout safety, driver goals, wallet notifications, cart reminder fixes).
- [ ] `git fetch`, then `git merge origin/main` into `zeeshan-dev`, then open a pull request to `main`.

Admin panel (`dev`):

- [ ] Commit the Funnel Analytics and Promo Studio changes separately. They need the backend from `e0221fc`: deploy them after it.
- [ ] Commit the goals, wallet and API address changes.

The Restaurant Panel has uncommitted campaign discount work. It is not part of this release unless you want campaign discounts usable by restaurants.

## 3. Verify before merging

- [ ] Backend: `npx prisma generate`, then `npm run build`.
- [ ] Wallet tests: `scripts/test-customer-wallet-*.ts`, on a throwaway database.
- [ ] Cart tests: `WHATSAPP_RECOVERY_TEST_DB=1 npm run test:whatsapp-cart-recovery` (throwaway database) and `npm run test:whatsapp-abandoned-cart-app-review`.
- [ ] Admin panel: `npm run build`.
- [ ] Review the checkout pricing changes in `e0221fc`. The release audit did not cover them.
- [ ] Deploy to the dev server (`npm run deploy:dev`, which applies migrations) and place a cash, card and native wallet order. Log in with the current mobile apps.

## 4. Migrations

All add tables, columns or indexes, so the old backend keeps working after they are applied.

1. `20261227120000_promo_studio_campaign_discounts`
2. `20261227130000_phone_otp_verification`
3. `20270101120000_dm_goals_foundation`
4. `20270101130000_dm_goal_rewards_payout` (briefly blocks wallet writes)
5. `20270101140000_dm_goal_pauses`

## 5. Production deploy

`npm run deploy:server` does **not** apply migrations. Apply them first, while the old backend is still running. Pick a quiet hour.

    git pull

    # Backup, stored outside the repository
    mkdir -p ~/backups
    docker exec gizra-postgres pg_dump -U postgres -Fc gizra_db > ~/backups/gizra_$(date +%F_%H%M).dump

    ./scripts/docker-compose.sh build backend
    ./scripts/docker-compose.sh run --rm --no-deps -T backend npx --no-install prisma migrate status

Stop here if `status` lists anything other than the five migrations above, or reports a failure. Otherwise:

    ./scripts/docker-compose.sh run --rm --no-deps -T backend npx --no-install prisma migrate deploy
    npm run deploy:server

Then the admin panel:

- [ ] Set `VITE_API_BASE_URL=https://backend-prod.gizra.app/api` in the production build environment **before** building. Without it the panel calls the dev server.
- [ ] Build and deploy.

## 6. After deploy

- [ ] `https://backend-prod.gizra.app/api/health/db` responds.
- [ ] Admin, restaurant, driver and customer logins work.
- [ ] Orders can be placed and marked delivered.
- [ ] One small wallet credit to a test customer arrives once, with a push and an inbox entry.
- [ ] Logs show no database column errors.

## 7. Rollback

Redeploy the previous commit. Leave the migrations in place: older code ignores the new tables and columns. Restore the backup only if data is damaged, because it discards orders placed since.

## 8. Turning cart reminders on, later

- [ ] The customer app ships the opt-in checkbox and phone verification ([FLUTTER-WHATSAPP-OPT-IN.md](FLUTTER-WHATSAPP-OPT-IN.md)).
- [ ] Twilio templates are approved; `TWILIO_CONTENT_SID_ABANDONED_CART_HE` and `_EN` and the credentials are set.
- [ ] Verification codes can be delivered (WhatsApp OTP or SMS).
- [ ] On dev, with your own phone: one reminder arrives; none after paying by each method; none for a second cart the same day; `STOP` works.
- [ ] Set `WHATSAPP_ENABLED=1`, `WHATSAPP_CART_TWILIO_ENABLED=1` and `ABANDONED_CART_REMINDERS_ENABLED=1`.

Carts skipped while reminders were off are not sent afterwards. `ABANDONED_CART_DAILY_LIMIT` defaults to 1 per customer per 24 hours and assumes a single backend instance.
