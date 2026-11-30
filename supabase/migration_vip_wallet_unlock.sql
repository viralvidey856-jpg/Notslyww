-- Notslyww: VIP total quota, wallet/Cashi direct unlock, referrals and timed cleanup
begin;

alter table public.members
  add column if not exists vip_unlock_quota_total integer not null default 0,
  add column if not exists vip_unlock_quota_remaining integer not null default 0,
  add column if not exists wallet_balance bigint not null default 0,
  add column if not exists referral_free_unlocks_awarded integer not null default 0,
  add column if not exists free_unlocks integer not null default 0;

alter table public.links
  add column if not exists auto_delete_hours integer not null default 24,
  add column if not exists direct_unlock_price bigint not null default 2500,
  add column if not exists required_shares integer not null default 0;

alter table public.scheduled_message_deletions
  add column if not exists deletion_kind text not null default 'link_content';

insert into public.bot_settings(key,value) values ('direct_unlock_price','2500'::jsonb) on conflict(key) do nothing;

create table if not exists public.wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null references public.members(telegram_id) on delete cascade,
  amount bigint not null,
  transaction_type text not null check(transaction_type in ('referral_reward','creator_reward','unlock_debit','admin_adjustment','free_unlock_reward')),
  reference_id text not null,
  description text not null default '',
  created_at timestamptz not null default now(),
  unique(telegram_id, reference_id, transaction_type)
);
create index if not exists wallet_transactions_user_created_idx on public.wallet_transactions(telegram_id,created_at desc);

create table if not exists public.unlock_orders (
  id uuid primary key default gen_random_uuid(),
  order_id text not null unique,
  telegram_id bigint not null references public.members(telegram_id) on delete cascade,
  owner_id bigint not null references public.members(telegram_id) on delete cascade,
  link_id uuid not null references public.links(id) on delete cascade,
  amount bigint not null check(amount >= 2000),
  payment_method text not null check(payment_method in ('wallet','cashi')),
  status text not null default 'pending' check(status in ('pending','paid','failed','expired')),
  provider_reference text,
  provider_payload jsonb not null default '{}'::jsonb,
  paid_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists unlock_orders_user_created_idx on public.unlock_orders(telegram_id,created_at desc);
alter table public.unlock_orders add column if not exists delivered_at timestamptz;

create table if not exists public.link_access_grants (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null references public.members(telegram_id) on delete cascade,
  link_id uuid not null references public.links(id) on delete cascade,
  unlock_method text not null check(unlock_method in ('vip','wallet','cashi','tasks','free_unlock')),
  paid_amount bigint not null default 0,
  created_at timestamptz not null default now(),
  unique(telegram_id,link_id)
);

create table if not exists public.referrals (
  id uuid primary key default gen_random_uuid(),
  referrer_id bigint not null references public.members(telegram_id) on delete cascade,
  referred_id bigint not null references public.members(telegram_id) on delete cascade,
  reward_amount bigint not null default 50,
  created_at timestamptz not null default now(),
  constraint referrals_no_self check(referrer_id <> referred_id),
  unique(referred_id)
);
create index if not exists referrals_referrer_idx on public.referrals(referrer_id,created_at desc);

create table if not exists public.link_share_clicks (
  id uuid primary key default gen_random_uuid(),
  link_id uuid not null references public.links(id) on delete cascade,
  sharer_id bigint not null references public.members(telegram_id) on delete cascade,
  visitor_id bigint not null references public.members(telegram_id) on delete cascade,
  created_at timestamptz not null default now(),
  check(sharer_id <> visitor_id),
  unique(link_id,visitor_id)
);

create table if not exists public.link_task_progress (
  telegram_id bigint not null references public.members(telegram_id) on delete cascade,
  link_id uuid not null references public.links(id) on delete cascade,
  password_verified boolean not null default false,
  social_done jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key(telegram_id,link_id)
);

alter table public.wallet_transactions enable row level security;
alter table public.unlock_orders enable row level security;
alter table public.link_access_grants enable row level security;
alter table public.referrals enable row level security;
alter table public.link_share_clicks enable row level security;
alter table public.link_task_progress enable row level security;

-- Packages requested: 1, 3, 4, 5, 6 and 7 days. New prices must be set by admin before activation.
update public.vip_packages set is_active=false where duration_days not in (1,3,4,5,6,7);
insert into public.vip_packages(title,duration_days,price_amount,description,is_active,sort_order) values
 ('VIP 3 Hari',3,0,'VIP 3 hari dengan kuota total 30 link. Admin perlu mengatur harga sebelum mengaktifkan.',false,2),
 ('VIP 4 Hari',4,0,'VIP 4 hari dengan kuota total 40 link. Admin perlu mengatur harga sebelum mengaktifkan.',false,3),
 ('VIP 6 Hari',6,0,'VIP 6 hari dengan kuota total 60 link. Admin perlu mengatur harga sebelum mengaktifkan.',false,5),
 ('VIP 7 Hari',7,0,'VIP 7 hari dengan kuota total 70 link. Admin perlu mengatur harga sebelum mengaktifkan.',false,6)
on conflict(title) do nothing;
update public.vip_packages set description='VIP '||duration_days||' hari dengan kuota total '||(duration_days*10)||' link.' where duration_days in (1,5);

create or replace function public.consume_vip_unlock(p_telegram_id bigint,p_link_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare m public.members%rowtype; existing public.link_access_grants%rowtype;
begin
 select * into existing from public.link_access_grants where telegram_id=p_telegram_id and link_id=p_link_id;
 if found then return jsonb_build_object('ok',true,'already_unlocked',true); end if;
 select * into m from public.members where telegram_id=p_telegram_id for update;
 if not found then return jsonb_build_object('ok',false,'reason','member_not_found'); end if;
 select * into existing from public.link_access_grants where telegram_id=p_telegram_id and link_id=p_link_id;
 if found then return jsonb_build_object('ok',true,'already_unlocked',true); end if;
 if m.vip_until is null or m.vip_until <= now() or m.status <> 'vip' then
   return jsonb_build_object('ok',false,'reason','vip_expired','remaining',0);
 end if;
 if m.vip_unlock_quota_remaining <= 0 then
   return jsonb_build_object('ok',false,'reason','quota_empty','remaining',0,'total',m.vip_unlock_quota_total);
 end if;
 update public.members set vip_unlock_quota_remaining=vip_unlock_quota_remaining-1 where telegram_id=p_telegram_id returning * into m;
 insert into public.link_access_grants(telegram_id,link_id,unlock_method,paid_amount) values(p_telegram_id,p_link_id,'vip',0) on conflict(telegram_id,link_id) do nothing;
 return jsonb_build_object('ok',true,'remaining',m.vip_unlock_quota_remaining,'total',m.vip_unlock_quota_total,'vip_until',m.vip_until);
end; $$;

create or replace function public.wallet_unlock_link(p_telegram_id bigint,p_link_id uuid,p_amount bigint,p_order_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare l public.links%rowtype; m public.members%rowtype; existing public.link_access_grants%rowtype; owner_balance bigint;
begin
 select * into l from public.links where id=p_link_id and is_active=true for share;
 if not found then return jsonb_build_object('ok',false,'reason','link_not_found'); end if;
 select * into existing from public.link_access_grants where telegram_id=p_telegram_id and link_id=p_link_id;
 if found then return jsonb_build_object('ok',true,'already_unlocked',true); end if;
 select * into m from public.members where telegram_id=p_telegram_id for update;
 if not found then return jsonb_build_object('ok',false,'reason','member_not_found'); end if;
 select * into existing from public.link_access_grants where telegram_id=p_telegram_id and link_id=p_link_id;
 if found then return jsonb_build_object('ok',true,'already_unlocked',true,'balance',m.wallet_balance); end if;
 if m.wallet_balance < p_amount then return jsonb_build_object('ok',false,'reason','insufficient_balance','balance',m.wallet_balance); end if;
 update public.members set wallet_balance=wallet_balance-p_amount where telegram_id=p_telegram_id;
 insert into public.wallet_transactions(telegram_id,amount,transaction_type,reference_id,description)
 values(p_telegram_id,-p_amount,'unlock_debit',p_order_id,'Pembukaan link: '||l.title);
 insert into public.unlock_orders(order_id,telegram_id,owner_id,link_id,amount,payment_method,status,paid_at)
 values(p_order_id,p_telegram_id,l.owner_id,l.id,p_amount,'wallet','paid',now());
 insert into public.link_access_grants(telegram_id,link_id,unlock_method,paid_amount)
 values(p_telegram_id,p_link_id,'wallet',p_amount);
 if l.owner_id <> p_telegram_id then
   update public.members set wallet_balance=wallet_balance+1000 where telegram_id=l.owner_id;
   insert into public.wallet_transactions(telegram_id,amount,transaction_type,reference_id,description)
   values(l.owner_id,1000,'creator_reward',p_order_id,'Reward konten dibuka: '||l.title);
 end if;
 select wallet_balance into owner_balance from public.members where telegram_id=p_telegram_id;
 return jsonb_build_object('ok',true,'balance',owner_balance,'creator_reward',case when l.owner_id<>p_telegram_id then 1000 else 0 end);
end; $$;

create or replace function public.settle_unlock_cashi(p_order_id text,p_amount bigint,p_provider_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare o public.unlock_orders%rowtype; l public.links%rowtype; already boolean:=false;
begin
 select * into o from public.unlock_orders where order_id=p_order_id for update;
 if not found then return jsonb_build_object('ok',false,'not_found',true); end if;
 if o.status='paid' then return jsonb_build_object('ok',true,'already',true); end if;
 if o.status<>'pending' then return jsonb_build_object('ok',false,'status',o.status); end if;
 if p_amount < o.amount or p_amount > o.amount+ceil(o.amount*0.007)+2 then
   return jsonb_build_object('ok',false,'mismatch',true,'expected',o.amount,'received',p_amount);
 end if;
 select * into l from public.links where id=o.link_id;
 update public.unlock_orders set status='paid',paid_at=now(),provider_payload=coalesce(p_provider_payload,'{}'::jsonb) where id=o.id;
 insert into public.link_access_grants(telegram_id,link_id,unlock_method,paid_amount)
 values(o.telegram_id,o.link_id,'cashi',p_amount) on conflict(telegram_id,link_id) do nothing;
 if l.owner_id<>o.telegram_id then
   insert into public.wallet_transactions(telegram_id,amount,transaction_type,reference_id,description)
   values(l.owner_id,1000,'creator_reward',p_order_id,'Reward konten dibuka: '||l.title)
   on conflict(telegram_id,reference_id,transaction_type) do nothing;
   update public.members set wallet_balance=wallet_balance+1000 where telegram_id=l.owner_id;
 end if;
 return jsonb_build_object('ok',true,'telegram_id',o.telegram_id,'link_id',o.link_id);
end; $$;

create or replace function public.award_referral(p_referrer_id bigint,p_referred_id bigint)
returns jsonb language plpgsql security definer set search_path=public as $$
declare n integer; old_awarded integer; target_awarded integer; inserted_id uuid;
begin
 if p_referrer_id=p_referred_id then return jsonb_build_object('ok',false,'reason','self_referral'); end if;
 insert into public.referrals(referrer_id,referred_id,reward_amount)
 values(p_referrer_id,p_referred_id,50) on conflict(referred_id) do nothing returning id into inserted_id;
 if inserted_id is null then return jsonb_build_object('ok',true,'already',true); end if;
 update public.members set wallet_balance=wallet_balance+50 where telegram_id=p_referrer_id;
 insert into public.wallet_transactions(telegram_id,amount,transaction_type,reference_id,description)
 values(p_referrer_id,50,'referral_reward','referral:'||p_referred_id,'Reward referral');
 select count(*) into n from public.referrals where referrer_id=p_referrer_id;
 select referral_free_unlocks_awarded into old_awarded from public.members where telegram_id=p_referrer_id for update;
 target_awarded:=case when n<20 then 0 when n<30 then 1 else 3+2*((n-30)/10) end;
 if target_awarded>coalesce(old_awarded,0) then
   update public.members set free_unlocks=free_unlocks+(target_awarded-coalesce(old_awarded,0)),referral_free_unlocks_awarded=target_awarded where telegram_id=p_referrer_id;
 end if;
 return jsonb_build_object('ok',true,'referrals',n,'wallet_reward',50,'free_unlocks_total',target_awarded);
end; $$;

create or replace function public.claim_free_unlock(p_telegram_id bigint,p_link_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare m public.members%rowtype; l public.links%rowtype; existing public.link_access_grants%rowtype;
begin
 select * into l from public.links where id=p_link_id and is_active=true;
 if not found then return jsonb_build_object('ok',false,'reason','link_not_found'); end if;
 select * into m from public.members where telegram_id=p_telegram_id for update;
 if not found then return jsonb_build_object('ok',false,'reason','no_free_unlock'); end if;
 select * into existing from public.link_access_grants where telegram_id=p_telegram_id and link_id=p_link_id;
 if found then return jsonb_build_object('ok',true,'already_unlocked',true,'remaining',m.free_unlocks); end if;
 if m.free_unlocks<=0 then return jsonb_build_object('ok',false,'reason','no_free_unlock'); end if;
 insert into public.link_access_grants(telegram_id,link_id,unlock_method,paid_amount)
 values(p_telegram_id,p_link_id,'free_unlock',0) on conflict(telegram_id,link_id) do nothing;
 if not found then return jsonb_build_object('ok',true,'already_unlocked',true); end if;
 update public.members set free_unlocks=free_unlocks-1 where telegram_id=p_telegram_id;
 return jsonb_build_object('ok',true,'remaining',m.free_unlocks-1);
end; $$;

-- Update the existing atomic Cashi settlement so every VIP day grants 10 total opens.
create or replace function public.settle_cashi_payment(p_order_id text,p_amount bigint,p_provider_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare p public.payments%rowtype; pkg public.vip_packages%rowtype; product public.vip_products%rowtype; v_start timestamptz; v_end timestamptz; v_quota integer;
begin
 select * into p from public.payments where order_id=p_order_id for update;
 if not found then return jsonb_build_object('ok',false,'not_found',true); end if;
 if p.status='paid' then return jsonb_build_object('ok',true,'already',true,'product_type',p.product_type); end if;
 if p.status<>'pending' then return jsonb_build_object('ok',false,'status',p.status); end if;
 if p_amount < p.base_amount or p_amount > p.base_amount+ceil(p.base_amount*0.007)+2 then return jsonb_build_object('ok',false,'mismatch',true); end if;
 update public.payments set status='paid',paid_at=now(),total_amount=p_amount,fee_amount=greatest(0,p_amount-base_amount),provider_payload=coalesce(provider_payload,'{}'::jsonb)||jsonb_build_object('settlement',coalesce(p_provider_payload,'{}'::jsonb)) where id=p.id;
 if p.product_type='vip_package' then
   select * into pkg from public.vip_packages where id=p.product_id and is_active=true;
   if not found then raise exception 'VIP package missing or inactive'; end if;
   select vip_until into v_start from public.members where telegram_id=p.telegram_id for update;
   if v_start is null or v_start<now() then
     delete from public.link_access_grants where telegram_id=p.telegram_id and unlock_method='vip';
     v_start=now();
   end if;
   v_end=v_start+make_interval(days=>pkg.duration_days); v_quota=pkg.duration_days*10;
   update public.members set vip_until=v_end,vip_source='cashi',status='vip',vip_unlock_quota_total=case when vip_until is null or vip_until<=now() then v_quota else vip_unlock_quota_total+v_quota end,vip_unlock_quota_remaining=case when vip_until is null or vip_until<=now() then v_quota else vip_unlock_quota_remaining+v_quota end where telegram_id=p.telegram_id;
   insert into public.vip_subscriptions(telegram_id,package_id,payment_id,starts_at,ends_at,status) values(p.telegram_id,p.product_id,p.id,v_start,v_end,'active');
   return jsonb_build_object('ok',true,'product_type','vip_package','vip_until',v_end,'quota_added',v_quota);
 elsif p.product_type='vip_product' then
   select * into product from public.vip_products where id=p.product_id and is_active=true;
   if not found then raise exception 'VIP product missing or inactive'; end if;
   update public.vip_products set member_count=member_count+1 where id=product.id;
   return jsonb_build_object('ok',true,'product_type','vip_product','title',product.title,'destination_url',product.destination_url);
 end if;
 raise exception 'Unsupported Cashi product type';
end; $$;

revoke all on function public.consume_vip_unlock(bigint,uuid) from public,anon,authenticated;
revoke all on function public.wallet_unlock_link(bigint,uuid,bigint,text) from public,anon,authenticated;
revoke all on function public.settle_unlock_cashi(text,bigint,jsonb) from public,anon,authenticated;
revoke all on function public.award_referral(bigint,bigint) from public,anon,authenticated;
revoke all on function public.claim_free_unlock(bigint,uuid) from public,anon,authenticated;
grant execute on function public.consume_vip_unlock(bigint,uuid) to service_role;
grant execute on function public.wallet_unlock_link(bigint,uuid,bigint,text) to service_role;
grant execute on function public.settle_unlock_cashi(text,bigint,jsonb) to service_role;
grant execute on function public.award_referral(bigint,bigint) to service_role;
grant execute on function public.claim_free_unlock(bigint,uuid) to service_role;

grant all privileges on public.wallet_transactions,public.unlock_orders,public.link_access_grants,public.referrals,public.link_share_clicks,public.link_task_progress to service_role;
grant usage,select on all sequences in schema public to service_role;
commit;
