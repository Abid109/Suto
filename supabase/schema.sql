-- Run once in Supabase: SQL editor > paste > Run.
create table if not exists push_tokens (
  user_id text primary key,
  token text not null,
  pub jsonb not null,            -- the phone's ECDSA public key; later updates must be signed by it
  updated_at timestamptz not null default now(),
  last_push_at timestamptz
);
alter table push_tokens enable row level security;  -- no policies: only the edge function (service role) can touch it
