-- Telegram Sub Unlock + VIP bot schema for Supabase PostgreSQL
-- Run in Supabase SQL Editor using a project owner account.
create extension if not exists pgcrypto;

create table if not exists public.members (
  telegram_id bigint primary key,
  username text,
  first_name text not null default '',
  last_name text,
  language_code text,
  status text not null default 'regular' check (status in ('regular','vip','banned')),
  is_banned boolean not null default false,
  banned_at timestamptz,
  vip_until timestamptz,
  vip_source text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create index if not exists members_username_idx on public.members (lower(username));
create index if not exists members_vip_until_idx on public.members (vip_until) where vip_until is not null;

create table if not exists public.links (
  id uuid primary key default gen_random_uuid(),
  owner_id bigint not null references public.members(telegram_id) on delete cascade,
  title text not null default 'Link baru',
  content jsonb not null default '[]'::jsonb,
  content_type text not null default 'text' check (content_type in ('text','media','media_text','link')),
  required_groups text[] not null default '{}',
  required_channels text[] not null default '{}',
  required_socials jsonb not null default '[]'::jsonb,
  password_hash text,
  auto_delete_media boolean not null default false,
  expires_at timestamptz,
  is_active boolean not null default true,
  view_count bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint max_two_join_requirements check (cardinality(required_groups)+cardinality(required_channels)<=2),
  constraint max_one_group_and_channel check (cardinality(required_groups)<=2 and cardinality(required_channels)<=2)
);
create index if not exists links_owner_created_idx on public.links(owner_id,created_at desc);
create index if not exists links_expiry_idx on public.links(expires_at) where expires_at is not null;

create table if not exists public.bot_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
insert into public.bot_settings(key,value) values
 ('welcome_text',to_jsonb('Hi friend! Halo, welcome to bot.'::text)),
 ('join_required_text',to_jsonb('Silakan join channel atau grup terlebih dahulu, lalu tekan Cek Join.'::text)),
 ('join_buttons','[]'::jsonb),
 ('admin_contact',to_jsonb(''::text)),
 ('pin_text',to_jsonb('📣 Join saluran resmi bot'::text)),
 ('pin_telegram_url',to_jsonb(''::text)),
 ('pin_website_url',to_jsonb(''::text)),
 ('watermark_text',to_jsonb(''::text)),
 ('watermark_url',to_jsonb(''::text))
on conflict(key) do nothing;

create table if not exists public.dashboard_pins (
  chat_id bigint primary key,
  message_id bigint not null,
  updated_at timestamptz not null default now()
);
create table if not exists public.broadcast_chats (
  chat_id bigint primary key,
  chat_type text not null check (chat_type in ('group','supergroup','channel')),
  title text not null,
  username text,
  added_by bigint,
  is_enabled boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.broadcast_logs (
  id uuid primary key default gen_random_uuid(),
  admin_id bigint not null,
  target text not null,
  total integer not null default 0,
  sent integer not null default 0,
  failed integer not null default 0,
  message_text text,
  created_at timestamptz not null default now()
);

create table if not exists public.scheduled_message_deletions (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null,
  message_id bigint not null,
  delete_at timestamptz not null,
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists scheduled_deletions_due_idx on public.scheduled_message_deletions(delete_at) where deleted_at is null;

create table if not exists public.activity_logs (
  id bigint generated always as identity primary key,
  telegram_id bigint,
  event_type text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists activity_logs_event_time_idx on public.activity_logs(event_type,created_at desc);
create index if not exists activity_logs_user_time_idx on public.activity_logs(telegram_id,created_at desc);

create table if not exists public.vip_packages (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  duration_days integer not null check(duration_days>0),
  price_amount bigint not null check(price_amount>=0),
  currency text not null default 'IDR',
  description text,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  constraint vip_packages_title_unique unique(title)
);
insert into public.vip_packages(title,duration_days,price_amount,description,sort_order) values
 ('VIP 1 Hari',1,10000,'Akses VIP selama 1 hari',1),
 ('VIP 2 Hari',2,15000,'Akses VIP selama 2 hari',2),
 ('VIP 5 Hari',5,20000,'Akses VIP selama 5 hari',3),
 ('VIP 10 Hari',10,30000,'Akses VIP selama 10 hari',4)
on conflict(title) do nothing;

create table if not exists public.vip_products (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text not null default '',
  destination_url text not null,
  price_amount bigint not null check(price_amount>=0),
  currency text not null default 'IDR',
  member_count bigint not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null references public.members(telegram_id) on delete cascade,
  product_type text not null check(product_type in ('vip_package','vip_product','donation')),
  product_id uuid,
  provider text not null default 'cashi',
  order_id text unique not null,
  base_amount bigint not null check(base_amount>=0),
  fee_amount bigint not null default 0 check(fee_amount>=0),
  total_amount bigint not null check(total_amount>=0),
  currency text not null default 'IDR',
  status text not null default 'pending' check(status in ('pending','paid','failed','expired','cancelled')),
  provider_reference text,
  provider_payload jsonb not null default '{}'::jsonb,
  paid_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists payments_user_created_idx on public.payments(telegram_id,created_at desc);
create index if not exists payments_status_idx on public.payments(status,created_at desc);
create table if not exists public.vip_subscriptions (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null references public.members(telegram_id) on delete cascade,
  package_id uuid references public.vip_packages(id) on delete set null,
  payment_id uuid references public.payments(id) on delete set null,
  starts_at timestamptz not null default now(),
  ends_at timestamptz not null,
  status text not null default 'active' check(status in ('active','expired','revoked')),
  created_at timestamptz not null default now()
);
create index if not exists vip_subscriptions_user_end_idx on public.vip_subscriptions(telegram_id,ends_at desc);

create table if not exists public.donations (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null references public.members(telegram_id) on delete cascade,
  stars integer not null check(stars in (25,50,75,100,200)),
  telegram_payment_charge_id text unique,
  provider_payment_charge_id text,
  status text not null default 'pending' check(status in ('pending','paid','failed')),
  created_at timestamptz not null default now(),
  paid_at timestamptz
);

create table if not exists public.spam_reports (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null references public.members(telegram_id) on delete cascade,
  reason text not null,
  sample text,
  severity integer not null default 1 check(severity between 1 and 5),
  created_at timestamptz not null default now()
);
create index if not exists spam_reports_user_time_idx on public.spam_reports(telegram_id,created_at desc);

-- Admin diagnostics: persistent runtime error log
create table if not exists public.bot_error_logs (
  id bigint generated always as identity primary key,
  source text not null,
  message text not null,
  context jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists bot_error_logs_created_idx on public.bot_error_logs(created_at desc);
alter table public.bot_error_logs enable row level security;
grant all privileges on public.bot_error_logs to service_role;
grant usage, select on sequence public.bot_error_logs_id_seq to service_role;

create table if not exists public.admin_audit_logs (
  id bigint generated always as identity primary key,
  admin_id bigint not null,
  action text not null,
  target_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- updated_at trigger
create or replace function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at=now(); return new; end; $$;
drop trigger if exists links_set_updated_at on public.links;
create trigger links_set_updated_at before update on public.links for each row execute function public.set_updated_at();
drop trigger if exists vip_products_set_updated_at on public.vip_products;
create trigger vip_products_set_updated_at before update on public.vip_products for each row execute function public.set_updated_at();
drop trigger if exists payments_set_updated_at on public.payments;
create trigger payments_set_updated_at before update on public.payments for each row execute function public.set_updated_at();

-- RLS: bot uses service-role key only on trusted Railway backend. Never expose this key in client code.
alter table public.members enable row level security;
alter table public.links enable row level security;
alter table public.dashboard_pins enable row level security;
alter table public.bot_settings enable row level security;
alter table public.broadcast_chats enable row level security;
alter table public.broadcast_logs enable row level security;
alter table public.activity_logs enable row level security;
alter table public.scheduled_message_deletions enable row level security;
alter table public.vip_packages enable row level security;
alter table public.vip_products enable row level security;
alter table public.payments enable row level security;
alter table public.vip_subscriptions enable row level security;
alter table public.donations enable row level security;
alter table public.spam_reports enable row level security;
alter table public.admin_audit_logs enable row level security;
-- No anon/authenticated policies are created intentionally. Backend service-role access bypasses RLS.

-- Atomic, idempotent settlement: payment + VIP extension/product member count are one transaction.
create or replace function public.settle_cashi_payment(
  p_order_id text,
  p_amount bigint,
  p_provider_payload jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  p public.payments%rowtype;
  pkg public.vip_packages%rowtype;
  product public.vip_products%rowtype;
  v_start timestamptz;
  v_end timestamptz;
begin
  select * into p from public.payments where order_id = p_order_id for update;
  if not found then return jsonb_build_object('ok',false,'not_found',true); end if;
  if p.status = 'paid' then return jsonb_build_object('ok',true,'already',true,'product_type',p.product_type); end if;
  if p.status <> 'pending' then return jsonb_build_object('ok',false,'status',p.status); end if;

  update public.payments
    set status='paid', paid_at=now(), total_amount=p_amount,
        fee_amount=greatest(0,p_amount-base_amount),
        provider_payload=coalesce(provider_payload,'{}'::jsonb) || jsonb_build_object('settlement',coalesce(p_provider_payload,'{}'::jsonb))
    where id=p.id;

  if p.product_type='vip_package' then
    select * into pkg from public.vip_packages where id=p.product_id and is_active=true;
    if not found then raise exception 'VIP package missing or inactive'; end if;
    select vip_until into v_start from public.members where telegram_id=p.telegram_id for update;
    if v_start is null or v_start < now() then v_start=now(); end if;
    v_end=v_start + make_interval(days => pkg.duration_days);
    update public.members set vip_until=v_end, vip_source='cashi' where telegram_id=p.telegram_id;
    insert into public.vip_subscriptions(telegram_id,package_id,payment_id,starts_at,ends_at,status)
      values(p.telegram_id,p.product_id,p.id,v_start,v_end,'active');
    return jsonb_build_object('ok',true,'product_type','vip_package','vip_until',v_end);
  elsif p.product_type='vip_product' then
    select * into product from public.vip_products where id=p.product_id and is_active=true;
    if not found then raise exception 'VIP product missing or inactive'; end if;
    update public.vip_products set member_count=member_count+1 where id=product.id;
    return jsonb_build_object('ok',true,'product_type','vip_product','title',product.title,'destination_url',product.destination_url);
  end if;
  raise exception 'Unsupported Cashi product type';
end;
$$;
revoke all on function public.settle_cashi_payment(text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.settle_cashi_payment(text,bigint,jsonb) to service_role;


-- Explicit privileges for the Railway backend using Supabase service_role.
-- RLS remains enabled; service_role is trusted server-side and bypasses RLS.
grant usage on schema public to service_role;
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

-- Keep future tables/sequences created by the same SQL owner accessible to the bot.
alter default privileges in schema public
  grant all privileges on tables to service_role;
alter default privileges in schema public
  grant usage, select on sequences to service_role;
