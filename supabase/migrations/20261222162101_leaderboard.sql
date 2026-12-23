-- Live arena leaderboard. Everyone can read it; only the relay (which holds the
-- secret key and referees ranked bouts) can write.

create table public.fighters (
  pid        text primary key check (pid ~ '^[0-9a-f]{16}$'), -- hash of the device id
  name       text not null check (char_length(name) between 1 and 24),
  color      text not null check (color ~* '^#[0-9a-f]{6}$'),
  style      text not null check (char_length(style) <= 24),
  trophies   integer not null default 0 check (trophies >= 0),
  played     integer not null default 0 check (played >= 0),
  wins       integer not null default 0 check (wins between 0 and played),
  best_wpm   integer not null default 0 check (best_wpm between 0 and 300),
  -- Mirrors ARENA_MINS in server/race-server.mjs and ARENAS in rules.ts.
  arena      smallint not null generated always as (
    case when trophies >= 2600 then 6 when trophies >= 1800 then 5 when trophies >= 1200 then 4
         when trophies >= 750 then 3 when trophies >= 400 then 2 when trophies >= 150 then 1 else 0 end
  ) stored,
  last_bout  text, -- makes a retried result a no-op
  updated_at timestamptz not null default now()
);
create index fighters_arena_rank on public.fighters (arena, trophies desc, wins desc);
create index fighters_world_rank on public.fighters (trophies desc, wins desc);

alter table public.fighters enable row level security;
create policy "Anyone can read the leaderboard" on public.fighters
  for select to anon, authenticated using (true);
revoke all on public.fighters from anon, authenticated;
grant select (pid, name, color, style, trophies, played, wins, best_wpm, arena)
  on public.fighters to anon, authenticated;
grant select, insert, update, delete on public.fighters to service_role;

-- Add one refereed result. Works from the stored row, never from the relay's
-- copy, so a relay that restarted with stale data can't lower anyone's trophies.
create function public.record_bout(
  p_bout text, p_pid text, p_name text, p_color text, p_style text,
  p_delta integer, p_won boolean, p_wpm integer
) returns public.fighters
language plpgsql set search_path = '' as $$
declare r public.fighters;
begin
  insert into public.fighters as f (pid, name, color, style, trophies, played, wins, best_wpm, last_bout)
  values (p_pid, p_name, p_color, p_style, greatest(0, p_delta), 1, p_won::int, p_wpm, p_bout)
  on conflict (pid) do update set
    name = excluded.name, color = excluded.color, style = excluded.style,
    trophies = greatest(0, f.trophies + p_delta),
    played = f.played + 1,
    wins = f.wins + p_won::int,
    best_wpm = greatest(f.best_wpm, excluded.best_wpm),
    last_bout = excluded.last_bout,
    updated_at = now()
  where f.last_bout is distinct from excluded.last_bout;
  select * into r from public.fighters where pid = p_pid;
  return r;
end $$;
revoke execute on function public.record_bout from public, anon, authenticated;
grant execute on function public.record_bout to service_role;

-- Realtime: push each changed row to everyone watching that arena or the world
-- board. A fighter who changes arena is also sent to the one they left.
create schema if not exists private;
create function private.broadcast_fighter() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  row_out jsonb := jsonb_build_object(
    'pid', new.pid, 'name', new.name, 'color', new.color, 'style', new.style,
    'trophies', new.trophies, 'played', new.played, 'wins', new.wins,
    'best_wpm', new.best_wpm, 'arena', new.arena);
begin
  perform realtime.send(row_out, 'fighter', 'lb:all', true);
  perform realtime.send(row_out, 'fighter', 'lb:' || new.arena, true);
  if tg_op = 'UPDATE' and old.arena <> new.arena then
    perform realtime.send(row_out, 'fighter', 'lb:' || old.arena, true);
  end if;
  return null;
end $$;
revoke execute on function private.broadcast_fighter from public;
create trigger fighters_broadcast after insert or update on public.fighters
  for each row execute function private.broadcast_fighter();

-- Private channels: anyone may listen to lb:*, and with no insert policy nobody
-- can post fake rows to them.
create policy "Anyone can watch the leaderboard" on realtime.messages
  for select to anon, authenticated
  using (extension = 'broadcast' and realtime.topic() like 'lb:%');
