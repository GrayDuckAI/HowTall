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
