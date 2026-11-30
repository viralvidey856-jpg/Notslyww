
-- Notslyww v4: randomized regular daily quota, VIP group marketplace and withdrawals.
begin;

-- Daily free quota for regular users. The limit is randomized once per Jakarta day.
alter table public.vip_packages add column if not exists unlocks_per_day integer not null default 10 check(unlocks_per_day between 1 and 1000);
update public.vip_packages set unlocks_per_day=10 where unlocks_per_day is null;
update public.links set direct_unlock_price=3000;
insert into public.bot_settings(key,value) values ('direct_unlock_price','3000'::jsonb) on conflict(key) do update set value='3000'::jsonb;

alter table public.members
  add column if not exists daily_free_limit integer,
  add column if not exists daily_free_used integer not null default 0,
  add column if not exists daily_free_date date;

-- Expand unlock method enum/check to include daily quota.
alter table public.link_access_grants drop constraint if exists link_access_grants_unlock_method_check;
alter table public.link_access_grants add constraint link_access_grants_unlock_method_check
  check (unlock_method in ('vip','wallet','cashi','tasks','free_unlock','daily_quota'));

-- Expand wallet transaction types for seller payouts and withdrawals.
alter table public.wallet_transactions drop constraint if exists wallet_transactions_transaction_type_check;
alter table public.wallet_transactions add constraint wallet_transactions_transaction_type_check
  check (transaction_type in (
    'referral_reward','creator_reward','unlock_debit','admin_adjustment',
    'free_unlock_reward','vip_group_sale','withdrawal_debit','withdrawal_refund'
  ));

-- Marketplace listings submitted by users; only approved listings are visible to buyers.
create table if not exists public.vip_group_listings (
  id uuid primary key default gen_random_uuid(),
  seller_id bigint not null references public.members(telegram_id) on delete cascade,
  title text not null,
  description text not null default '',
  invite_url text not null,
  group_chat_id bigint,
  price_amount bigint not null check(price_amount between 15000 and 200000),
  max_members integer not null default 0 check(max_members >= 0),
  member_count integer not null default 0 check(member_count >= 0),
  status text not null default 'pending' check(status in ('pending','approved','rejected','sold','disabled')),
  admin_reason text,
  reviewed_by bigint,
  reviewed_at timestamptz,
  buyer_id bigint references public.members(telegram_id) on delete set null,
  sold_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.vip_group_listings add column if not exists reserved_count integer not null default 0 check(reserved_count>=0);
create index if not exists vip_group_listings_status_created_idx
  on public.vip_group_listings(status,created_at desc);
create index if not exists vip_group_listings_seller_idx
  on public.vip_group_listings(seller_id,created_at desc);

-- Extend payment types to support marketplace checkout.
alter table public.payments drop constraint if exists payments_product_type_check;
alter table public.payments add constraint payments_product_type_check
  check(product_type in ('vip_package','vip_product','vip_group','donation'));

-- Seller payout and buyer identity are stored on the payment row's product_id.
-- Keep group listing purchases idempotent through payment order_id uniqueness.

create table if not exists public.withdrawal_accounts (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null references public.members(telegram_id) on delete cascade,
  payout_type text not null check(payout_type in ('bank','ewallet')),
  provider_name text not null,
  account_number text not null,
  account_name text not null,
  is_default boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(telegram_id, payout_type, provider_name, account_number)
);
create index if not exists withdrawal_accounts_user_idx on public.withdrawal_accounts(telegram_id);

create table if not exists public.withdrawal_requests (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null references public.members(telegram_id) on delete cascade,
  account_id uuid references public.withdrawal_accounts(id) on delete set null,
  gross_amount bigint not null check(gross_amount between 50000 and 100000),
  fee_amount bigint not null default 7000 check(fee_amount=7000),
  net_amount bigint not null check(net_amount=gross_amount-fee_amount),
  status text not null default 'pending' check(status in ('pending','processing','approved','rejected')),
  admin_id bigint,
  admin_reason text,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index if not exists withdrawal_requests_user_idx on public.withdrawal_requests(telegram_id,created_at desc);
create index if not exists withdrawal_requests_status_idx on public.withdrawal_requests(status,created_at);
alter table public.withdrawal_requests
  add column if not exists payout_type text,
  add column if not exists provider_name text,
  add column if not exists account_number text,
  add column if not exists account_name text;


create table if not exists public.vip_group_access_messages (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.vip_group_listings(id) on delete cascade,
  buyer_id bigint not null references public.members(telegram_id) on delete cascade,
  private_chat_id bigint not null,
  message_id bigint not null,
  created_at timestamptz not null default now(),
  joined_at timestamptz,
  released_at timestamptz,
  unique(listing_id,buyer_id)
);

alter table public.vip_group_listings enable row level security;
alter table public.withdrawal_accounts enable row level security;
alter table public.withdrawal_requests enable row level security;
alter table public.vip_group_access_messages enable row level security;

-- Assign the daily random allowance on the first /start of each Jakarta day.
create or replace function public.refresh_regular_daily_quota(p_telegram_id bigint)
returns jsonb language plpgsql security definer set search_path=public as $$
declare m public.members%rowtype; v_today date := (now() at time zone 'Asia/Jakarta')::date;
begin
 select * into m from public.members where telegram_id=p_telegram_id for update;
 if not found then return jsonb_build_object('ok',false,'reason','member_not_found'); end if;
 if m.daily_free_date is distinct from v_today then
   update public.members set daily_free_date=v_today,
     daily_free_limit=(floor(random()*5)+1)::integer,daily_free_used=0
     where telegram_id=p_telegram_id returning * into m;
 end if;
 return jsonb_build_object('ok',true,'limit',m.daily_free_limit,'used',m.daily_free_used,
   'remaining',greatest(0,m.daily_free_limit-m.daily_free_used),'date',m.daily_free_date);
end; $$;

-- Random daily allowance: 1..5. VIP is handled by consume_vip_unlock().
create or replace function public.claim_regular_daily_open(p_telegram_id bigint,p_link_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare m public.members%rowtype; v_today date := (now() at time zone 'Asia/Jakarta')::date;
begin
  if not exists(select 1 from public.links where id=p_link_id and is_active=true) then
    return jsonb_build_object('ok',false,'reason','link_not_found');
  end if;
  select * into m from public.members where telegram_id=p_telegram_id for update;
  if not found then return jsonb_build_object('ok',false,'reason','member_not_found'); end if;
  if m.status='vip' and m.vip_until>now() then
    return jsonb_build_object('ok',false,'reason','vip_account');
  end if;
  if m.daily_free_date is distinct from v_today then
    update public.members
      set daily_free_date=v_today,daily_free_limit=(floor(random()*5)+1)::integer,daily_free_used=0
      where telegram_id=p_telegram_id
      returning * into m;
  end if;
  if exists(select 1 from public.link_access_grants where telegram_id=p_telegram_id and link_id=p_link_id) then
    return jsonb_build_object('ok',true,'already_unlocked',true,'remaining',greatest(0,m.daily_free_limit-m.daily_free_used),'limit',m.daily_free_limit);
  end if;
  if m.daily_free_used>=m.daily_free_limit then
    return jsonb_build_object('ok',false,'reason','daily_limit','remaining',0,'limit',m.daily_free_limit);
  end if;
  insert into public.link_access_grants(telegram_id,link_id,unlock_method,paid_amount)
    values(p_telegram_id,p_link_id,'daily_quota',0)
    on conflict(telegram_id,link_id) do nothing;
  if not found then
    return jsonb_build_object('ok',true,'already_unlocked',true,'remaining',greatest(0,m.daily_free_limit-m.daily_free_used),'limit',m.daily_free_limit);
  end if;
  update public.members set daily_free_used=daily_free_used+1 where telegram_id=p_telegram_id returning * into m;
  return jsonb_build_object('ok',true,'remaining',greatest(0,m.daily_free_limit-m.daily_free_used),'limit',m.daily_free_limit);
end; $$;

-- Fix Cashi Direct Unlock reward: credit wallet balance and ledger exactly once.
create or replace function public.settle_unlock_cashi(p_order_id text,p_amount bigint,p_provider_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare o public.unlock_orders%rowtype; l public.links%rowtype; inserted_id uuid;
begin
  select * into o from public.unlock_orders where order_id=p_order_id for update;
  if not found then return jsonb_build_object('ok',false,'not_found',true); end if;
  if o.status='paid' then return jsonb_build_object('ok',true,'already',true,'telegram_id',o.telegram_id,'link_id',o.link_id); end if;
  if o.status<>'pending' then return jsonb_build_object('ok',false,'status',o.status); end if;
  if p_amount<o.amount or p_amount>o.amount+ceil(o.amount*0.007)+2 then
    return jsonb_build_object('ok',false,'mismatch',true,'expected',o.amount,'received',p_amount);
  end if;
  select * into l from public.links where id=o.link_id;
  if not found then return jsonb_build_object('ok',false,'reason','link_not_found'); end if;
  update public.unlock_orders set status='paid',paid_at=now(),provider_payload=coalesce(p_provider_payload,'{}'::jsonb) where id=o.id;
  insert into public.link_access_grants(telegram_id,link_id,unlock_method,paid_amount)
    values(o.telegram_id,o.link_id,'cashi',p_amount) on conflict(telegram_id,link_id) do nothing;
  if l.owner_id<>o.telegram_id then
    insert into public.wallet_transactions(telegram_id,amount,transaction_type,reference_id,description)
      values(l.owner_id,1000,'creator_reward',p_order_id,'Pendapatan Sub Unlock: '||l.title)
      on conflict(telegram_id,reference_id,transaction_type) do nothing returning id into inserted_id;
    if inserted_id is not null then
      update public.members set wallet_balance=wallet_balance+1000 where telegram_id=l.owner_id;
    end if;
  end if;
  return jsonb_build_object('ok',true,'telegram_id',o.telegram_id,'link_id',o.link_id);
end; $$;

-- Wallet direct unlock creator credit is also idempotent and matches ledger.
create or replace function public.wallet_unlock_link(p_telegram_id bigint,p_link_id uuid,p_amount bigint,p_order_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare l public.links%rowtype; m public.members%rowtype; existing public.link_access_grants%rowtype; owner_balance bigint; inserted_id uuid;
begin
 select * into l from public.links where id=p_link_id and is_active=true for share;
 if not found then return jsonb_build_object('ok',false,'reason','link_not_found'); end if;
 select * into existing from public.link_access_grants where telegram_id=p_telegram_id and link_id=p_link_id;
 if found then select wallet_balance into owner_balance from public.members where telegram_id=p_telegram_id; return jsonb_build_object('ok',true,'already_unlocked',true,'balance',owner_balance); end if;
 select * into m from public.members where telegram_id=p_telegram_id for update;
 if not found then return jsonb_build_object('ok',false,'reason','member_not_found'); end if;
 if m.wallet_balance<p_amount then return jsonb_build_object('ok',false,'reason','insufficient_balance','balance',m.wallet_balance); end if;
 update public.members set wallet_balance=wallet_balance-p_amount where telegram_id=p_telegram_id;
 insert into public.wallet_transactions(telegram_id,amount,transaction_type,reference_id,description)
 values(p_telegram_id,-p_amount,'unlock_debit',p_order_id,'Pembukaan link: '||l.title);
 insert into public.unlock_orders(order_id,telegram_id,owner_id,link_id,amount,payment_method,status,paid_at)
 values(p_order_id,p_telegram_id,l.owner_id,l.id,p_amount,'wallet','paid',now());
 insert into public.link_access_grants(telegram_id,link_id,unlock_method,paid_amount)
 values(p_telegram_id,p_link_id,'wallet',p_amount) on conflict(telegram_id,link_id) do nothing;
 if l.owner_id<>p_telegram_id then
   insert into public.wallet_transactions(telegram_id,amount,transaction_type,reference_id,description)
   values(l.owner_id,1000,'creator_reward',p_order_id,'Pendapatan Sub Unlock: '||l.title)
   on conflict(telegram_id,reference_id,transaction_type) do nothing returning id into inserted_id;
   if inserted_id is not null then update public.members set wallet_balance=wallet_balance+1000 where telegram_id=l.owner_id; end if;
 end if;
 select wallet_balance into owner_balance from public.members where telegram_id=p_telegram_id;
 return jsonb_build_object('ok',true,'balance',owner_balance);
end; $$;

-- Create withdrawal request atomically; reserves gross amount immediately.
create or replace function public.create_withdrawal_request(p_telegram_id bigint,p_account_id uuid,p_gross bigint)
returns jsonb language plpgsql security definer set search_path=public as $$
declare m public.members%rowtype; a public.withdrawal_accounts%rowtype; n integer; v_today date := (now() at time zone 'Asia/Jakarta')::date; v_id uuid;
begin
 if p_gross<50000 or p_gross>100000 then return jsonb_build_object('ok',false,'reason','amount_range'); end if;
 select * into a from public.withdrawal_accounts where id=p_account_id and telegram_id=p_telegram_id;
 if not found then return jsonb_build_object('ok',false,'reason','account_not_found'); end if;
 select * into m from public.members where telegram_id=p_telegram_id for update;
 if not found then return jsonb_build_object('ok',false,'reason','member_not_found'); end if;
 if m.wallet_balance<p_gross then return jsonb_build_object('ok',false,'reason','insufficient_balance','balance',m.wallet_balance); end if;
 if not (m.status='vip' and m.vip_until>now()) then
   select count(*) into n from public.withdrawal_requests
    where telegram_id=p_telegram_id and (created_at at time zone 'Asia/Jakarta')::date=v_today
      and status in ('pending','processing','approved');
   if n>=1 then return jsonb_build_object('ok',false,'reason','daily_limit'); end if;
 end if;
 update public.members set wallet_balance=wallet_balance-p_gross where telegram_id=p_telegram_id;
 insert into public.withdrawal_requests(telegram_id,account_id,gross_amount,fee_amount,net_amount,payout_type,provider_name,account_number,account_name)
 values(p_telegram_id,p_account_id,p_gross,7000,p_gross-7000,a.payout_type,a.provider_name,a.account_number,a.account_name) returning id into v_id;
 insert into public.wallet_transactions(telegram_id,amount,transaction_type,reference_id,description)
 values(p_telegram_id,-p_gross,'withdrawal_debit',v_id::text,'Pengajuan withdraw (saldo ditahan)');
 return jsonb_build_object('ok',true,'id',v_id,'gross',p_gross,'fee',7000,'net',p_gross-7000,'balance',m.wallet_balance-p_gross);
end; $$;

-- Admin reject refunds reserved gross amount. Approve keeps debit as completed payout.
create or replace function public.review_withdrawal(p_id uuid,p_admin_id bigint,p_action text,p_reason text default '')
returns jsonb language plpgsql security definer set search_path=public as $$
declare w public.withdrawal_requests%rowtype; inserted_id uuid;
begin
 select * into w from public.withdrawal_requests where id=p_id for update;
 if not found then return jsonb_build_object('ok',false,'reason','not_found'); end if;
 if w.status not in ('pending','processing') then return jsonb_build_object('ok',false,'reason','already_reviewed'); end if;
 if p_action='processing' then
   update public.withdrawal_requests set status='processing',admin_id=p_admin_id,admin_reason=p_reason where id=p_id;
 elsif p_action='approved' then
   update public.withdrawal_requests set status='approved',admin_id=p_admin_id,admin_reason=p_reason,processed_at=now() where id=p_id;
 elsif p_action='rejected' then
   update public.withdrawal_requests set status='rejected',admin_id=p_admin_id,admin_reason=p_reason,processed_at=now() where id=p_id;
   insert into public.wallet_transactions(telegram_id,amount,transaction_type,reference_id,description)
     values(w.telegram_id,w.gross_amount,'withdrawal_refund',p_id::text,'Refund withdraw ditolak: '||coalesce(p_reason,''));
   update public.members set wallet_balance=wallet_balance+w.gross_amount where telegram_id=w.telegram_id;
 else return jsonb_build_object('ok',false,'reason','invalid_action');
 end if;
 return jsonb_build_object('ok',true,'status',p_action);
end; $$;

-- Extend settlement for VIP group purchases. Seller gets 80% (20% platform fee).
create or replace function public.settle_cashi_payment(p_order_id text,p_amount bigint,p_provider_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare p public.payments%rowtype; pkg public.vip_packages%rowtype; product public.vip_products%rowtype;
        listing public.vip_group_listings%rowtype; v_start timestamptz; v_end timestamptz; v_quota integer;
        payout bigint; inserted_id uuid;
begin
 select * into p from public.payments where order_id=p_order_id for update;
 if not found then return jsonb_build_object('ok',false,'not_found',true); end if;
 if p.status='paid' then return jsonb_build_object('ok',true,'already',true,'product_type',p.product_type); end if;
 if p.status<>'pending' then return jsonb_build_object('ok',false,'status',p.status); end if;
 if p_amount<p.base_amount or p_amount>p.base_amount+ceil(p.base_amount*0.007)+2 then
   return jsonb_build_object('ok',false,'mismatch',true);
 end if;
 if p.product_type='vip_package' then
   select * into pkg from public.vip_packages where id=p.product_id and is_active=true;
   if not found then raise exception 'VIP package missing or inactive'; end if;
   select vip_until into v_start from public.members where telegram_id=p.telegram_id for update;
   if v_start is null or v_start<now() then
     delete from public.link_access_grants where telegram_id=p.telegram_id and unlock_method='vip';
     v_start=now();
   end if;
   v_end=v_start+make_interval(days=>pkg.duration_days); v_quota=pkg.duration_days*pkg.unlocks_per_day;
   update public.members set vip_until=v_end,vip_source='cashi',status='vip',
     vip_unlock_quota_total=case when vip_until is null or vip_until<=now() then v_quota else vip_unlock_quota_total+v_quota end,
     vip_unlock_quota_remaining=case when vip_until is null or vip_until<=now() then v_quota else vip_unlock_quota_remaining+v_quota end
     where telegram_id=p.telegram_id;
   insert into public.vip_subscriptions(telegram_id,package_id,payment_id,starts_at,ends_at,status)
     values(p.telegram_id,p.product_id,p.id,v_start,v_end,'active');
 elsif p.product_type='vip_product' then
   select * into product from public.vip_products where id=p.product_id and is_active=true;
   if not found then raise exception 'VIP product missing or inactive'; end if;
   update public.vip_products set member_count=member_count+1 where id=product.id;
 elsif p.product_type='vip_group' then
   select * into listing from public.vip_group_listings where id=p.product_id for update;
   if not found or listing.status<>'approved' then
     update public.payments set status='failed',provider_payload=coalesce(provider_payload,'{}'::jsonb)||jsonb_build_object('failure',case when listing.status='sold' then 'listing_full' else 'listing_unavailable' end) where id=p.id;
     return jsonb_build_object('ok',false,'reason',case when listing.status='sold' then 'listing_full' else 'listing_unavailable' end);
   end if;
   if listing.max_members>0 and listing.member_count+listing.reserved_count>=listing.max_members then
     update public.payments set status='failed',provider_payload=coalesce(provider_payload,'{}'::jsonb)||jsonb_build_object('failure','listing_full') where id=p.id;
     return jsonb_build_object('ok',false,'reason','listing_full');
   end if;
   update public.vip_group_listings set reserved_count=reserved_count+1,
     status=case when max_members>0 and member_count+reserved_count+1>=max_members then 'sold' else 'approved' end,
     buyer_id=p.telegram_id,sold_at=now() where id=listing.id;
   payout:=floor(p.base_amount*0.8);
   insert into public.wallet_transactions(telegram_id,amount,transaction_type,reference_id,description)
     values(listing.seller_id,payout,'vip_group_sale',p_order_id,'Penjualan Grup VIP: '||listing.title)
     on conflict(telegram_id,reference_id,transaction_type) do nothing returning id into inserted_id;
   if inserted_id is not null then update public.members set wallet_balance=wallet_balance+payout where telegram_id=listing.seller_id; end if;
 else
   raise exception 'Unsupported product type';
 end if;
 update public.payments set status='paid',paid_at=now(),total_amount=p_amount,
   fee_amount=greatest(0,p_amount-base_amount),
   provider_payload=coalesce(provider_payload,'{}'::jsonb)||jsonb_build_object('settlement',coalesce(p_provider_payload,'{}'::jsonb))
   where id=p.id;
 return jsonb_build_object('ok',true,'product_type',p.product_type,'vip_until',v_end,
   'quota_added',v_quota,'seller_id',case when p.product_type='vip_group' then listing.seller_id else null end,
   'payout',case when p.product_type='vip_group' then payout else null end);
end; $$;


alter table public.unlock_orders add column if not exists delivery_claimed_at timestamptz;

create or replace function public.claim_unlock_delivery(p_order_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare changed integer;
begin
 update public.unlock_orders set delivery_claimed_at=now()
 where order_id=p_order_id and status='paid' and delivered_at is null
   and (delivery_claimed_at is null or delivery_claimed_at<now()-interval '2 minutes');
 get diagnostics changed=row_count;
 return jsonb_build_object('ok',changed=1);
end; $$;

create or replace function public.mark_unlock_delivered(p_order_id text)
returns void language sql security definer set search_path=public as $$
 update public.unlock_orders set delivered_at=now(),delivery_claimed_at=null where order_id=p_order_id;
$$;

create or replace function public.release_unlock_delivery(p_order_id text)
returns void language sql security definer set search_path=public as $$
 update public.unlock_orders set delivery_claimed_at=null where order_id=p_order_id and delivered_at is null;
$$;

revoke all on function public.claim_unlock_delivery(text) from public,anon,authenticated;
revoke all on function public.mark_unlock_delivered(text) from public,anon,authenticated;
revoke all on function public.release_unlock_delivery(text) from public,anon,authenticated;
grant execute on function public.claim_unlock_delivery(text) to service_role;
grant execute on function public.mark_unlock_delivered(text) to service_role;
grant execute on function public.release_unlock_delivery(text) to service_role;
revoke all on function public.refresh_regular_daily_quota(bigint) from public,anon,authenticated;
grant execute on function public.refresh_regular_daily_quota(bigint) to service_role;
revoke all on function public.claim_regular_daily_open(bigint,uuid) from public,anon,authenticated;
revoke all on function public.create_withdrawal_request(bigint,uuid,bigint) from public,anon,authenticated;
revoke all on function public.review_withdrawal(uuid,bigint,text,text) from public,anon,authenticated;
grant execute on function public.claim_regular_daily_open(bigint,uuid) to service_role;
grant execute on function public.create_withdrawal_request(bigint,uuid,bigint) to service_role;
grant execute on function public.review_withdrawal(uuid,bigint,text,text) to service_role;

grant all privileges on public.vip_group_listings,public.withdrawal_accounts,public.withdrawal_requests,public.vip_group_access_messages to service_role;
commit;
