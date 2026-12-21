-- =============================================================================
-- Iron Meridian — multiplayer step 16: alliance groups, friends, new eras
--
-- Run AFTER docs/supabase-multiplayer.sql, -11b.sql and -14.sql. Paste the
-- whole file into Supabase → SQL Editor → New query → Run. Safe to run again:
-- it adds what's missing and replaces functions and policies.
--
-- What it adds
--   • the six step-16 eras for multiplayer games (323 BC, 1000, 1279, 1492,
--     1800, 1880)
--   • alliance groups per game (coalitions): a name, a member limit, open (anyone
--     in the game may join, or press "join a random alliance") or closed (by
--     invitation from a member). The tick makes the members allied with each
--     other; leaving ends exactly those alliances. One group per player per game.
--   • friends (friendships): request by display name, accept or decline,
--     remove. Global, not per game: you see which games your friends are in
--     and can join them. Being friends is not a treaty: your alliance mates can
--     still attack a friend. game_friends() tags friends' nations in a game.
-- Players only ever change these tables through the functions below
-- (row-level security: read-only for them; the tick reads with the service role).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Limits (edit here, then run this file again).
-- -----------------------------------------------------------------------------
alter table private.mp_limits add column if not exists coalition_max_members int not null default 8;
alter table private.mp_limits add column if not exists friends_max int not null default 100;
alter table private.mp_limits add column if not exists friend_requests_per_day int not null default 30;

-- -----------------------------------------------------------------------------
-- Eras
-- -----------------------------------------------------------------------------
alter table public.games drop constraint if exists games_era_check;
alter table public.games add constraint games_era_check check (era in (
  'alexander', 'rome', 'viking', 'medieval', 'mongol', 'discovery', 'napoleon', 'empires',
  'ww1', 'ww2', 'coldwar', 'modern', 'fictional'));

-- -----------------------------------------------------------------------------
-- Tables
-- -----------------------------------------------------------------------------
create table if not exists public.coalitions (
  id           uuid primary key default gen_random_uuid(),
  game_id      uuid not null references public.games (id) on delete cascade,
  name         text not null check (char_length(btrim(name)) between 1 and 30),
  max_members  int not null check (max_members between 2 and 20),
  open         boolean not null default true,
  created_by   uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at   timestamptz not null default now()
);
create unique index if not exists coalitions_name on public.coalitions (game_id, lower(btrim(name)));
comment on table public.coalitions is 'Alliance groups in a multiplayer game: members are allied (applied by the tick).';

create table if not exists public.coalition_members (
  coalition_id uuid not null references public.coalitions (id) on delete cascade,
  game_id      uuid not null references public.games (id) on delete cascade,
  user_id      uuid not null references auth.users (id) on delete cascade,
  nation_id    int not null,
  joined_at    timestamptz not null default now(),
  primary key (game_id, user_id)
);
create index if not exists coalition_members_by_group on public.coalition_members (coalition_id);
comment on table public.coalition_members is 'Who is in which alliance group (one per player per game).';

create table if not exists public.coalition_invites (
  coalition_id uuid not null references public.coalitions (id) on delete cascade,
  user_id      uuid not null references auth.users (id) on delete cascade,
  invited_by   uuid not null references auth.users (id) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (coalition_id, user_id)
);

create table if not exists public.friendships (
  requester    uuid not null references auth.users (id) on delete cascade,
  addressee    uuid not null references auth.users (id) on delete cascade,
  status       text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at   timestamptz not null default now(),
  accepted_at  timestamptz,
  primary key (requester, addressee),
  check (requester <> addressee)
);
create index if not exists friendships_addressee on public.friendships (addressee);
comment on table public.friendships is 'Friends between players (global, not a treaty).';

-- -----------------------------------------------------------------------------
-- Row-level security: read your own; all writes go through the functions.
-- -----------------------------------------------------------------------------
alter table public.coalitions enable row level security;
alter table public.coalition_members enable row level security;
alter table public.coalition_invites enable row level security;
alter table public.friendships enable row level security;
revoke all on public.coalitions, public.coalition_members, public.coalition_invites, public.friendships from anon, authenticated;
grant select on public.coalitions, public.coalition_members, public.coalition_invites, public.friendships to authenticated;
grant all on public.coalitions, public.coalition_members, public.coalition_invites, public.friendships to service_role;

drop policy if exists "players read their games' alliances" on public.coalitions;
create policy "players read their games' alliances" on public.coalitions for select to authenticated using (public.in_game(game_id));
drop policy if exists "players read their games' alliance members" on public.coalition_members;
create policy "players read their games' alliance members" on public.coalition_members for select to authenticated using (public.in_game(game_id));
drop policy if exists "invitees read their invitations" on public.coalition_invites;
create policy "invitees read their invitations" on public.coalition_invites for select to authenticated using (user_id = auth.uid() or invited_by = auth.uid());
drop policy if exists "both sides read a friendship" on public.friendships;
create policy "both sides read a friendship" on public.friendships for select to authenticated using (requester = auth.uid() or addressee = auth.uid());

-- -----------------------------------------------------------------------------
-- Alliance groups
-- -----------------------------------------------------------------------------

-- The caller's seat in a game that is still being played, or an error.
create or replace function private.alliance_seat(g uuid)
returns int
language plpgsql
stable
security definer
set search_path = ''
as $$
declare n int; st text;
begin
  select status into st from public.games where id = g;
  if st is null then raise exception 'No such game.'; end if;
  if st = 'finished' then raise exception 'This game is over.'; end if;
  select nation_id into n from public.game_players where game_id = g and user_id = auth.uid();
  if n is null then raise exception 'You are not a player in this game.'; end if;
  return n;
end $$;
revoke all on function private.alliance_seat(uuid) from public, anon, authenticated;

create or replace function public.create_coalition(g uuid, cname text, max_members int default null, is_open boolean default true)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare n int; cap int; c uuid; nm text := btrim(coalesce(cname, ''));
begin
  n := private.alliance_seat(g);
  if exists (select 1 from public.coalition_members where game_id = g and user_id = auth.uid()) then
    raise exception 'You are already in an alliance in this game: leave it first.';
  end if;
  if char_length(nm) not between 1 and 30 then raise exception 'Give the alliance a name of 1 to 30 characters.'; end if;
  if exists (select 1 from public.coalitions where game_id = g and lower(btrim(name)) = lower(nm)) then
    raise exception 'An alliance with that name already exists in this game.';
  end if;
  select coalition_max_members into cap from private.mp_limits where id = 1;
  insert into public.coalitions (game_id, name, max_members, open, created_by)
  values (g, nm, greatest(2, least(coalesce(max_members, cap), cap)), coalesce(is_open, true), auth.uid())
  returning id into c;
  insert into public.coalition_members (coalition_id, game_id, user_id, nation_id) values (c, g, auth.uid(), n);
  return c;
end $$;

create or replace function public.join_coalition(c uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare co public.coalitions%rowtype; n int;
begin
  select * into co from public.coalitions where id = c for update;
  if co.id is null then raise exception 'No such alliance.'; end if;
  n := private.alliance_seat(co.game_id);
  if exists (select 1 from public.coalition_members where game_id = co.game_id and user_id = auth.uid()) then
    raise exception 'You are already in an alliance in this game: leave it first.';
  end if;
  if not co.open and not exists (select 1 from public.coalition_invites where coalition_id = c and user_id = auth.uid()) then
    raise exception 'This alliance is invitation only.';
  end if;
  if (select count(*) from public.coalition_members where coalition_id = c) >= co.max_members then
    raise exception 'This alliance is full (% members).', co.max_members;
  end if;
  insert into public.coalition_members (coalition_id, game_id, user_id, nation_id) values (c, co.game_id, auth.uid(), n);
  delete from public.coalition_invites where coalition_id = c and user_id = auth.uid();
end $$;

-- Join any open alliance with room, chosen at random: play with people you don't know.
create or replace function public.join_random_coalition(g uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare c uuid;
begin
  perform private.alliance_seat(g);
  if exists (select 1 from public.coalition_members where game_id = g and user_id = auth.uid()) then
    raise exception 'You are already in an alliance in this game: leave it first.';
  end if;
  select co.id into c from public.coalitions co
  where co.game_id = g and co.open
    and (select count(*) from public.coalition_members m where m.coalition_id = co.id) < co.max_members
  order by random() limit 1;
  if c is null then raise exception 'No open alliance has room in this game: create one.'; end if;
  perform public.join_coalition(c);
  return c;
end $$;

create or replace function public.leave_coalition(g uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare c uuid;
begin
  delete from public.coalition_members where game_id = g and user_id = auth.uid() returning coalition_id into c;
  if c is null then raise exception 'You are not in an alliance in this game.'; end if;
  delete from public.coalitions co where co.id = c and not exists (select 1 from public.coalition_members m where m.coalition_id = c);
end $$;

-- A member invites another player of the same game (needed for closed alliances).
create or replace function public.invite_to_coalition(c uuid, nation int)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare co public.coalitions%rowtype; target uuid;
begin
  select * into co from public.coalitions where id = c;
  if co.id is null then raise exception 'No such alliance.'; end if;
  perform private.alliance_seat(co.game_id);
  if not exists (select 1 from public.coalition_members where coalition_id = c and user_id = auth.uid()) then
    raise exception 'Only members can invite.';
  end if;
  select user_id into target from public.game_players where game_id = co.game_id and nation_id = nation;
  if target is null then raise exception 'They are not a player in this game.'; end if;
  if exists (select 1 from public.coalition_members where coalition_id = c and user_id = target) then
    raise exception 'They are already in this alliance.';
  end if;
  insert into public.coalition_invites (coalition_id, user_id, invited_by) values (c, target, auth.uid())
  on conflict (coalition_id, user_id) do nothing;
end $$;

-- The alliances of a game, for its players: members as nation ids, and whether
-- the caller is in it or invited to it.
create or replace function public.game_coalitions(g uuid)
returns table (id uuid, name text, max_members int, open boolean, nations int[], mine boolean, invited boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select co.id, co.name, co.max_members, co.open,
         coalesce((select array_agg(m.nation_id order by m.nation_id) from public.coalition_members m where m.coalition_id = co.id), '{}'),
         exists (select 1 from public.coalition_members m where m.coalition_id = co.id and m.user_id = auth.uid()),
         exists (select 1 from public.coalition_invites i where i.coalition_id = co.id and i.user_id = auth.uid())
  from public.coalitions co
  where co.game_id = g and public.in_game(g)
  order by co.created_at;
$$;

-- A player who leaves the game leaves its alliance too (empty alliances go).
create or replace function private.coalition_on_seat_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.coalition_members where game_id = old.game_id and user_id = old.user_id;
  delete from public.coalition_invites i using public.coalitions co where co.id = i.coalition_id and co.game_id = old.game_id and i.user_id = old.user_id;
  delete from public.coalitions co where co.game_id = old.game_id and not exists (select 1 from public.coalition_members m where m.coalition_id = co.id);
  return old;
end $$;
revoke all on function private.coalition_on_seat_delete() from public, anon, authenticated;
drop trigger if exists coalition_on_seat_delete on public.game_players;
create trigger coalition_on_seat_delete after delete on public.game_players
  for each row execute function private.coalition_on_seat_delete();

-- -----------------------------------------------------------------------------
-- Friends
-- -----------------------------------------------------------------------------

-- Ask a player by display name; if they already asked you, you are friends now.
create or replace function public.friend_request(fname text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare other uuid; hits int; l private.mp_limits%rowtype;
begin
  if not public.is_approved() then raise exception 'Only approved beta testers can add friends.'; end if;
  select * into l from private.mp_limits where id = 1;
  select count(*), min(user_id::text)::uuid into hits, other from public.beta_users
  where status = 'approved' and lower(btrim(display_name)) = lower(btrim(coalesce(fname, '')));
  if hits = 0 then raise exception 'No player with that name.'; end if;
  if hits > 1 then raise exception 'Several players share that name: ask them to change theirs.'; end if;
  if other = auth.uid() then raise exception 'That is you.'; end if;
  if exists (select 1 from public.friendships where (requester = auth.uid() and addressee = other) or (requester = other and addressee = auth.uid() and status = 'accepted')) then
    raise exception 'Already asked or already friends.';
  end if;
  if exists (select 1 from public.friendships where requester = other and addressee = auth.uid()) then
    update public.friendships set status = 'accepted', accepted_at = now() where requester = other and addressee = auth.uid();
    return 'accepted';
  end if;
  if (select count(*) from public.friendships where requester = auth.uid() or addressee = auth.uid()) >= l.friends_max then
    raise exception 'You have reached the friends limit (%).', l.friends_max;
  end if;
  if (select count(*) from public.friendships where requester = auth.uid() and created_at > now() - interval '1 day') >= l.friend_requests_per_day then
    raise exception 'Too many friend requests today.';
  end if;
  insert into public.friendships (requester, addressee) values (auth.uid(), other);
  return 'requested';
end $$;

create or replace function public.friend_answer(other uuid, accept boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.friendships where requester = other and addressee = auth.uid() and status = 'pending') then
    raise exception 'No such friend request.';
  end if;
  if accept then
    update public.friendships set status = 'accepted', accepted_at = now() where requester = other and addressee = auth.uid();
  else
    delete from public.friendships where requester = other and addressee = auth.uid();
  end if;
end $$;

create or replace function public.unfriend(other uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.friendships where (requester = auth.uid() and addressee = other) or (requester = other and addressee = auth.uid());
$$;

-- Your friends and requests, with the games your friends are in (to join them).
create or replace function public.my_friends()
returns table (user_id uuid, name text, status text, games jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  select o.id, coalesce(nullif(btrim(b.display_name), ''), 'Player'),
         case when f.status = 'accepted' then 'friend' when f.requester = auth.uid() then 'outgoing' else 'incoming' end,
         case when f.status = 'accepted' then coalesce((
           select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'era', g.era, 'status', g.status, 'nation_id', p.nation_id) order by g.created_at desc)
           from public.game_players p join public.games g on g.id = p.game_id
           where p.user_id = o.id and g.status in ('open', 'running', 'paused')), '[]'::jsonb)
         else '[]'::jsonb end
  from public.friendships f
  cross join lateral (select case when f.requester = auth.uid() then f.addressee else f.requester end as id) o
  left join public.beta_users b on b.user_id = o.id
  where f.requester = auth.uid() or f.addressee = auth.uid()
  order by 3, 2;
$$;

-- Nations in a game played by your friends (a tag in diplomacy; no treaty).
create or replace function public.game_friends(g uuid)
returns table (nation_id int)
language sql
stable
security definer
set search_path = ''
as $$
  select p.nation_id from public.game_players p
  join public.friendships f on f.status = 'accepted'
   and ((f.requester = auth.uid() and f.addressee = p.user_id) or (f.addressee = auth.uid() and f.requester = p.user_id))
  where p.game_id = g and public.in_game(g)
  order by 1;
$$;

-- -----------------------------------------------------------------------------
-- Who may call what
-- -----------------------------------------------------------------------------
revoke all on function public.create_coalition(uuid, text, int, boolean) from public, anon;
revoke all on function public.join_coalition(uuid) from public, anon;
revoke all on function public.join_random_coalition(uuid) from public, anon;
revoke all on function public.leave_coalition(uuid) from public, anon;
revoke all on function public.invite_to_coalition(uuid, int) from public, anon;
revoke all on function public.game_coalitions(uuid) from public, anon;
revoke all on function public.friend_request(text) from public, anon;
revoke all on function public.friend_answer(uuid, boolean) from public, anon;
revoke all on function public.unfriend(uuid) from public, anon;
revoke all on function public.my_friends() from public, anon;
revoke all on function public.game_friends(uuid) from public, anon;
grant execute on function public.create_coalition(uuid, text, int, boolean) to authenticated;
grant execute on function public.join_coalition(uuid) to authenticated;
grant execute on function public.join_random_coalition(uuid) to authenticated;
grant execute on function public.leave_coalition(uuid) to authenticated;
grant execute on function public.invite_to_coalition(uuid, int) to authenticated;
grant execute on function public.game_coalitions(uuid) to authenticated;
grant execute on function public.friend_request(text) to authenticated;
grant execute on function public.friend_answer(uuid, boolean) to authenticated;
grant execute on function public.unfriend(uuid) to authenticated;
grant execute on function public.my_friends() to authenticated;
grant execute on function public.game_friends(uuid) to authenticated;
