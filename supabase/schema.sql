-- Run once in Supabase: SQL editor > paste > Run.
create table if not exists push_tokens (
  user_id text primary key,
  token text not null,
  pub jsonb not null,            -- the phone's ECDSA public key; later updates must be signed by it
  updated_at timestamptz not null default now(),
  last_push_at timestamptz
);
alter table push_tokens enable row level security;  -- no policies: only the edge function (service role) can touch it

-- Web Push (VAPID) subscriptions for browser, PWA, and iOS Home Screen installs.
create table if not exists web_push_subs (
  endpoint text primary key,
  user_id text not null,
  p256dh text not null,
  auth text not null,
  pub jsonb not null,            -- the account's ECDSA public key; updates/deletes must be signed by it
  updated_at timestamptz not null default now(),
  last_push_at timestamptz
);
create index if not exists web_push_subs_user_id_idx on web_push_subs (user_id);
alter table web_push_subs enable row level security;
