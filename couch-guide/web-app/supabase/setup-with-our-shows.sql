-- The Couch Guide: database setup for Supabase.
-- Paste into Supabase > SQL Editor and click Run. Safe to run more than once.

-- 1. Tables, access rules and live updates ---------------------------------

-- Everything the household tracks: one row per series or movie.
create table if not exists public.shows (
  id              text primary key,                 -- e.g. "ted-lasso-2020"
  type            text not null default 'series' check (type in ('series', 'movie')),
  name            text not null,
  year            int,
  where_to_watch  text,                             -- "Apple TV", "Hulu", "In theaters"
  status          text not null default 'watching'
                  check (status in ('watching', 'waiting', 'upnext', 'comfort', 'finished')),
  watched_s       int  not null default 1,          -- last episode watched: season…
  watched_e       int  not null default 0,          -- …and episode (0 = season not started)
  rating          text check (rating in ('dislike', 'like', 'love')),
  remind          boolean not null default false,
  release_date    date,                             -- movies only
  tvmaze_id       int,                              -- links a series to tvmaze.com for episode dates
  poster_url      text,
  official_site   text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  updated_by_email text
);

-- The household: only these email addresses can see or change the list.
create table if not exists public.members (
  email text primary key
);
alter table public.members enable row level security;   -- no policies: not readable from the app

create or replace function public.is_member()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from public.members
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;
revoke all on function public.is_member() from public, anon;
grant execute on function public.is_member() to authenticated;

alter table public.shows enable row level security;
drop policy if exists "household reads"   on public.shows;
drop policy if exists "household adds"    on public.shows;
drop policy if exists "household changes" on public.shows;
drop policy if exists "household removes" on public.shows;
create policy "household reads"   on public.shows for select to authenticated using (public.is_member());
create policy "household adds"    on public.shows for insert to authenticated with check (public.is_member());
create policy "household changes" on public.shows for update to authenticated using (public.is_member()) with check (public.is_member());
create policy "household removes" on public.shows for delete to authenticated using (public.is_member());

-- Stamp who changed a row and when, so the app can show "Last update by …".
create or replace function public.stamp_show()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  new.updated_by_email := coalesce(auth.jwt() ->> 'email', new.updated_by_email);
  return new;
end;
$$;
drop trigger if exists stamp_show on public.shows;
create trigger stamp_show before insert or update on public.shows
for each row execute function public.stamp_show();

-- Live updates: when one of you taps an episode, the other phone updates too.
do $$
begin
  alter publication supabase_realtime add table public.shows;
exception when duplicate_object then null;
end $$;

-- 2. WHO CAN SIGN IN. Replace the two example addresses below with your email and your wife's email,
--    exactly as you'll type them on the sign-in screen. Keep the quotes.
insert into public.members (email) values
  ('your-email@example.com'),
  ('her-email@example.com')
on conflict do nothing;

-- 3. Your shows, moved over from the Claude version
insert into public.shows (id, type, name, year, where_to_watch, status, watched_s, watched_e, rating, remind, release_date, tvmaze_id, poster_url, official_site) values
  ('parks-and-recreation-2009', 'series', 'Parks and Recreation', 2009, 'Peacock', 'finished', 7, 13, 'love', false, null, 174, 'https://static.tvmaze.com/uploads/images/medium_portrait/481/1204341.jpg', 'http://www.nbc.com/parks-and-recreation'),
  ('pluribus-2025', 'series', 'Pluribus', 2025, 'Apple TV', 'waiting', 1, 9, null, true, null, 86175, 'https://static.tvmaze.com/uploads/images/medium_portrait/592/1481086.jpg', 'https://tv.apple.com/us/show/pluribus/umc.cmc.37axgovs2yozlyh3c2cmwzlza'),
  ('shrinking-2023', 'series', 'Shrinking', 2023, 'Apple TV', 'waiting', 3, 12, 'love', false, null, 58323, 'https://static.tvmaze.com/uploads/images/medium_portrait/610/1527402.jpg', 'https://tv.apple.com/us/show/shrinking/umc.cmc.apzybj6eqf6pzccd97kev7bs'),
  ('stick-2025', 'series', 'Stick', 2025, 'Apple TV', 'watching', 2, 5, null, false, null, 82227, 'https://static.tvmaze.com/uploads/images/medium_portrait/646/1615054.jpg', 'https://tv.apple.com/show/stick/umc.cmc.52w04zy67tiv11p8xvbc57wmc'),
  ('ted-lasso-2020', 'series', 'Ted Lasso', 2020, 'Apple TV', 'waiting', 4, 10, 'love', false, null, 44458, 'https://static.tvmaze.com/uploads/images/medium_portrait/634/1585930.jpg', 'https://tv.apple.com/show/ted-lasso/umc.cmc.vtoh0mn0xn7t3c643xqonfzy'),
  ('the-bear-2022', 'series', 'The Bear', 2022, 'Hulu', 'finished', 5, 8, null, false, null, 54198, 'https://static.tvmaze.com/uploads/images/medium_portrait/629/1574642.jpg', 'https://www.hulu.com/series/the-bear-05eb6a8e-90ed-4947-8c0b-e6536cbddd5f'),
  ('the-west-wing-1999', 'series', 'The West Wing', 1999, 'HBO Max', 'comfort', 1, 0, null, false, null, 523, 'https://static.tvmaze.com/uploads/images/medium_portrait/4/11284.jpg', null),
  ('welcome-to-wrexham-2022', 'series', 'Welcome to Wrexham', 2022, 'Hulu', 'waiting', 5, 8, 'love', false, null, 55536, 'https://static.tvmaze.com/uploads/images/medium_portrait/568/1420128.jpg', 'https://www.fxnetworks.com/shows/welcome-to-wrexham')
on conflict (id) do nothing;
