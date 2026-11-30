-- Notslyww bot feature update: social tasks, pinned dashboard and watermark settings
alter table public.links
  add column if not exists required_socials jsonb not null default '[]'::jsonb;

create table if not exists public.dashboard_pins (
  chat_id bigint primary key,
  message_id bigint not null,
  updated_at timestamptz not null default now()
);
alter table public.dashboard_pins enable row level security;

insert into public.bot_settings(key,value) values
 ('pin_text',to_jsonb('📣 Join saluran resmi bot'::text)),
 ('pin_telegram_url',to_jsonb(''::text)),
 ('pin_website_url',to_jsonb(''::text)),
 ('watermark_text',to_jsonb(''::text)),
 ('watermark_url',to_jsonb(''::text))
on conflict(key) do nothing;

grant select,insert,update,delete on public.links,public.bot_settings,public.dashboard_pins to service_role;
