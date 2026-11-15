-- Sotto control-plane schema. Run in the Supabase SQL editor (or `supabase db push`).
-- Messages never touch Supabase: this only holds profiles and the friend graph.

create table if not exists public.profiles (
  id             uuid primary key references auth.users(id) on delete cascade,
  username       text not null unique check (username ~ '^[a-z0-9_]{3,24}$'),
  matrix_user_id text unique,
  avatar_url     text,
  created_at     timestamptz not null default now()
);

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
create index if not exists profiles_username_trgm on public.profiles (username text_pattern_ops);

alter table public.profiles    enable row level security;
alter table public.friendships enable row level security;

-- Profiles: any signed-in user can search/read; only the owner can create/update their own.
drop policy if exists "profiles are readable by signed-in users" on public.profiles;
create policy "profiles are readable by signed-in users"
  on public.profiles for select to authenticated using (true);

drop policy if exists "users insert own profile" on public.profiles;
create policy "users insert own profile"
  on public.profiles for insert to authenticated with check (auth.uid() = id);

drop policy if exists "users update own profile" on public.profiles;
create policy "users update own profile"
  on public.profiles for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);

-- matrix_user_id is written by the edge function (service role) only.
revoke update (matrix_user_id) on public.profiles from authenticated;

-- Friendships: visible to both sides; you can only send requests as yourself;
-- only the addressee can accept; either side can remove.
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

-- Realtime for friend requests.
alter publication supabase_realtime add table public.friendships;
