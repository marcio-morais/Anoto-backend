-- Personal finance app schema (PostgreSQL / Neon). Idempotent.
-- Amount convention: signed numeric. Negative = money out (expense), positive = money in.

create table if not exists users (
  id            serial primary key,
  name          text not null,
  email         text not null unique,
  password_hash text not null,
  created_at    timestamptz not null default now()
);

-- Bumped when the password changes, which ends every session issued before it.
alter table users add column if not exists token_version int not null default 0;

-- One-time password reset tokens. Only the sha256 of the token is stored.
create table if not exists password_resets (
  id          serial primary key,
  user_id     integer not null references users(id) on delete cascade,
  token_hash  text not null unique,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists password_resets_user_idx on password_resets (user_id);

create table if not exists categories (
  id         serial primary key,
  name       text not null unique,
  -- transfer = credit card bill payments, moves between own accounts (excluded from summaries)
  type       text not null check (type in ('expense', 'income', 'transfer')),
  created_at timestamptz not null default now()
);

-- icon and colour are keys the web app knows how to draw; hidden ones leave the pickers and the rules
alter table categories add column if not exists icon text;
alter table categories add column if not exists color text;
alter table categories add column if not exists hidden boolean not null default false;

create table if not exists category_rules (
  id          serial primary key,
  pattern     text not null unique, -- normalized: lowercase, no accents, words separated by single spaces
  category_id int not null references categories(id) on delete cascade
);

-- names shown instead of the bank's description; the entry itself is not changed
create table if not exists nicknames (
  id      serial primary key,
  pattern text not null unique, -- normalized like category rules
  name    text not null
);

create table if not exists accounts (
  id                serial primary key,
  name              text not null,
  kind              text not null check (kind in ('checking', 'savings', 'credit', 'cash', 'other')),
  owner_user_id     int references users(id) on delete set null,
  pluggy_account_id text unique,
  pluggy_item_id    text,
  -- Pluggy accounts with sync_enabled = false are never imported (e.g. someone else's checking account)
  sync_enabled      boolean not null default true,
  created_at        timestamptz not null default now()
);
alter table accounts add column if not exists sync_enabled boolean not null default true;
-- databases created before savings accounts had their own kind
alter table accounts drop constraint if exists accounts_kind_check;
alter table accounts add constraint accounts_kind_check check (kind in ('checking', 'savings', 'credit', 'cash', 'other'));

create table if not exists pluggy_items (
  item_id          text primary key,
  owner_user_id    int not null references users(id) on delete cascade,
  label            text not null,
  last_synced_at   timestamptz,
  last_sync_status text
);

create table if not exists imports (
  id           serial primary key,
  file_name    text not null,
  source_type  text not null check (source_type in ('csv', 'ofx')),
  account_id   int references accounts(id) on delete set null,
  imported_by  int references users(id) on delete set null,
  imported_at  timestamptz not null default now(),
  rows_total   int not null default 0,
  rows_new     int not null default 0
);

create table if not exists transactions (
  id                     bigserial primary key,
  account_id             int references accounts(id) on delete set null,
  date                   date not null,
  description            text not null,
  amount                 numeric(14, 2) not null,
  category_id            int references categories(id) on delete set null,
  source                 text not null check (source in ('manual', 'csv', 'ofx', 'pluggy')),
  paid_by_user_id        int references users(id) on delete set null,
  is_shared              boolean not null default false,
  -- share of the amount that belongs to whoever paid (50 = split evenly)
  split_percent          numeric(5, 2) not null default 50 check (split_percent between 0 and 100),
  status                 text not null default 'paid' check (status in ('pending', 'paid')),
  due_date               date,
  installment            text,
  notes                  text,
  external_ref           text,
  import_id              int references imports(id) on delete set null,
  -- set on a manual row when it was reconciled with an imported/pluggy row
  matched_transaction_id bigint references transactions(id) on delete set null,
  raw                    jsonb,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

create unique index if not exists transactions_external_ref_uq
  on transactions (external_ref) where external_ref is not null;
create index if not exists transactions_date_idx on transactions (date);
create index if not exists transactions_category_idx on transactions (category_id);
create index if not exists transactions_matched_idx on transactions (matched_transaction_id)
  where matched_transaction_id is not null;

-- Copies taken by the app right before a reset or a restore (the three most recent are kept).
create table if not exists data_snapshots (
  id                 serial primary key,
  reason             text not null check (reason in ('reset', 'restore')),
  created_by         int references users(id) on delete set null,
  transactions_count int not null,
  data               jsonb not null,
  created_at         timestamptz not null default now()
);
