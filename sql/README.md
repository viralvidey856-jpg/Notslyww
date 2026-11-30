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
2. Create a Supabase project and run `sql/schema.sql` in Supabase SQL Editor.
3. Copy `.env.example` to `.env`; fill Telegram, Supabase service-role key, Cashi API key and Cashi webhook secret. Never expose service-role or payment secrets in a client app or public repository.
4. Add the bot to required groups/channels and promote it to admin. Set `REQUIRED_CHAT_IDS` to IDs/usernames separated by commas.
5. Install and check: `npm install`, `npm run check`, `npm start`.
6. Deploy the repository to Railway. Set Variables from `.env.example`; Railway provides `PORT`.
7. Configure Cashi webhook URL to `https://YOUR-RAILWAY-DOMAIN/webhook/cashi`. The signature secret must match the Cashi dashboard secret. Health endpoint: `/health`.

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
