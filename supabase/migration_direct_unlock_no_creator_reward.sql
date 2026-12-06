-- Direct unlock payments do not generate any balance or reward for link owners.
-- Link owners earn money only from approved VIP Group sales.
begin;

create or replace function public.settle_unlock_cashi(
  p_order_id text,
  p_amount bigint,
  p_provider_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.unlock_orders%rowtype;
  l public.links%rowtype;
  v_tolerance bigint;
begin
  select * into o
  from public.unlock_orders
  where order_id = p_order_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'not_found', true);
  end if;

  if o.status = 'paid' then
    return jsonb_build_object(
      'ok', true, 'already', true,
      'telegram_id', o.telegram_id, 'link_id', o.link_id
    );
  end if;

  if o.status <> 'pending' then
    return jsonb_build_object('ok', false, 'status', o.status);
  end if;

  -- Accept gross amount or net settlement after the documented 0.7% fee,
  -- with a small rounding tolerance. Never accept a materially different sum.
  v_tolerance := ceil(o.amount * 0.007)::bigint + 2;
  if p_amount < o.amount - v_tolerance
     or p_amount > o.amount + v_tolerance then
    return jsonb_build_object(
      'ok', false, 'mismatch', true,
      'expected_min', o.amount - v_tolerance,
      'expected_max', o.amount + v_tolerance,
      'expected', o.amount,
      'received', p_amount
    );
  end if;

  select * into l from public.links where id = o.link_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'link_not_found');
  end if;

  update public.unlock_orders
  set status = 'paid',
      paid_at = now(),
      provider_payload = coalesce(p_provider_payload, '{}'::jsonb)
  where id = o.id;

  insert into public.link_access_grants(
    telegram_id, link_id, unlock_method, paid_amount
  )
  values(o.telegram_id, o.link_id, 'cashi', p_amount)
  on conflict(telegram_id, link_id) do nothing;

  return jsonb_build_object(
    'ok', true,
    'telegram_id', o.telegram_id,
    'link_id', o.link_id,
    'expected_amount', o.amount,
    'received_amount', p_amount
  );
end;
$$;


create or replace function public.wallet_unlock_link(p_telegram_id bigint,p_link_id uuid,p_amount bigint,p_order_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare l public.links%rowtype; m public.members%rowtype; existing public.link_access_grants%rowtype; owner_balance bigint;
begin
  select * into l from public.links where id=p_link_id and is_active=true for share;
  if not found then return jsonb_build_object('ok',false,'reason','link_not_found'); end if;

  select * into existing from public.link_access_grants where telegram_id=p_telegram_id and link_id=p_link_id;
  if found then
    select wallet_balance into owner_balance from public.members where telegram_id=p_telegram_id;
    return jsonb_build_object('ok',true,'already_unlocked',true,'balance',owner_balance);
  end if;

  select * into m from public.members where telegram_id=p_telegram_id for update;
  if not found then return jsonb_build_object('ok',false,'reason','member_not_found'); end if;

  select * into existing from public.link_access_grants where telegram_id=p_telegram_id and link_id=p_link_id;
  if found then
    return jsonb_build_object('ok',true,'already_unlocked',true,'balance',m.wallet_balance);
  end if;

  if m.wallet_balance<p_amount then
    return jsonb_build_object('ok',false,'reason','insufficient_balance','balance',m.wallet_balance);
  end if;

  update public.members set wallet_balance=wallet_balance-p_amount where telegram_id=p_telegram_id;
  insert into public.wallet_transactions(telegram_id,amount,transaction_type,reference_id,description)
    values(p_telegram_id,-p_amount,'unlock_debit',p_order_id,'Pembukaan link: '||l.title);

  insert into public.unlock_orders(order_id,telegram_id,owner_id,link_id,amount,payment_method,status,paid_at)
    values(p_order_id,p_telegram_id,l.owner_id,l.id,p_amount,'wallet','paid',now());

  insert into public.link_access_grants(telegram_id,link_id,unlock_method,paid_amount)
    values(p_telegram_id,p_link_id,'wallet',p_amount)
    on conflict(telegram_id,link_id) do nothing;

  -- Intentionally no creator_reward or seller balance credit for direct link unlock.
  select wallet_balance into owner_balance from public.members where telegram_id=p_telegram_id;
  return jsonb_build_object('ok',true,'balance',owner_balance,'creator_reward',0);
end; $$;

commit;
