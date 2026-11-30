-- Repair Supabase privileges for Telegram bot service role
-- Run in Supabase SQL Editor as project owner.
grant usage on schema public to service_role;
grant select, insert, update, delete on table public.members to service_role;
grant all privileges on table
  public.members,
  public.links,
  public.dashboard_pins,
  public.bot_settings,
  public.broadcast_chats,
  public.broadcast_logs,
  public.scheduled_message_deletions,
  public.activity_logs,
  public.vip_packages,
  public.vip_products,
  public.payments,
  public.vip_subscriptions,
  public.donations,
  public.spam_reports,
  public.admin_audit_logs
to service_role;
grant usage, select on all sequences in schema public to service_role;
grant execute on function public.settle_cashi_payment(text,bigint,jsonb) to service_role;
