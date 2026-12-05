-- Cashi settlement compatibility: accepts gross paid amount or net received
-- amount after gateway fee. Run once in Supabase SQL Editor after migration_v4.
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
 -- Cashi may report the amount received after its 0.7% gateway fee.
 -- Accept gross or net amount, bounded by the expected fee tolerance.
 if p_amount<p.base_amount-ceil(p.base_amount*0.007)-2
    or p_amount>p.base_amount+ceil(p.base_amount*0.007)+2 then
   return jsonb_build_object('ok',false,'mismatch',true,
     'expected_min',p.base_amount-ceil(p.base_amount*0.007)-2,
     'expected_max',p.base_amount+ceil(p.base_amount*0.007)+2,
     'received',p_amount);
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
 update public.payments set status='paid',paid_at=now(),
   total_amount=greatest(p_amount,p.base_amount),
   fee_amount=greatest(coalesce(fee_amount,0),greatest(0,p.base_amount-p_amount)),
   provider_payload=coalesce(provider_payload,'{}'::jsonb)||jsonb_build_object('settlement',coalesce(p_provider_payload,'{}'::jsonb))
   where id=p.id;
 return jsonb_build_object('ok',true,'product_type',p.product_type,'vip_until',v_end,
   'quota_added',v_quota,'seller_id',case when p.product_type='vip_group' then listing.seller_id else null end,
   'payout',case when p.product_type='vip_group' then payout else null end);
end; $$;

revoke all on function public.settle_cashi_payment(text,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.settle_cashi_payment(text,bigint,jsonb) to service_role;
