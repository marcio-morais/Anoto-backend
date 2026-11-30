# Anotô – backend

API for a household expense tracker. Frontend lives in the `Anoto-frontend` repository.

Node 22.12+, Express 4, TypeScript (ESM, imports end in `.js`), pg, zod, node-cron. Tests and demo run on PGlite.

Scripts: `npm run dev`, `build`, `start`, `migrate`, `create-user -- "Name" email 'password'`, `restore -- backup.json` (empty database only), `typecheck`, `test`, `demo`.

Code, names and comments in English; user-facing text in Portuguese.

## Business rules
- Amounts are signed: negative = money out, positive = money in, for every source.
- Pluggy: `type` DEBIT/CREDIT gives the sign; without it, credit card amounts are inverted.
- Dedup by the partial unique index on `transactions.external_ref`.
- `transfer` categories are excluded from summaries.
- Category rules match normalized text at the start of a word; patterns under 4 characters need the whole word; the longest rule wins.
- Reconciliation: a manual row matches an imported one with the same amount, date within 4 days.
- Accounts with `sync_enabled = false` are never imported.

## Data safety
- Reset and restore require the password and a typed word, and save a copy in `data_snapshots` in the same transaction.
- A new table or column that holds user data must be added to `src/backup.ts`.

## Security
Secrets come only from environment variables or a local `.env` (ignored by Git). There is no public sign-up.

Before finishing a change: `npm run typecheck` and `npm test`.
