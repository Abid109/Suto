-- Sotto schema v2 (Supabase-only, client-side end-to-end encryption).
-- Safe to run more than once. Run the whole file in the Supabase SQL editor.
--
-- Supabase only ever stores: public keys, ciphertext, and an encrypted key backup.
-- Message text, voice audio and call signalling are encrypted on the phone first.

-- ───────────────────────── profiles & friends ─────────────────────────
create table if not exists public.profiles (
  id             uuid primary key references auth.users(id) on delete cascade,
  username       text not null unique check (username ~ '^[a-z0-9_]{3,24}$'),
  matrix_user_id text unique,          -- unused in v2, kept so v1 databases keep working
  avatar_url     text,
  created_at     timestamptz not null default now()
);
alter table public.profiles add column if not exists public_key jsonb;   -- ECDH P-256 public JWK

create table if not exists public.friendships (
  id          uuid primary key default gen_random_uuid(),
  requester   uuid not null references public.profiles(id) on delete cascade,
  addressee   uuid not null references public.profiles(id) on delete cascade,
  status      text not null default 'pending' check (status in ('pending', 'accepted', 'blocked')),
  created_at  timestamptz not null default now(),
  constraint friendships_not_self check (requester <> addressee),
  constraint friendships_unique_pair unique (requester, addressee)
);
create index if not exists friendships_addressee_idx on public.friendships (addressee);
create index if not exists profiles_username_idx on public.profiles (username text_pattern_ops);

alter table public.profiles    enable row level security;
alter table public.friendships enable row level security;

drop policy if exists "profiles are readable by signed-in users" on public.profiles;
create policy "profiles are readable by signed-in users"
  on public.profiles for select to authenticated using (true);
drop policy if exists "users insert own profile" on public.profiles;
create policy "users insert own profile"
  on public.profiles for insert to authenticated with check (auth.uid() = id);
drop policy if exists "users update own profile" on public.profiles;
create policy "users update own profile"
  on public.profiles for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);
revoke update (matrix_user_id) on public.profiles from authenticated;

drop policy if exists "friendships visible to participants" on public.friendships;
create policy "friendships visible to participants"
  on public.friendships for select to authenticated
  using (auth.uid() = requester or auth.uid() = addressee);
drop policy if exists "send friend request as self" on public.friendships;
create policy "send friend request as self"
  on public.friendships for insert to authenticated
  with check (auth.uid() = requester and status = 'pending');
drop policy if exists "addressee responds to request" on public.friendships;
create policy "addressee responds to request"
  on public.friendships for update to authenticated
  using (auth.uid() = addressee) with check (auth.uid() = addressee);
drop policy if exists "participants delete friendship" on public.friendships;
create policy "participants delete friendship"
  on public.friendships for delete to authenticated
  using (auth.uid() = requester or auth.uid() = addressee);

-- ───────────────────────── conversations (1:1) ─────────────────────────
-- user_a < user_b always, so each pair has exactly one conversation.
create table if not exists public.conversations (
  id         uuid primary key default gen_random_uuid(),
  user_a     uuid not null references public.profiles(id) on delete cascade,
  user_b     uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint conversations_ordered check (user_a < user_b),
  constraint conversations_unique unique (user_a, user_b)
);
create index if not exists conversations_user_b_idx on public.conversations (user_b);
alter table public.conversations enable row level security;

drop policy if exists "members read conversation" on public.conversations;
create policy "members read conversation"
  on public.conversations for select to authenticated
  using (auth.uid() in (user_a, user_b));

-- You can only open a conversation with an accepted friend.
drop policy if exists "friends create conversation" on public.conversations;
create policy "friends create conversation"
  on public.conversations for insert to authenticated
  with check (
    auth.uid() in (user_a, user_b)
    and exists (
      select 1 from public.friendships f
      where f.status = 'accepted'
        and ((f.requester = user_a and f.addressee = user_b) or (f.requester = user_b and f.addressee = user_a))
    )
  );

-- ───────────────────────── messages (ciphertext only) ─────────────────────────
create table if not exists public.messages (
  id              uuid primary key,                       -- chosen by the client so realtime echoes dedupe
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id       uuid not null references public.profiles(id) on delete cascade,
  ciphertext      text not null check (length(ciphertext) < 100000),
  iv              text not null check (length(iv) < 64),
  created_at      timestamptz not null default now(),
  read_at         timestamptz
);
create index if not exists messages_conv_created_idx on public.messages (conversation_id, created_at desc);
alter table public.messages enable row level security;

drop policy if exists "members read messages" on public.messages;
create policy "members read messages"
  on public.messages for select to authenticated
  using (exists (select 1 from public.conversations c where c.id = conversation_id and auth.uid() in (c.user_a, c.user_b)));

drop policy if exists "members send messages as self" on public.messages;
create policy "members send messages as self"
  on public.messages for insert to authenticated
  with check (
    sender_id = auth.uid()
    and exists (select 1 from public.conversations c where c.id = conversation_id and auth.uid() in (c.user_a, c.user_b))
  );

-- The recipient (not the sender) may mark a message read, and may change nothing else.
drop policy if exists "recipient marks read" on public.messages;
create policy "recipient marks read"
  on public.messages for update to authenticated
  using (sender_id <> auth.uid() and exists (select 1 from public.conversations c where c.id = conversation_id and auth.uid() in (c.user_a, c.user_b)))
  with check (sender_id <> auth.uid());
revoke update on public.messages from authenticated;
grant update (read_at) on public.messages to authenticated;

-- ───────────────────────── encrypted key backup ─────────────────────────
create table if not exists public.key_backups (
  user_id    uuid primary key references public.profiles(id) on delete cascade,
  blob       jsonb not null,      -- private key encrypted with a passphrase only the user knows
  updated_at timestamptz not null default now()
);
alter table public.key_backups enable row level security;
drop policy if exists "own backup select" on public.key_backups;
create policy "own backup select" on public.key_backups for select to authenticated using (auth.uid() = user_id);
drop policy if exists "own backup insert" on public.key_backups;
create policy "own backup insert" on public.key_backups for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists "own backup update" on public.key_backups;
create policy "own backup update" on public.key_backups for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "own backup delete" on public.key_backups;
create policy "own backup delete" on public.key_backups for delete to authenticated using (auth.uid() = user_id);

-- ───────────────────────── call signalling (encrypted) ─────────────────────────
create table if not exists public.call_signals (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  from_user       uuid not null references public.profiles(id) on delete cascade,
  to_user         uuid not null references public.profiles(id) on delete cascade,
  kind            text not null check (kind in ('offer', 'answer', 'ice', 'hangup', 'reject')),
  ciphertext      text not null check (length(ciphertext) < 100000),
  iv              text not null,
  created_at      timestamptz not null default now()
);
create index if not exists call_signals_to_idx on public.call_signals (to_user, created_at desc);
alter table public.call_signals enable row level security;

drop policy if exists "signals visible to both sides" on public.call_signals;
create policy "signals visible to both sides"
  on public.call_signals for select to authenticated
  using (auth.uid() in (from_user, to_user));
drop policy if exists "send signal as self" on public.call_signals;
create policy "send signal as self"
  on public.call_signals for insert to authenticated
  with check (
    from_user = auth.uid()
    and exists (
      select 1 from public.conversations c
      where c.id = conversation_id and auth.uid() in (c.user_a, c.user_b) and to_user in (c.user_a, c.user_b) and to_user <> auth.uid()
    )
  );
drop policy if exists "delete own signals" on public.call_signals;
create policy "delete own signals"
  on public.call_signals for delete to authenticated
  using (auth.uid() in (from_user, to_user));

-- ───────────────────────── voice-note storage (encrypted files) ─────────────────────────
insert into storage.buckets (id, name, public, file_size_limit)
values ('voice', 'voice', false, 10485760)
on conflict (id) do update set public = false, file_size_limit = 10485760;

-- Files live at  <conversation_id>/<file id>  and only conversation members can touch them.
drop policy if exists "voice read by members" on storage.objects;
create policy "voice read by members"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'voice'
    and exists (select 1 from public.conversations c
                where c.id::text = (storage.foldername(name))[1] and auth.uid() in (c.user_a, c.user_b))
  );
drop policy if exists "voice upload by members" on storage.objects;
create policy "voice upload by members"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'voice'
    and exists (select 1 from public.conversations c
                where c.id::text = (storage.foldername(name))[1] and auth.uid() in (c.user_a, c.user_b))
  );

-- ───────────────────────── realtime ─────────────────────────
do $$
declare t text;
begin
  foreach t in array array['friendships', 'conversations', 'messages', 'call_signals'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;
