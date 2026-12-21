-- Behavior tests for docs/supabase-multiplayer-16.sql (after the step-14 tests,
-- by supabase/test/run.sh): new eras, alliance groups (limit, open/closed,
-- invitations, random join, leaving), friends, and who can read or write what.
\set ON_ERROR_STOP on
\set QUIET on
\pset tuples_only on
\pset format unaligned

create function pg_temp.act_as(uid text) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
end $$;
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
create function pg_temp.c(n text) returns uuid language sql security definer as $$ select id from public.coalitions where name = n $$;

-- Users: owner …a (nation 1), carol …21 (2), dave …22 (3), alice …b (4) in "Chat room"; …23 not approved.
begin;
reset role;
update public.beta_users set display_name = 'Owner' where user_id = '00000000-0000-0000-0000-00000000000a';
update public.beta_users set display_name = 'Alice' where user_id = '00000000-0000-0000-0000-00000000000b';
update private.mp_limits set coalition_max_members = 3;
commit;

-- New eras
begin;
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
insert into public.games (name, era, max_players) values ('Napoleonic test', 'napoleon', 4);
select pg_temp.check((select era = 'napoleon' from public.games where name = 'Napoleonic test'), 'a game in a step-16 era (1800) can be created');
select pg_temp.expect_error($$insert into public.games (name, era, max_players) values ('Bad era', 'atlantis', 4)$$, 'an unknown era', 'games_era_check');
rollback;

-- Alliance groups
begin;
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
select pg_temp.check(public.create_coalition(pg_temp.g(), '  Entente ', 10, true) is not null, 'the owner creates the open alliance "Entente"');
select pg_temp.check((select max_members = 3 and name = 'Entente' from public.coalitions where id = pg_temp.c('Entente')), 'member limit capped at the server limit (3), name trimmed');
select pg_temp.expect_error($$select public.create_coalition(pg_temp.g(), 'Second', 3, true)$$, 'a second alliance in the same game', 'already in an alliance');
select pg_temp.expect_error($$insert into public.coalitions (game_id, name, max_members) values (pg_temp.g(), 'Direct', 3)$$, 'writing the table directly', 'permission denied');
select pg_temp.expect_error($$update public.coalitions set max_members = 20$$, 'raising the limit directly', 'permission denied');

select pg_temp.act_as('00000000-0000-0000-0000-000000000021');
select pg_temp.expect_error($$select public.create_coalition(pg_temp.g(), 'entente', 3, true)$$, 'a duplicate name (any case)', 'already exists');
select pg_temp.check(public.join_random_coalition(pg_temp.g()) = pg_temp.c('Entente'), 'Carol joins a random open alliance: Entente');
select pg_temp.expect_error($$select public.join_random_coalition(pg_temp.g())$$, 'Carol joining a second one', 'already in an alliance');

select pg_temp.act_as('00000000-0000-0000-0000-000000000022');
select pg_temp.check(public.create_coalition(pg_temp.g(), 'Axis', 2, false) is not null, 'Dave creates a closed alliance "Axis" for 2');
select pg_temp.check((select count(*) = 2 from public.game_coalitions(pg_temp.g())), 'game_coalitions lists both');
select pg_temp.check((select nations = '{3}' and mine and not open from public.game_coalitions(pg_temp.g()) where name = 'Axis'), 'Axis: Dave (nation 3), his, closed');

select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect_error($$select public.join_coalition(pg_temp.c('Axis'))$$, 'Alice joining a closed alliance uninvited', 'invitation only');
select pg_temp.expect_error($$select public.invite_to_coalition(pg_temp.c('Axis'), 4)$$, 'a non-member inviting', 'Only members');
select pg_temp.act_as('00000000-0000-0000-0000-000000000022');
select public.invite_to_coalition(pg_temp.c('Axis'), 4);
select pg_temp.expect_error($$select public.invite_to_coalition(pg_temp.c('Axis'), 9)$$, 'inviting a nation nobody plays', 'not a player');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
select pg_temp.check((select invited from public.game_coalitions(pg_temp.g()) where name = 'Axis'), 'Alice sees her invitation');
select public.join_coalition(pg_temp.c('Axis'));
select pg_temp.check((select nations = '{3,4}' from public.game_coalitions(pg_temp.g()) where name = 'Axis'), 'Alice joins Axis by invitation: nations 3 and 4');
select pg_temp.check((select count(*) = 0 from public.coalition_invites), 'the invitation is used up');
commit;

-- Limits, random join with no room, reading rules
begin;
-- A fifth player in the game: the not-yet-approved user, approved by the owner for this test.
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
update public.beta_users set status = 'approved' where user_id = '00000000-0000-0000-0000-000000000023';
select pg_temp.act_as('00000000-0000-0000-0000-000000000023');
insert into public.game_players (game_id, nation_id) values (pg_temp.g(), 5);
select pg_temp.expect_error($$select public.join_coalition(pg_temp.c('Axis'))$$, 'a full closed alliance', 'invitation only|full');
select public.join_coalition(pg_temp.c('Entente'));
select pg_temp.check((select array_length(nations, 1) = 3 from public.game_coalitions(pg_temp.g()) where name = 'Entente'), 'Entente fills up: 3 of 3');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
select public.leave_coalition(pg_temp.g());
select pg_temp.expect_error($$select public.join_coalition(pg_temp.c('Entente'))$$, 'joining a full alliance', 'full \(3 members\)');
select pg_temp.expect_error($$select public.join_random_coalition(pg_temp.g())$$, 'a random join with no open room', 'No open alliance has room');
rollback;

begin;
select pg_temp.act_as('00000000-0000-0000-0000-000000000023');
select pg_temp.check((select count(*) = 0 from public.coalitions), 'someone outside the game reads no alliances');
select pg_temp.check((select count(*) = 0 from public.game_coalitions(pg_temp.g())), 'nor through game_coalitions');
select pg_temp.expect_error($$select public.join_random_coalition(pg_temp.g())$$, 'joining from outside the game', 'not a player');
select pg_temp.act_as('00000000-0000-0000-0000-000000000021');
select pg_temp.check((select count(*) = 4 from public.coalition_members), 'a player reads the members of their game''s alliances');
rollback;

-- Leaving; leaving the game; empty alliances go; the tick (service role) reads all
begin;
select pg_temp.act_as('00000000-0000-0000-0000-000000000021');
select public.leave_coalition(pg_temp.g());
select pg_temp.check((select nations = '{1}' from public.game_coalitions(pg_temp.g()) where name = 'Entente'), 'Carol leaves Entente');
select pg_temp.expect_error($$select public.leave_coalition(pg_temp.g())$$, 'leaving twice', 'not in an alliance');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
select public.leave_coalition(pg_temp.g());
select pg_temp.check((select count(*) = 1 from public.game_coalitions(pg_temp.g())), 'the last member leaves: Entente is gone');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
delete from public.game_players where game_id = pg_temp.g() and user_id = auth.uid();
select pg_temp.act_as('00000000-0000-0000-0000-000000000022');
select pg_temp.check((select nations = '{3}' from public.game_coalitions(pg_temp.g()) where name = 'Axis'), 'Alice leaves the game: she leaves Axis too');
select set_config('role', 'service_role', true);
select pg_temp.check((select count(*) = 1 from public.coalition_members), 'the tick (service role) reads the members');
rollback;

-- Friends
begin;
select pg_temp.act_as('00000000-0000-0000-0000-000000000021');
select pg_temp.check(public.friend_request('dave') = 'requested', 'Carol asks Dave (name in any case)');
select pg_temp.expect_error($$select public.friend_request('Dave')$$, 'asking twice', 'Already');
select pg_temp.expect_error($$select public.friend_request('Carol')$$, 'asking yourself', 'That is you');
select pg_temp.expect_error($$select public.friend_request('Nobody here')$$, 'an unknown name', 'No player');
select pg_temp.expect_error($$insert into public.friendships (requester, addressee) values (auth.uid(), '00000000-0000-0000-0000-00000000000b')$$, 'writing friendships directly', 'permission denied');
select pg_temp.check((select status = 'outgoing' and name = 'Dave' from public.my_friends()), 'Carol sees her request to Dave');
select pg_temp.act_as('00000000-0000-0000-0000-000000000022');
select pg_temp.check((select status = 'incoming' and name = 'Carol' from public.my_friends()), 'Dave sees Carol''s request');
select public.friend_answer('00000000-0000-0000-0000-000000000021', true);
select pg_temp.check((select status = 'friend' and jsonb_array_length(games) >= 1 and games -> 0 ->> 'name' = 'Chat room' from public.my_friends()), 'Dave accepts: Carol is a friend, with the games she is in');
select pg_temp.check((select array_agg(nation_id) = '{2}' from public.game_friends(pg_temp.g())), 'game_friends: Carol''s nation (2) is tagged in Chat room');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
select pg_temp.check((select count(*) = 0 from public.friendships), 'Alice reads nobody else''s friendships');
select pg_temp.check((select count(*) = 0 from public.game_friends(pg_temp.g())), 'Alice has no friends tagged');
select public.friend_request('Owner');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
select public.friend_answer('00000000-0000-0000-0000-00000000000b', false);
select pg_temp.check((select count(*) = 0 from public.my_friends()), 'the owner declines Alice: the request is gone');
select pg_temp.act_as('00000000-0000-0000-0000-000000000022');
select public.unfriend('00000000-0000-0000-0000-000000000021');
select pg_temp.check((select count(*) = 0 from public.my_friends()), 'Dave removes Carol');
rollback;

begin;
select pg_temp.act_as('00000000-0000-0000-0000-000000000023');
select pg_temp.expect_error($$select public.friend_request('Dave')$$, 'a tester not approved adding friends', 'approved');
rollback;
