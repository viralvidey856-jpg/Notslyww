# Telegram Sub Unlock + VIP Bot

Node.js 20+, Telegraf, Supabase PostgreSQL, Cashi QRIS API. This repository is a backend Telegram bot; it does not include a separate web dashboard.

## Included in this source
- Telegram `/start` member upsert and required group/channel check.
- Dashboard menu, member profile, Sub Unlock content intake (text/photo/video/document), title, join requirements, password hash, expiry and auto-delete setting.
- Owner link listing with 15-item pagination, deep-link sharing, delivery, password prompt, per-link group/channel membership checks, and Top-10 view ranking.
- Admin allowlist, member search/status/ban actions, stats, latest links, spam activity and broadcast with preview/confirmation, user/group targets and 5-second pacing with Telegram `retry_after` handling.
- Telegram Stars donation invoices (25/50/75/100/200 Stars) with pre-checkout and successful-payment recording.
- Cashi create-order integration, QR response display, manual status check, signed webhook handler (`X-Gateway-Signature`, HMAC-SHA256), idempotent pending-to-paid update, and VIP duration activation.
- SQL schema, sample VIP packages, RLS enabled, Railway environment template and health endpoint.
- Bot automatically registers a group/channel as a broadcast destination when Telegram reports the bot was promoted to admin; removal disables it.

## Setup
1. Create a bot using Telegram BotFather and set `BOT_TOKEN`.
2. Create a Supabase project and open **Supabase Dashboard → SQL Editor → New query**. Copy the entire contents of `supabase/schema.sql` (or the compatibility copy `sql/schema.sql`) into the editor and click **Run**. Do not run it in Railway's terminal.
3. Confirm the table exists by running:
   ```sql
   select to_regclass('public.members') as members_table;
   ```
   It must return `public.members`, not `NULL`.
4. In Railway Variables, confirm `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` belong to this exact Supabase project. Use the service-role/secret key, not the anon/public key.
5. Copy `.env.example` to `.env`; fill Telegram, Supabase service-role key, Cashi API key and Cashi webhook secret. Never expose service-role or payment secrets in a client app or public repository.
6. Add the bot to required groups/channels and promote it to admin. Set `REQUIRED_CHAT_IDS` to IDs/usernames separated by commas.
7. Install and check: `npm install`, `npm run check`, `npm start`.
8. Deploy the repository to Railway. Set Variables from `.env.example`; Railway provides `PORT`.
9. Configure Cashi webhook URL to `https://YOUR-RAILWAY-DOMAIN/webhook/cashi`. The signature secret must match the Cashi dashboard secret. Health endpoint: `/health`.

## Cashi notes
- `POST https://cashi.id/api/create-order` sends `amount`, unique `order_id`, and optional `kode_channel`.
- `GET https://cashi.id/api/check-status/:orderId` checks status.
- Webhook signature is validated against the exact raw request body using HMAC-SHA256 and `X-Gateway-Signature` before processing.
- A settled payment is only activated for an existing pending VIP-package order. Duplicate webhook events cannot activate the same order twice.
- The docs supplied show differing `amount` values in create-order and check-status examples. The bot records the gateway response and checks settled amount within a small tolerance above the package amount; test a real merchant test order and confirm Cashi's fee/amount semantics before enabling live sales.

## Important limitations / deployment checks
This is a backend starter and needs a live deployment smoke test with your Telegram bot, Supabase project and Cashi merchant account. Do not assume a payment has been tested against your merchant account just because code syntax passes.
- The project still needs production end-to-end testing. Multi-step admin/member sessions are currently in memory and are lost on Railway restart. Admin can inspect/delete links and edit link titles; owners can edit their link settings, but full admin editing of every link field/content is not yet provided. Admin can add/edit/deactivate VIP group products. The join settings are editable in the admin panel.
- Broadcast uses a sequential 5-second delay and obeys Telegram `retry_after`, but Telegram can still impose limits. Use responsibly and test with a small audience.
- Expired link rows are cleaned periodically (every 5 minutes) after the bot starts. Cleanup deletes the link and its stored Telegram `file_id` references; it cannot erase Telegram's hosted media. When owner enables auto-delete media, bot-sent photo/video/document messages are scheduled for deletion after 60 seconds; pending deletions are stored in Supabase and retried by the cleanup worker.
- `file_id` media is associated with this bot. Keep backups and re-upload media if migrating to another bot.
- Cashi webhook is automatic when configured; the user-facing check button also calls Cashi's status endpoint. A successful webhook requires the public Railway URL and correct secret.

## Security
- Keep `SUPABASE_SERVICE_ROLE_KEY`, `BOT_TOKEN`, `CASHI_API_KEY`, and `CASHI_SECRET_KEY` only in Railway Variables or a local ignored `.env`.
- `ADMIN_IDS` is a comma-separated numeric Telegram ID allowlist.
- Supabase RLS is enabled and no public policies are created. The backend service-role key bypasses RLS; never place it in frontend code.
- SQL contains tables for members, links, payments, VIP packages/products, subscriptions, donations, broadcast logs/destinations, activity logs, spam reports and admin audit logs.

## Existing broadcast group/channel
If the bot was already admin before this version and Telegram does not emit a new `my_chat_member` update, register the destination once in Supabase SQL Editor:
```sql
insert into public.broadcast_chats(chat_id,chat_type,title,username,added_by)
values (-1001234567890,'supergroup','Nama Grup','usernamegrup',123456789)
on conflict (chat_id) do update set is_enabled=true;
```
Use the real chat ID, chat type, title, and your admin Telegram ID. The bot must have permission to post.


## If Railway says `Could not find the table 'public.members' in the schema cache`
This is a missing table/schema or wrong Supabase project URL, not a Telegram bot code error.
- Run `supabase/schema.sql` in the Supabase SQL Editor for the project referenced by Railway's `SUPABASE_URL`.
- Check `select to_regclass('public.members');` returns `public.members`.
- In Supabase → Settings → API, copy that project's URL and server-side service-role/secret key into Railway Variables. Do not use the anon/public key.
- After saving Railway Variables, redeploy/restart the service. Supabase schema cache may take a short time to refresh; if the table exists and the error persists, run `NOTIFY pgrst, 'reload schema';` in SQL Editor, then restart Railway.


## New dashboard, watermark, and social unlock settings (November 2026)

For an existing Supabase database, run `supabase/migration_2026_11_bot_features.sql` once in Supabase SQL Editor before deploying the updated bot. This adds:
- `links.required_socials` for 2–5 external social-media destinations.
- `dashboard_pins` so each private chat reuses/updates one pinned announcement instead of creating duplicates.
- `bot_settings` keys for pin text, Telegram URL, website URL, watermark text, and watermark URL.

For a fresh database, use the updated `supabase/schema.sql` (or `sql/schema.sql`) instead of the migration.

### Admin panel guide
1. Send `/admin` to the bot.
2. Open **Pin & Watermark**.
3. Set **Edit teks pin**, **Link Telegram pin**, and **Link Website pin**. The pin text defaults to `📣 Join saluran resmi bot`.
4. Set **Teks watermark** and optionally **Link watermark**. The watermark is appended to every text/media caption delivered through a user's published link.
5. Use `-` to clear an optional URL or disable the watermark text.

### Social-media Sub Unlock
Open **My Link → choose a link → Sosial Media**. Send 2–5 lines, one per line, in this format:
`YouTube | https://youtube.com/@channel`
`Facebook | https://facebook.com/page`
`WhatsApp | https://wa.me/628123456789`
The visitor opens a social-media URL, returns to Telegram, presses **Saya sudah kembali**, and sees a three-second progress sequence before the content is sent.

**Platform limitation:** Telegram bots cannot reliably detect whether a visitor actually followed/subscribed on YouTube, Facebook, or WhatsApp, nor detect the app-switch/return event. The three-second step is a user-confirmed return flow only; it does not verify a follow/subscribe action. Do not advertise it as proof of subscription.

### Automatic cleanup
Expired link records are removed by the existing cleanup worker. If a link owner enables **Auto hapus media**, bot-sent photo/video/document messages are scheduled for deletion after 60 seconds. Telegram-hosted original media is not erased by deleting a message. Other dashboard and conversation messages are not automatically deleted.
