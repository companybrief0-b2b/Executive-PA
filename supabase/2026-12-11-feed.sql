-- The feed: real articles found for each company, scored for how much they matter to it.
-- Every row is one article. url_key makes the same article impossible to add twice;
-- event_key groups several articles about one event so the event is shown once.
-- Only the service role reads or writes these tables (pages and API routes check the
-- signed-in user's company first), so RLS is on with no policies.

create table if not exists public.feed_items (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies(id) on delete cascade,
  url            text not null,
  url_key        text not null,
  title          text not null,
  publisher      text,
  published_on   date,
  image_url      text,
  entity         text,
  entity_type    text check (entity_type in ('company', 'competitor', 'customer', 'industry', 'supplier', 'regulation')),
  summary        text,
  why_it_matters text,
  roles          text[] not null default '{}',
  importance     smallint not null default 3 check (importance between 1 and 5),
  event_key      text,
  source         text not null default 'web_search',
  run_id         uuid,
  found_at       timestamptz not null default now(),
  unique (company_id, url_key)
);
create index if not exists feed_items_company_found on public.feed_items (company_id, found_at desc);
create index if not exists feed_items_company_event on public.feed_items (company_id, event_key);

-- What a reader did with an item: saved it, hid it, asked for more or less like it, opened it.
create table if not exists public.feed_reactions (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  item_id    uuid not null references public.feed_items(id) on delete cascade,
  user_id    text not null,
  reaction   text not null check (reaction in ('save', 'hide', 'more', 'less', 'open')),
  created_at timestamptz not null default now(),
  unique (item_id, user_id, reaction)
);
create index if not exists feed_reactions_company_user on public.feed_reactions (company_id, user_id);

-- One row per collection run: what it cost and what it found. Also used to stop a
-- refresh from running again within a few hours.
create table if not exists public.feed_runs (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies(id) on delete cascade,
  trigger       text not null check (trigger in ('schedule', 'user')),
  status        text not null default 'running' check (status in ('running', 'complete', 'failed')),
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  model         text,
  searches      int,
  input_tokens  int,
  output_tokens int,
  cost_usd      numeric(8, 4),
  reported      int,
  added         int,
  skipped       int,
  error         text
);
create index if not exists feed_runs_company_started on public.feed_runs (company_id, started_at desc);

alter table public.feed_items     enable row level security;
alter table public.feed_reactions enable row level security;
alter table public.feed_runs      enable row level security;
