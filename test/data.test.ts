// Backup restore and data reset, on a real Postgres engine (PGlite over a socket).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import bcrypt from "bcryptjs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const PG_PORT = 54331;
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`;
process.env.JWT_SECRET = "test-secret";
process.env.PG_POOL_MAX = "1";

const PASSWORD = "senha-forte-123";
let pg: PGlite;
let sock: PGLiteSocketServer;
let server: Server;
let baseUrl = "";
let token = "";

type Db = typeof import("../src/db.js");
type BackupModule = typeof import("../src/backup.js");
let db: Db;
let backups: BackupModule;

async function api<T = any>(path: string, opts: { method?: string; body?: unknown; form?: FormData } = {}) {
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  let body: BodyInit | undefined = opts.form;
  if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`${baseUrl}${path}`, { method: opts.method ?? "GET", headers, body });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}

function form(fields: Record<string, string>, file?: unknown) {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.append(k, v);
  if (file !== undefined) data.append("file", new Blob([typeof file === "string" ? file : JSON.stringify(file)]), "backup.json");
  return data;
}

const count = async (table: string) => (await db.query<{ n: number }>(`select count(*)::int as n from ${table}`))[0].n;
const snapshotOfNow = async () => JSON.parse(JSON.stringify(await backups.buildBackup(db.query)));
const withoutStamp = ({ exportedAt: _ignored, ...rest }: Record<string, unknown>) => rest;

/** Two users, an account, a Pluggy item, an import, a manual row reconciled with a later (higher id) bank row. */
async function seedData() {
  const hash = await bcrypt.hash(PASSWORD, 8);
  await db.query("truncate users, accounts, pluggy_items, imports, transactions restart identity cascade");
  await db.query("insert into users (name, email, password_hash) values ('Ana', 'ana@test.dev', $1), ('Bruno', 'bruno@test.dev', $1)", [hash]);
  await db.query(
    "insert into accounts (name, kind, owner_user_id, pluggy_account_id, pluggy_item_id, sync_enabled) values ('Cartão', 'credit', 2, 'p-1', 'item-1', false)",
  );
  await db.query("insert into pluggy_items (item_id, owner_user_id, label, last_synced_at) values ('item-1', 2, 'Cartão', now())");
  await db.query("insert into imports (file_name, source_type, account_id, imported_by, rows_total, rows_new) values ('a.ofx', 'ofx', 1, 2, 1, 1)");
  await db.query(
    `insert into transactions (date, description, amount, source, paid_by_user_id, notes)
     values ('2026-03-05', 'anotado', -64.50, 'manual', 2, 'obs')`,
  );
  await db.query(
    `insert into transactions (account_id, date, description, amount, category_id, source, paid_by_user_id,
                               is_shared, split_percent, status, due_date, installment, external_ref, import_id, raw)
     values (1, '2026-03-05', 'BANCO', -64.50, (select min(id) from categories), 'ofx', 1, true, 70,
             'pending', '2026-04-01', '2/3', 'ofx:1', 1, '{"a": {"b": 1}}')`,
  );
  await db.query("update transactions set matched_transaction_id = 2 where id = 1");
}

const login = async (email: string) => {
  token = "";
  const res = await api<{ token: string }>("/api/auth/login", { method: "POST", body: { email, password: PASSWORD } });
  if (res.status === 200) token = res.data.token;
  return res.status;
};

before(async () => {
  pg = await PGlite.create();
  sock = new PGLiteSocketServer({ db: pg, port: PG_PORT, host: "127.0.0.1" });
  await sock.start();
  db = await import("../src/db.js");
  backups = await import("../src/backup.js");
  const { migrate } = await import("../src/migrate.js");
  const { createApp } = await import("../src/server.js");
  await migrate();
  await new Promise<void>((resolve) => {
    server = createApp().listen(0, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
  server.close();
  await db.getPool().end();
  await sock.stop();
  await pg.close();
});

test("restore into an empty database reproduces the backup exactly", async () => {
  await seedData();
  await db.query("insert into category_rules (pattern, category_id) values ('minha regra', (select max(id) from categories))");
  const original = await snapshotOfNow();

  await db.query("truncate users, accounts, pluggy_items, imports, transactions restart identity cascade");
  await db.query("delete from category_rules where pattern = 'minha regra'");
  await backups.restoreIntoEmpty(original);

  assert.deepEqual(withoutStamp(await snapshotOfNow()), withoutStamp(original));
  // restored users have no usable password, and new rows do not collide with restored ids
  assert.equal(await login("ana@test.dev"), 401);
  await db.query("insert into transactions (date, description, amount, source) values ('2026-03-06', 'novo', -1, 'manual')");
});

test("restore into an empty database refuses a database that already has data", async () => {
  await seedData();
  const backup = await snapshotOfNow();
  await assert.rejects(backups.restoreIntoEmpty(backup), /not empty/i);
  assert.equal(await count("transactions"), 2);
});

test("data routes require login", async () => {
  token = "";
  assert.equal((await api("/api/data/snapshots")).status, 401);
  assert.equal((await api("/api/data/reset", { method: "POST", body: { password: PASSWORD, confirm: "APAGAR" } })).status, 401);
});

test("reset: a wrong password or word deletes nothing", async () => {
  await seedData();
  await login("ana@test.dev");
  for (const body of [{ password: "errada", confirm: "APAGAR" }, { password: PASSWORD, confirm: "apaga" }]) {
    assert.equal((await api("/api/data/reset", { method: "POST", body })).status, 400);
  }
  assert.equal(await count("transactions"), 2);
  assert.equal(await count("data_snapshots"), 0);
});

test("reset: deletes the movements, keeps users, categories and rules, and keeps a server copy", async () => {
  await seedData();
  await login("ana@test.dev");
  const categories = await count("categories");
  const rules = await count("category_rules");

  const res = await api("/api/data/reset", { method: "POST", body: { password: PASSWORD, confirm: "APAGAR" } });
  assert.equal(res.status, 200);
  for (const table of ["transactions", "imports", "accounts", "pluggy_items"]) assert.equal(await count(table), 0, table);
  assert.equal(await count("users"), 2);
  assert.equal(await count("categories"), categories);
  assert.equal(await count("category_rules"), rules);

  const [snapshot] = (await api<any[]>("/api/data/snapshots")).data;
  assert.equal(snapshot.reason, "reset");
  assert.equal(snapshot.transactions, 2);
  const copy = (await api<any>(`/api/data/snapshots/${snapshot.id}`)).data;
  assert.equal(copy.transactions.length, 2);
  assert.ok(!/password|\$2[aby]\$/i.test(JSON.stringify(copy)));

  // and the copy brings everything back
  const preview = await api<any>("/api/data/preview", { method: "POST", form: form({ snapshotId: String(snapshot.id) }) });
  assert.equal(preview.data.current.transactions, 0);
  assert.equal(preview.data.incoming.transactions, 2);
  const back = await api("/api/data/restore", {
    method: "POST",
    form: form({ password: PASSWORD, confirm: "RESTAURAR", snapshotId: String(snapshot.id) }),
  });
  assert.equal(back.status, 200);
  assert.equal(await count("transactions"), 2);
  assert.equal(await count("pluggy_items"), 1);
});

test("restore from a file: current users keep their password and references follow the e-mail", async () => {
  await seedData();
  const backup = await snapshotOfNow();
  // the file calls Bruno id 90 and brings a person who does not exist here
  const remap = (id: number | null) => (id === 2 ? 90 : id);
  backup.users = [backup.users[0], { ...backup.users[1], id: 90 }, { id: 91, name: "Carla", email: "carla@test.dev", createdAt: new Date().toISOString() }];
  for (const a of backup.accounts) a.owner_user_id = remap(a.owner_user_id);
  for (const i of backup.pluggyItems) i.owner_user_id = remap(i.owner_user_id);
  for (const i of backup.imports) i.imported_by = remap(i.imported_by);
  for (const t of backup.transactions) t.paid_by_user_id = remap(t.paid_by_user_id);
  backup.transactions.push({ ...backup.transactions[1], id: 50, external_ref: "ofx:50", paid_by_user_id: 91, injected: "x" });
  await db.query("delete from transactions");
  await login("ana@test.dev");

  const res = await api("/api/data/restore", { method: "POST", form: form({ password: PASSWORD, confirm: "RESTAURAR" }, backup) });
  assert.equal(res.status, 200);
  const rows = await db.query<{ id: number; email: string }>(
    "select t.id::int as id, u.email from transactions t join users u on u.id = t.paid_by_user_id order by t.id",
  );
  assert.deepEqual(rows.map((r) => r.email), ["bruno@test.dev", "ana@test.dev", "carla@test.dev"]);
  assert.equal((await api("/api/auth/me")).status, 200);
  assert.equal(await login("bruno@test.dev"), 200);
  assert.equal(await login("carla@test.dev"), 401);
});

test("restore: an invalid or inconsistent file changes nothing", async () => {
  await seedData();
  await login("ana@test.dev");
  const good = await snapshotOfNow();
  const broken = structuredClone(good);
  broken.transactions[0].account_id = 999; // points to an account that is not in the file
  for (const file of ["not json", { app: "other" }, broken]) {
    const res = await api("/api/data/restore", { method: "POST", form: form({ password: PASSWORD, confirm: "RESTAURAR" }, file) });
    assert.equal(res.status, 422);
  }
  const wrong = await api("/api/data/restore", { method: "POST", form: form({ password: "errada", confirm: "RESTAURAR" }, good) });
  assert.equal(wrong.status, 400);
  assert.deepEqual(withoutStamp(await snapshotOfNow()), withoutStamp(good));
});

test("only the three most recent server copies are kept", async () => {
  await seedData();
  await db.query("delete from data_snapshots");
  await login("ana@test.dev");
  for (let i = 0; i < 4; i++) {
    // truncating users in seedData would cascade into the copies, so only add a movement
    await db.query("insert into transactions (date, description, amount, source) values ('2026-03-07', 'x', -1, 'manual')");
    assert.equal((await api("/api/data/reset", { method: "POST", body: { password: PASSWORD, confirm: "APAGAR" } })).status, 200);
  }
  assert.equal(await count("data_snapshots"), 3);
});

test("an empty database makes no copy, so it never pushes out one that has data", async () => {
  await seedData();
  await db.query("delete from data_snapshots");
  await login("ana@test.dev");
  const reset = () => api("/api/data/reset", { method: "POST", body: { password: PASSWORD, confirm: "APAGAR" } });
  for (let i = 0; i < 5; i++) assert.equal((await reset()).status, 200);
  const copies = (await api<any[]>("/api/data/snapshots")).data;
  assert.deepEqual(copies.map((c) => c.transactions), [2]);
});

test("repeated wrong passwords lock the destructive actions", async () => {
  await seedData();
  await login("bruno@test.dev");
  const attempt = (password: string) => api("/api/data/reset", { method: "POST", body: { password, confirm: "APAGAR" } });
  for (let i = 0; i < 8; i++) assert.equal((await attempt("errada")).status, 400);
  assert.equal((await attempt(PASSWORD)).status, 429);
  assert.equal(await count("transactions"), 2);
});
