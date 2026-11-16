-- =============================================================================
-- Iron Meridian — multiplayer step 14: chat, diplomacy between players, alerts
--
-- Run AFTER docs/supabase-multiplayer.sql and docs/supabase-multiplayer-11b.sql.
-- Paste the whole file into Supabase → SQL Editor → New query → Run. Safe to
-- run again: it adds what's missing and replaces functions and policies.
--
-- What it adds
--   • chat per game (game_chat): a global channel for everyone in the game,
--     private 1-on-1 messages between players, and an allies channel for the
--     players allied with you. Players read only messages addressed to them
--     (row-level security), delivered by Realtime. Messages go through
--     send_chat(): length cap, rate limit, mute, optional profanity filter
--   • mute_player(): the game's creator or an owner mutes a player in that game
--   • game_roster(): who plays which nation (display names only)
--   • game settings: chat_filter (off by default), proposal_hours (how long a
--     proposal between players waits for an answer, default 24)
--   • game_events: what happened to each player (written by the tick) for the
--     "while you were away" summary; read_events_to marks what was seen
--   • push_subscriptions: optional browser push (Web Push) per device, and the
--     public VAPID key (push_public_key()); the private key is a function secret
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Limits (edit here, then run this file again).
-- -----------------------------------------------------------------------------
alter table private.mp_limits add column if not exists chat_max_length int not null default 500;
alter table private.mp_limits add column if not exists chat_per_10s int not null default 5;
alter table private.mp_limits add column if not exists chat_per_minute int not null default 20;
alter table private.mp_limits add column if not exists chat_keep_days int not null default 30;
alter table private.mp_limits add column if not exists events_keep_days int not null default 30;

-- -----------------------------------------------------------------------------
-- Columns
-- -----------------------------------------------------------------------------
alter table public.games add column if not exists chat_filter boolean not null default false;
alter table public.games add column if not exists proposal_hours int not null default 24;
alter table public.games add column if not exists alliances jsonb not null default '[]'::jsonb; -- [[a, b], …], written by the tick
do $$ begin
  alter table public.games add constraint games_proposal_hours_check check (proposal_hours between 1 and 168);
exception when duplicate_object then null; end $$;

alter table public.game_players add column if not exists chat_muted boolean not null default false;
alter table public.game_players add column if not exists read_events_to bigint not null default 0;
alter table public.game_players add column if not exists push_at timestamptz; -- last push sent (at most one per 30 min)

-- Creators change these settings on their game (the 11A policy: creator or owner).
grant update (name, status, max_players, minutes_per_day, inactive_days, auto_start, chat_filter, proposal_hours) on public.games to authenticated;
-- Players mark themselves seen and what they've read. Not chat_muted: that's mute_player().
grant update (last_seen, read_events_to) on public.game_players to authenticated;

-- -----------------------------------------------------------------------------
-- Who plays: display names, no emails.
-- -----------------------------------------------------------------------------
create or replace function public.game_roster(g uuid)
returns table (nation_id int, name text, me boolean, creator boolean, muted boolean, ai_controlled boolean, last_seen timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select p.nation_id, coalesce(nullif(btrim(b.display_name), ''), 'Player'),
         p.user_id = auth.uid(), p.user_id = gm.created_by, p.chat_muted, p.ai_controlled, p.last_seen
  from public.game_players p
  join public.games gm on gm.id = p.game_id
  left join public.beta_users b on b.user_id = p.user_id
  where p.game_id = g
    and (exists (select 1 from public.game_players q where q.game_id = g and q.user_id = auth.uid()) or public.is_owner())
  order by p.nation_id;
$$;
revoke all on function public.game_roster(uuid) from public, anon;
grant execute on function public.game_roster(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- Chat
-- -----------------------------------------------------------------------------
create table if not exists public.game_chat (
  id          bigint generated always as identity primary key,
  game_id     uuid not null references public.games (id) on delete cascade,
  channel     text not null check (channel in ('global', 'allies', 'dm')),
  sender      uuid not null,
  nation_id   int not null,            -- the sender's nation
  recipients  int[],                   -- nations that may read it (null: everyone in the game)
  body        text not null check (char_length(body) between 1 and 2000),
  created_at  timestamptz not null default now()
);
create index if not exists game_chat_game_id on public.game_chat (game_id, id);
create index if not exists game_chat_sender on public.game_chat (sender, created_at);
comment on table public.game_chat is 'In-game chat. Written only by send_chat(); players read messages addressed to them.';

-- The optional profanity filter (same words as js/chat-filter.js).
create or replace function private.clean_chat(t text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  words text[] := array['fuck', 'motherfucker', 'shit', 'bullshit', 'cunt', 'bitch', 'bastard', 'asshole', 'arsehole', 'dick', 'cock',
    'pussy', 'wanker', 'twat', 'slut', 'whore', 'prick', 'jackass', 'dumbass', 'douche', 'faggot', 'fag', 'nigger',
    'nigga', 'retard', 'kike', 'spic', 'chink', 'tranny', 'dyke'];
  w text;
begin
  -- Longest first, so "motherfucker" is masked whole, not as "mother****er".
  foreach w in array (select array_agg(x order by length(x) desc) from unnest(words) x) loop
    t := regexp_replace(t, '\m' || w || '(s|es|ed|ing|er|ers|y)?\M', repeat('*', length(w)) || '\1', 'gi');
  end loop;
  return t;
end;
$$;
revoke all on function private.clean_chat(text) from public, anon, authenticated;

-- Send a message. ch: 'global' | 'allies' | 'dm' (to_nation: the player you write to).
create or replace function public.send_chat(g uuid, ch text, msg text, to_nation int default null)
returns table (id bigint, created_at timestamptz, body text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  l private.mp_limits%rowtype;
  me public.game_players%rowtype;
  gm public.games%rowtype;
  rcpt int[];
  txt text := btrim(coalesce(msg, ''));
  n int;
begin
  select * into l from private.mp_limits where private.mp_limits.id = 1;
  select * into gm from public.games where public.games.id = g;
  select * into me from public.game_players p where p.game_id = g and p.user_id = auth.uid();
  if gm.id is null or me.user_id is null then raise exception 'You are not a player in this game.'; end if;
  if me.chat_muted then raise exception 'You are muted in this game.'; end if;
  if txt = '' then raise exception 'Write something first.'; end if;
  if char_length(txt) > l.chat_max_length then raise exception 'Messages are at most % characters.', l.chat_max_length; end if;
  select count(*) into n from public.game_chat c where c.sender = auth.uid() and c.created_at > now() - interval '10 seconds';
  if n >= l.chat_per_10s then raise exception 'Slow down: at most % messages in 10 seconds.', l.chat_per_10s; end if;
  select count(*) into n from public.game_chat c where c.sender = auth.uid() and c.created_at > now() - interval '1 minute';
  if n >= l.chat_per_minute then raise exception 'Slow down: at most % messages a minute.', l.chat_per_minute; end if;

  if ch = 'global' then
    rcpt := null;
  elsif ch = 'dm' then
    if to_nation is null or to_nation = me.nation_id
       or not exists (select 1 from public.game_players p where p.game_id = g and p.nation_id = to_nation) then
      raise exception 'They are not a player in this game.';
    end if;
    rcpt := array[me.nation_id, to_nation];
  elsif ch = 'allies' then
    -- Players allied with you right now (the tick keeps games.alliances current).
    select array_agg(distinct x) into rcpt from (
      select me.nation_id as x
      union all
      select (case when (a ->> 0)::int = me.nation_id then (a ->> 1)::int else (a ->> 0)::int end)
      from jsonb_array_elements(gm.alliances) a
      where (a ->> 0)::int = me.nation_id or (a ->> 1)::int = me.nation_id
    ) s where s.x = me.nation_id or exists (select 1 from public.game_players p where p.game_id = g and p.nation_id = s.x);
    if coalesce(cardinality(rcpt), 0) < 2 then raise exception 'You have no allies among the players.'; end if;
  else
    raise exception 'Unknown channel.';
  end if;

  if gm.chat_filter then txt := private.clean_chat(txt); end if;
  -- Old messages go (chat_keep_days).
  delete from public.game_chat c where c.game_id = g and c.created_at < now() - make_interval(days => l.chat_keep_days);
  return query insert into public.game_chat as c (game_id, channel, sender, nation_id, recipients, body)
    values (g, ch, auth.uid(), me.nation_id, rcpt, txt)
    returning c.id, c.created_at, c.body;
end;
$$;
revoke all on function public.send_chat(uuid, text, text, int) from public, anon;
grant execute on function public.send_chat(uuid, text, text, int) to authenticated;

-- Mute or unmute a player in a game: its creator, or an owner.
create or replace function public.mute_player(g uuid, nation int, mute boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (public.is_owner() or exists (select 1 from public.games gm where gm.id = g and gm.created_by = auth.uid())) then
    raise exception 'Only the game''s creator can mute players.';
  end if;
  update public.game_players p set chat_muted = mute where p.game_id = g and p.nation_id = nation;
  if not found then raise exception 'No such player in this game.'; end if;
end;
$$;
revoke all on function public.mute_player(uuid, int, boolean) from public, anon;
grant execute on function public.mute_player(uuid, int, boolean) to authenticated;

revoke all on public.game_chat from public, anon, authenticated;
grant select on public.game_chat to authenticated;
alter table public.game_chat enable row level security;
drop policy if exists "players read the chat addressed to them" on public.game_chat;
create policy "players read the chat addressed to them" on public.game_chat for select to authenticated
  using (exists (select 1 from public.game_players p
                 where p.game_id = game_chat.game_id and p.user_id = (select auth.uid())
                   and (game_chat.channel = 'global' or p.nation_id = any (game_chat.recipients))));

-- -----------------------------------------------------------------------------
-- Event log (written by the tick, js/game-events.js)
-- -----------------------------------------------------------------------------
create table if not exists public.game_events (
  id          bigint generated always as identity primary key,
  game_id     uuid not null references public.games (id) on delete cascade,
  nation_id   int not null,
  tick        bigint not null default 0,
  kind        text not null,       -- war, attacked, battle, lost, gained, peace, treaty, proposal, answer, expired, ended
  text        text not null,
  data        jsonb not null default '{}'::jsonb,
  game_time   bigint,
  created_at  timestamptz not null default now()
);
create index if not exists game_events_player on public.game_events (game_id, nation_id, id);
create index if not exists game_events_created on public.game_events (game_id, created_at);
comment on table public.game_events is 'What happened to each player (the "while you were away" summary), written by the tick.';

revoke all on public.game_events from public, anon, authenticated;
grant select on public.game_events to authenticated;
alter table public.game_events enable row level security;
drop policy if exists "players read their own events" on public.game_events;
create policy "players read their own events" on public.game_events for select to authenticated
  using (exists (select 1 from public.game_players p
                 where p.game_id = game_events.game_id and p.user_id = (select auth.uid()) and p.nation_id = game_events.nation_id));

-- -----------------------------------------------------------------------------
-- Browser push (Web Push). One row per device that opted in.
-- -----------------------------------------------------------------------------
create table if not exists public.push_subscriptions (
  endpoint    text primary key check (endpoint ~ '^https://' and char_length(endpoint) <= 1000),
  user_id     uuid not null,
  p256dh      text not null check (char_length(p256dh) <= 200),
  auth        text not null check (char_length(auth) <= 100),
  user_agent  text,
  created_at  timestamptz not null default now()
);
create index if not exists push_subscriptions_user on public.push_subscriptions (user_id);

revoke all on public.push_subscriptions from public, anon, authenticated;
grant select, delete on public.push_subscriptions to authenticated;
alter table public.push_subscriptions enable row level security;
drop policy if exists "users see their devices" on public.push_subscriptions;
create policy "users see their devices" on public.push_subscriptions for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists "users remove their devices" on public.push_subscriptions;
create policy "users remove their devices" on public.push_subscriptions for delete to authenticated
  using (user_id = (select auth.uid()));

-- Save this device (a device that changes hands moves to the new account). At most 5 per user.
create or replace function public.save_push(ep text, key text, secret text, agent text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in first.'; end if;
  if ep !~ '^https://' then raise exception 'Not a push endpoint.'; end if;
  delete from public.push_subscriptions s where s.endpoint = ep;
  delete from public.push_subscriptions s where s.user_id = me
    and s.endpoint in (select s2.endpoint from public.push_subscriptions s2 where s2.user_id = me order by s2.created_at desc offset 4);
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth, user_agent) values (ep, me, key, secret, left(agent, 200));
end;
$$;
revoke all on function public.save_push(text, text, text, text) from public, anon;
grant execute on function public.save_push(text, text, text, text) to authenticated;

-- The public VAPID key the browser subscribes with (tools/mp-deploy.mjs stores it).
create table if not exists private.push_config (
  id          int primary key default 1 check (id = 1),
  public_key  text not null,
  subject     text not null default 'https://marquino24.github.io/iron-meridian/'
);
revoke all on private.push_config from public, anon, authenticated;
create or replace function public.push_public_key()
returns text
language sql
stable
security definer
set search_path = ''
as $$ select public_key from private.push_config where id = 1; $$;
revoke all on function public.push_public_key() from public, anon;
grant execute on function public.push_public_key() to authenticated;

-- -----------------------------------------------------------------------------
-- The tick (service role): writes events and alliances, reads push devices.
-- -----------------------------------------------------------------------------
do $$ begin
  grant select, insert, update, delete on public.game_events, public.game_chat, public.push_subscriptions to service_role;
  grant usage, select on all sequences in schema public to service_role;
exception when undefined_object then null; end $$;

-- Who to notify after a tick: players with a device, not online in the last
-- 3 minutes, no push in the last 30. Marks them pushed.
create or replace function public.push_targets(g uuid, nations int[])
returns table (nation_id int, endpoint text, p256dh text, auth text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with due as (
    update public.game_players p set push_at = now()
    where p.game_id = g and p.nation_id = any (nations) and not p.ai_controlled
      and p.last_seen < now() - interval '3 minutes'
      and (p.push_at is null or p.push_at < now() - interval '30 minutes')
      and exists (select 1 from public.push_subscriptions s where s.user_id = p.user_id)
    returning p.nation_id, p.user_id
  )
  select d.nation_id, s.endpoint, s.p256dh, s.auth from due d join public.push_subscriptions s on s.user_id = d.user_id;
end;
$$;
revoke all on function public.push_targets(uuid, int[]) from public, anon, authenticated;
do $$ begin grant execute on function public.push_targets(uuid, int[]) to service_role;
exception when undefined_object then null; end $$;

-- Old events go (events_keep_days); called by the tick.
create or replace function public.prune_events(g uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.game_events e using private.mp_limits l
  where l.id = 1 and e.game_id = g and e.created_at < now() - make_interval(days => l.events_keep_days);
$$;
revoke all on function public.prune_events(uuid) from public, anon, authenticated;
do $$ begin grant execute on function public.prune_events(uuid) to service_role;
exception when undefined_object then null; end $$;

-- -----------------------------------------------------------------------------
-- Realtime: new chat messages (row-level security decides who hears them).
-- -----------------------------------------------------------------------------
do $$ begin
  alter publication supabase_realtime add table public.game_chat;
exception when duplicate_object then null; when undefined_object then null; end $$;
