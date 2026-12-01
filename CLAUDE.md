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
- Nicknames (`nicknames` table) replace the bank's description only on screen and in the chat, and are searchable; they match like category rules.
- Reconciliation: a manual row matches an imported one with the same amount, date within 4 days.
- Accounts with `sync_enabled = false` are never imported.

## Chat
- `src/ai/chat.ts` is provider-neutral; each provider is one file implementing `AiProvider` (today `cloudflare.ts`), picked in `routes/chat.ts`.
- The model only reaches data through `src/ai/tools.ts`: read-only, totals from `buildSummary`, no account numbers, e-mails or user ids.
- Provider 401/403 must never reach the client as 401. Tests and demo never call a real provider (demo: `DEMO_REAL_AI=true` opts in).
- Conversations are not stored.
- `POST /nicknames/suggest` (`src/ai/merchant.ts`) asks the model which business a statement name belongs to: only the name is sent, nothing is saved, and an unsure answer is `null`.
- Files: a search returns every matching entry beside the answer (`files`) for the app to turn into Excel/TXT. Those rows are never sent to the model.

## Data safety
- Reset and restore require the password and a typed word, and save a copy in `data_snapshots` in the same transaction.
- A new table or column that holds user data must be added to `src/backup.ts`.

## Security
Secrets come only from environment variables or a local `.env` (ignored by Git). There is no public sign-up.

Before finishing a change: `npm run typecheck` and `npm test`.
