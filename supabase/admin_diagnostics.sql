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
