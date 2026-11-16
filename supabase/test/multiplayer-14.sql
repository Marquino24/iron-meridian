-- Behavior tests for docs/supabase-multiplayer-14.sql (after the 11B tests, by
-- supabase/test/run.sh): chat channels and who reads them, limits, mute, the
-- profanity filter, the roster, the event log and push devices.
\set ON_ERROR_STOP on
\set QUIET on
\pset tuples_only on
\pset format unaligned

create function pg_temp.act_as(uid text) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
end $$;
create function pg_temp.as_service() returns void language plpgsql as $$
begin perform set_config('role', 'service_role', true); end $$;
create function pg_temp.expect_error(sql text, label text, pattern text default null) returns void language plpgsql as $$
begin
  execute sql;
  raise exception 'FAIL (should have been refused): %', label;
exception
  when raise_exception then
    if sqlerrm like 'FAIL%' then raise; end if;
    if pattern is not null and sqlerrm !~ pattern then raise exception 'FAIL: % refused for the wrong reason: %', label, sqlerrm; end if;
    raise notice 'ok   refused: % (%)', label, sqlerrm;
  when others then
    if pattern is not null and sqlerrm !~ pattern then raise exception 'FAIL: % refused for the wrong reason: %', label, sqlerrm; end if;
    raise notice 'ok   refused: % (%)', label, sqlerrm;
end $$;
create function pg_temp.check(cond boolean, label text) returns void language plpgsql as $$
begin
  if not cond then raise exception 'FAIL: %', label; end if;
  raise notice 'ok   %', label;
end $$;
create function pg_temp.g() returns uuid language sql security definer as $$ select id from public.games where name = 'Chat room' $$;

-- Users from the earlier tests: owner …a, alice …b, carol …21, dave …22 (approved); …23 not approved.
-- The owner creates a 4-seat game (no auto start) and four people sit down.
begin;
reset role;
update public.beta_users set display_name = 'Carol' where user_id = '00000000-0000-0000-0000-000000000021';
update public.beta_users set display_name = 'Dave' where user_id = '00000000-0000-0000-0000-000000000022';
update private.mp_limits set max_seats_per_user = 10, max_games_per_user = 10;
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
insert into public.games (name, era, max_players, auto_start) values ('Chat room', 'ww2', 6, false);
insert into public.game_players (game_id, nation_id) values (pg_temp.g(), 1);
select pg_temp.act_as('00000000-0000-0000-0000-000000000021');
insert into public.game_players (game_id, nation_id) values (pg_temp.g(), 2);
select pg_temp.act_as('00000000-0000-0000-0000-000000000022');
insert into public.game_players (game_id, nation_id) values (pg_temp.g(), 3);
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
insert into public.game_players (game_id, nation_id) values (pg_temp.g(), 4);
commit;

-- Roster
begin;
select pg_temp.act_as('00000000-0000-0000-0000-000000000021');
select pg_temp.check((select count(*) = 4 from public.game_roster(pg_temp.g())), 'roster: four players');
select pg_temp.check((select name = 'Carol' and me and not creator from public.game_roster(pg_temp.g()) where nation_id = 2), 'roster: Carol is me, by display name');
select pg_temp.check((select creator from public.game_roster(pg_temp.g()) where nation_id = 1), 'roster: the creator is marked');
select pg_temp.check((select count(*) = 0 from information_schema.columns where table_schema = 'public' and table_name = 'game_roster'), 'roster is a function, not a table');
select pg_temp.act_as('00000000-0000-0000-0000-000000000023');
select pg_temp.check((select count(*) = 0 from public.game_roster(pg_temp.g())), 'roster: nothing for someone not in the game');
commit;

-- Global, private and allies messages, and who reads them.
begin;
select pg_temp.act_as('00000000-0000-0000-0000-000000000021');
select pg_temp.check((select body = 'Hello all' from public.send_chat(pg_temp.g(), 'global', '  Hello all  ')), 'Carol writes to everyone (trimmed)');
select pg_temp.check((select id > 0 from public.send_chat(pg_temp.g(), 'dm', 'Psst, Dave', 3)), 'Carol writes to Dave only');
select pg_temp.expect_error($$select public.send_chat(pg_temp.g(), 'allies', 'Allies?')$$, 'an allies message with no allies', 'no allies');
select pg_temp.expect_error($$select public.send_chat(pg_temp.g(), 'dm', 'Hi', 99)$$, 'a private message to a nation nobody plays', 'not a player');
select pg_temp.expect_error($$select public.send_chat(pg_temp.g(), 'dm', 'Hi me', 2)$$, 'a private message to yourself', 'not a player');
select pg_temp.expect_error($$select public.send_chat(pg_temp.g(), 'global', '   ')$$, 'an empty message', 'Write something');
select pg_temp.expect_error($$select public.send_chat(pg_temp.g(), 'global', repeat('x', 501))$$, 'a 501-character message', 'at most 500');
select pg_temp.expect_error($$select public.send_chat(pg_temp.g(), 'team', 'x')$$, 'an unknown channel', 'Unknown channel');
select pg_temp.expect_error($$insert into public.game_chat (game_id, channel, sender, nation_id, body) values (pg_temp.g(), 'global', auth.uid(), 2, 'sneaky')$$, 'writing to the chat table directly', 'permission denied');
reset role;
select pg_temp.as_service();
update public.games set alliances = '[[2, 3], [3, 77]]' where id = pg_temp.g();
select pg_temp.act_as('00000000-0000-0000-0000-000000000021');
select pg_temp.check((select id > 0 from public.send_chat(pg_temp.g(), 'allies', 'Allies, attack at dawn')), 'Carol writes to her allies (Dave)');
select pg_temp.check((select recipients = array[2, 3] from public.game_chat where body like 'Allies%'), 'allies message: Carol and Dave (nation 77, allied to Dave, has no player)');
commit;

begin;
select pg_temp.act_as('00000000-0000-0000-0000-000000000022');
select pg_temp.check((select count(*) = 3 from public.game_chat where game_id = pg_temp.g()), 'Dave reads all three: global, his private one, allies');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
select pg_temp.check((select array_agg(body) = array['Hello all'] from public.game_chat where game_id = pg_temp.g()), 'Alice reads only the global message');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
select pg_temp.check((select count(*) = 1 from public.game_chat where game_id = pg_temp.g()), 'the owner, seated here, also reads only the global one (no peeking at private chat)');
select pg_temp.act_as('00000000-0000-0000-0000-000000000023');
select pg_temp.check((select count(*) = 0 from public.game_chat), 'someone not in the game reads nothing');
select pg_temp.expect_error($$select public.send_chat(pg_temp.g(), 'global', 'let me in')$$, 'writing to a game you are not in', 'not a player');
commit;

-- Rate limit: 5 messages in 10 seconds.
begin;
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
select public.send_chat(pg_temp.g(), 'global', 'm' || i) from generate_series(1, 5) i;
select pg_temp.expect_error($$select public.send_chat(pg_temp.g(), 'global', 'm6')$$, 'a sixth message within 10 seconds', 'at most 5 messages in 10 seconds');
reset role;
update public.game_chat set created_at = now() - interval '20 seconds' where sender = '00000000-0000-0000-0000-00000000000b';
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
select public.send_chat(pg_temp.g(), 'global', 'n' || i) from generate_series(1, 5) i;
reset role;
update public.game_chat set created_at = now() - interval '30 seconds' where sender = '00000000-0000-0000-0000-00000000000b' and body like 'n%';
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
select public.send_chat(pg_temp.g(), 'global', 'o' || i) from generate_series(1, 5) i;
reset role;
update public.game_chat set created_at = now() - interval '40 seconds' where sender = '00000000-0000-0000-0000-00000000000b' and body like 'o%';
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
select public.send_chat(pg_temp.g(), 'global', 'p' || i) from generate_series(1, 5) i;
reset role;
update public.game_chat set created_at = now() - interval '50 seconds' where sender = '00000000-0000-0000-0000-00000000000b' and body like 'p%';
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect_error($$select public.send_chat(pg_temp.g(), 'global', 'q')$$, 'a 21st message within a minute', 'at most 20 messages a minute');
commit;

-- Profanity filter: off by default; the creator turns it on.
begin;
select pg_temp.act_as('00000000-0000-0000-0000-000000000022');
select pg_temp.check((select body = 'what the fuck' from public.send_chat(pg_temp.g(), 'global', 'what the fuck')), 'filter off (default): the message as written');
update public.games set chat_filter = true where id = pg_temp.g();
select pg_temp.check((select not chat_filter from public.games where id = pg_temp.g()), 'a player who didn''t create the game can''t turn the filter on');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
update public.games set chat_filter = true where id = pg_temp.g();
select pg_temp.act_as('00000000-0000-0000-0000-000000000022');
select pg_temp.check((select body from public.send_chat(pg_temp.g(), 'global', 'Fucking hell, you MOTHERFUCKER. Shit!')) = '****ing hell, you ************. ****!', 'filter on: words masked, endings kept');
reset role;
update public.game_chat set created_at = now() - interval '1 minute' where sender = '00000000-0000-0000-0000-000000000022';
select pg_temp.act_as('00000000-0000-0000-0000-000000000022');
select pg_temp.check((select body from public.send_chat(pg_temp.g(), 'global', 'Scunthorpe cockpit Dickens assassin')) = 'Scunthorpe cockpit Dickens assassin', 'filter on: words that merely contain one are left alone');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
update public.games set chat_filter = false, proposal_hours = 48 where id = pg_temp.g();
select pg_temp.check((select not chat_filter and proposal_hours = 48 from public.games where id = pg_temp.g()), 'the creator sets the filter off and proposals to 48 h');
select pg_temp.expect_error($$update public.games set proposal_hours = 500 where id = pg_temp.g()$$, 'proposals waiting 500 h', 'proposal_hours');
commit;

-- Mute: the creator or an owner.
begin;
select pg_temp.act_as('00000000-0000-0000-0000-000000000021');
select pg_temp.expect_error($$select public.mute_player(pg_temp.g(), 3, true)$$, 'a player muting another', 'Only the game''s creator');
select pg_temp.expect_error($$update public.game_players set chat_muted = false where user_id = auth.uid()$$, 'unmuting yourself by hand', 'permission denied');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
select public.mute_player(pg_temp.g(), 2, true);
select pg_temp.check((select muted from public.game_roster(pg_temp.g()) where nation_id = 2), 'the creator mutes Carol (shown in the roster)');
select pg_temp.act_as('00000000-0000-0000-0000-000000000021');
select pg_temp.expect_error($$select public.send_chat(pg_temp.g(), 'global', 'hello?')$$, 'a muted player writing', 'muted');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
select public.mute_player(pg_temp.g(), 2, false);
select pg_temp.expect_error($$select public.mute_player(pg_temp.g(), 99, true)$$, 'muting a nation nobody plays', 'No such player');
select pg_temp.act_as('00000000-0000-0000-0000-000000000021');
select pg_temp.check((select id > 0 from public.send_chat(pg_temp.g(), 'global', 'Thanks')), 'unmuted: Carol writes again');
commit;

-- Event log: the tick writes, players read their own nation's.
begin;
select pg_temp.as_service();
insert into public.game_events (game_id, nation_id, tick, kind, text) values
  (pg_temp.g(), 2, 5, 'war', 'German Reich declared war on you'),
  (pg_temp.g(), 2, 5, 'lost', 'Lost 2 provinces to German Reich: Metz, Nancy'),
  (pg_temp.g(), 3, 5, 'proposal', 'France (a player) sent you an alliance');
select pg_temp.act_as('00000000-0000-0000-0000-000000000021');
select pg_temp.check((select count(*) = 2 and bool_and(nation_id = 2) from public.game_events), 'Carol reads her two events, not Dave''s');
select pg_temp.expect_error($$insert into public.game_events (game_id, nation_id, kind, text) values (pg_temp.g(), 2, 'war', 'fake')$$, 'a player writing events', 'permission denied');
update public.game_players set read_events_to = (select max(id) from public.game_events) where game_id = pg_temp.g() and user_id = auth.uid();
select pg_temp.check((select read_events_to > 0 from public.game_players where game_id = pg_temp.g() and user_id = auth.uid()), 'Carol marks them read');
update public.game_players set read_events_to = 0 where game_id = pg_temp.g() and nation_id = 3;
select pg_temp.act_as('00000000-0000-0000-0000-000000000022');
select pg_temp.check((select count(*) = 1 from public.game_events), 'Dave reads his one event');
reset role;
select pg_temp.as_service();
update public.game_events set created_at = now() - interval '31 days' where nation_id = 3 and game_id = pg_temp.g();
select public.prune_events(pg_temp.g());
select pg_temp.check((select count(*) = 2 from public.game_events where game_id = pg_temp.g()), 'events older than 30 days are pruned');
commit;

-- Push devices.
begin;
select pg_temp.act_as('00000000-0000-0000-0000-000000000021');
select pg_temp.check((select public.push_public_key() is null), 'no VAPID key yet: push stays off');
select public.save_push('https://fcm.googleapis.com/fcm/send/abc', 'BPkey', 'authsecret', 'Test browser');
select public.save_push('https://fcm.googleapis.com/fcm/send/abc', 'BPkey2', 'authsecret2', 'Test browser');
select pg_temp.check((select count(*) = 1 and min(p256dh) = 'BPkey2' from public.push_subscriptions), 'Carol saves her device (saving again replaces it)');
select pg_temp.expect_error($$select public.save_push('http://evil.example/x', 'k', 'a')$$, 'a non-https endpoint', 'push endpoint');
select pg_temp.expect_error($$insert into public.push_subscriptions (endpoint, user_id, p256dh, auth) values ('https://x.example/1', '00000000-0000-0000-0000-000000000022', 'k', 'a')$$, 'adding a device for someone else', 'permission denied');
select pg_temp.expect_error($$select * from public.push_targets(pg_temp.g(), array[2])$$, 'a player asking who to push', 'permission denied');
select pg_temp.act_as('00000000-0000-0000-0000-000000000022');
select pg_temp.check((select count(*) = 0 from public.push_subscriptions), 'Dave can''t see Carol''s device');
reset role;
-- (tools/mp-deploy.mjs stores the key as the database owner.)
insert into private.push_config (id, public_key) values (1, 'BPublicKey') on conflict (id) do update set public_key = excluded.public_key;
select pg_temp.as_service();
update public.game_players set last_seen = now() where game_id = pg_temp.g() and nation_id = 2;
select pg_temp.check((select count(*) = 0 from public.push_targets(pg_temp.g(), array[2, 3])), 'push targets: none while Carol is online, none for Dave (no device)');
update public.game_players set last_seen = now() - interval '10 minutes' where game_id = pg_temp.g() and nation_id = 2;
select pg_temp.check((select array_agg(endpoint) = array['https://fcm.googleapis.com/fcm/send/abc'] from public.push_targets(pg_temp.g(), array[2, 3])), 'Carol offline for 10 minutes: her device is a target');
select pg_temp.check((select count(*) = 0 from public.push_targets(pg_temp.g(), array[2])), 'but at most one push per 30 minutes');
select pg_temp.act_as('00000000-0000-0000-0000-000000000021');
select pg_temp.check((select public.push_public_key() = 'BPublicKey'), 'the public VAPID key is readable once set');
delete from public.push_subscriptions;
select pg_temp.check((select count(*) = 0 from public.push_subscriptions), 'Carol removes her device');
reset role;
delete from private.push_config;
update private.mp_limits set max_seats_per_user = 3, max_games_per_user = 2;
commit;

\echo ALL MULTIPLAYER 14 POLICY TESTS PASSED
