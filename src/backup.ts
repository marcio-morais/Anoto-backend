/** Full data backup: building it, loading it back and wiping. Callers provide the transaction. */
import type pg from "pg";
import { z } from "zod";
import { applyDefaultLooks } from "./categoryLooks.js";
import { withTx } from "./db.js";

export type Run = <T = any>(text: string, params?: unknown[]) => Promise<T[]>;

export const runOn =
  (client: pg.PoolClient): Run =>
  async (text, params = []) =>
    (await client.query(text, params as any[])).rows;

/** Column lists are fixed here: a backup file is user input and never names columns. Insert order matters. */
const TABLES = [
  { key: "categories", table: "categories", order: "id", columns: "id, name, type, icon, color, hidden, created_at" },
  { key: "categoryRules", table: "category_rules", order: "id", columns: "id, pattern, category_id" },
  { key: "nicknames", table: "nicknames", order: "id", columns: "id, pattern, name" },
  { key: "accounts", table: "accounts", order: "id", columns: "id, name, kind, owner_user_id, pluggy_account_id, pluggy_item_id, sync_enabled, created_at" },
  { key: "pluggyItems", table: "pluggy_items", order: "item_id", columns: "item_id, owner_user_id, label, last_synced_at, last_sync_status" },
  { key: "imports", table: "imports", order: "id", columns: "id, file_name, source_type, account_id, imported_by, imported_at, rows_total, rows_new" },
  {
    key: "transactions",
    table: "transactions",
    order: "id",
    columns:
      "id, account_id, date, description, amount, category_id, source, paid_by_user_id, is_shared, split_percent, " +
      "status, due_date, installment, notes, external_ref, import_id, matched_transaction_id, raw, created_at, updated_at",
  },
] as const;

type TableKey = (typeof TABLES)[number]["key"];

const USER_REFERENCES: [TableKey, string][] = [
  ["accounts", "owner_user_id"],
  ["pluggyItems", "owner_user_id"],
  ["imports", "imported_by"],
  ["transactions", "paid_by_user_id"],
];

const rows = z.array(z.record(z.string(), z.unknown()));
const backupSchema = z.object({
  app: z.literal("anoto"),
  version: z.literal(1),
  exportedAt: z.string(),
  users: z.array(z.object({ id: z.number().int(), name: z.string(), email: z.string(), createdAt: z.string() })),
  categories: rows,
  categoryRules: rows,
  nicknames: rows.default([]), // backups made before nicknames existed have none
  accounts: rows,
  pluggyItems: rows,
  imports: rows,
  transactions: rows,
});
export type Backup = z.infer<typeof backupSchema>;

export class BackupError extends Error {}

export function parseBackup(input: unknown): Backup {
  const result = backupSchema.safeParse(input);
  if (!result.success) throw new BackupError("This file is not an Anotô backup");
  return result.data;
}

/** Every data table. Password hashes, token versions, reset tokens and server snapshots are left out. */
export async function buildBackup(run: Run): Promise<Backup> {
  const users = await run(`select id, name, email, created_at as "createdAt" from users order by id`);
  const data: Record<string, unknown[]> = {};
  for (const t of TABLES) data[t.key] = await run(`select ${t.columns} from ${t.table} order by ${t.order}`);
  return { app: "anoto", version: 1, exportedAt: new Date().toISOString(), users, ...data } as Backup;
}

const resetSequence = (run: Run, table: string) =>
  run(`select setval(pg_get_serial_sequence('${table}', 'id'), coalesce(max(id), 1), max(id) is not null) from ${table}`);

/** A restored user has no usable password until `create-user` (or a reset e-mail) sets one. */
const NO_PASSWORD = "!";

async function insertTables(run: Run, backup: Backup) {
  for (const t of TABLES) {
    // one statement per table: transactions reference each other
    await run(
      `insert into ${t.table} (${t.columns}) select ${t.columns} from jsonb_populate_recordset(null::${t.table}, $1::jsonb)`,
      // backups made before categories could be hidden have no `hidden`, which the column requires
      [JSON.stringify(t.key === "categories" ? backup.categories.map((c) => ({ ...c, hidden: c.hidden ?? false })) : backup[t.key])],
    );
    if (t.table !== "pluggy_items") await resetSequence(run, t.table);
  }
  // and no icon or colour: give the known names their default ones
  await applyDefaultLooks(run);
}

const lockData = (run: Run) => run("lock table transactions, imports, accounts, pluggy_items in exclusive mode");

/** Removes movements, imports, accounts and Pluggy connections. Users, categories, rules and nicknames stay. */
export async function wipeData(run: Run) {
  await lockData(run);
  for (const table of ["transactions", "imports", "accounts", "pluggy_items"]) await run(`delete from ${table}`);
}

/**
 * Replaces the data of a database in use. Current users stay (with their passwords) and are matched to the
 * file's users by e-mail; people who only exist in the file are created without a password.
 */
export async function replaceData(run: Run, backup: Backup) {
  await wipeData(run);
  await run("delete from nicknames");
  await run("delete from category_rules");
  await run("delete from categories");

  const ids = new Map<number, number>();
  await resetSequence(run, "users");
  for (const user of backup.users) {
    const [found] = await run<{ id: number }>("select id from users where lower(email) = lower($1)", [user.email]);
    const [kept] = found
      ? [found]
      : await run<{ id: number }>(
          "insert into users (name, email, password_hash, created_at) values ($1, lower($2), $3, $4) returning id",
          [user.name, user.email, NO_PASSWORD, user.createdAt],
        );
    ids.set(user.id, kept.id);
  }

  const remapped: Backup = structuredClone(backup);
  for (const [key, column] of USER_REFERENCES) {
    for (const row of remapped[key]) {
      if (row[column] == null) continue;
      const id = ids.get(row[column] as number);
      if (id === undefined) throw new BackupError("The backup refers to a user it does not contain");
      row[column] = id;
    }
  }
  await insertTables(run, remapped);
}

/** For the command line: loads a backup, keeping every id, into a database that holds no data yet. */
export async function restoreIntoEmpty(input: unknown): Promise<void> {
  const backup = parseBackup(input);
  await withTx(async (client) => {
    const run = runOn(client);
    const [{ total }] = await run<{ total: number }>(
      `select (select count(*) from users) + (select count(*) from transactions)
            + (select count(*) from accounts) + (select count(*) from pluggy_items) as total`,
    );
    if (Number(total) > 0) throw new BackupError("The database is not empty; restore only runs on an empty one");
    await run("delete from nicknames");
    await run("delete from category_rules");
    await run("delete from categories");
    for (const u of backup.users) {
      await run("insert into users (id, name, email, password_hash, created_at) values ($1, $2, $3, $4, $5)", [
        u.id,
        u.name,
        u.email,
        NO_PASSWORD,
        u.createdAt,
      ]);
    }
    await resetSequence(run, "users");
    await insertTables(run, backup);
  });
}

const KEPT_SNAPSHOTS = 3;

export async function saveSnapshot(run: Run, reason: "reset" | "restore", userId: number) {
  const data = await buildBackup(run);
  // nothing to protect: an empty copy would only push out one that has data
  if (data.transactions.length === 0 && data.accounts.length === 0 && data.pluggyItems.length === 0) return;
  await run("insert into data_snapshots (reason, created_by, transactions_count, data) values ($1, $2, $3, $4)", [
    reason,
    userId,
    data.transactions.length,
    JSON.stringify(data),
  ]);
  await run("delete from data_snapshots where id not in (select id from data_snapshots order by id desc limit $1)", [
    KEPT_SNAPSHOTS,
  ]);
}
