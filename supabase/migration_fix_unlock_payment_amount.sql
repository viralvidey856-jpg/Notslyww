-- Fix direct Auto Link (UNL-...) settlement when Cashi reports the net
-- amount after its 0.7% gateway fee instead of the gross buyer payment.
-- Run this migration in Supabase SQL Editor.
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

revoke all on function public.settle_unlock_cashi(text, bigint, jsonb)
  from public, anon, authenticated;
grant execute on function public.settle_unlock_cashi(text, bigint, jsonb)
  to service_role;

commit;
