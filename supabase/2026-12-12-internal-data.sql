-- Internal data (revenue, bookings, backlog) without the data.
--
-- The raw files and ERP rows never reach this database. Each upload is reduced in the
-- reader's browser (or in the on-site connector) to a "digest": band labels and coded
-- labels, nothing else. The API refuses to store anything that is not exactly that shape.
--
-- internal_vaults holds ONLY ciphertext: customer names encrypted in the browser with a
-- passphrase that is never sent here. A breach of this table reveals no names.
-- Only the service role reads or writes these tables, so RLS is on with no policies.

create table if not exists public.internal_vaults (
  company_id uuid primary key references public.companies(id) on delete cascade,
  salt       text not null,
  iterations int  not null check (iterations >= 300000),
  iv         text not null,
  ciphertext text not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.internal_digests (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  source     text not null default 'upload' check (source in ('upload', 'priority')),
  digest     jsonb not null,
  created_by text,
  created_at timestamptz not null default now()
);
create index if not exists internal_digests_company_created on public.internal_digests (company_id, created_at desc);

alter table public.internal_vaults  enable row level security;
alter table public.internal_digests enable row level security;
