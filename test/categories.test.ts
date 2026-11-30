// Category icon, colour, renaming and hiding, on a real Postgres engine (PGlite over a socket).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import bcrypt from "bcryptjs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const PG_PORT = 54332;
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`;
process.env.JWT_SECRET = "test-secret";
process.env.PG_POOL_MAX = "1";

let pg: PGlite;
let sock: PGLiteSocketServer;
let server: Server;
let baseUrl = "";
let token = "";
let db: typeof import("../src/db.js");
let backups: typeof import("../src/backup.js");
let migrate: () => Promise<void>;

async function api<T = any>(path: string, method = "GET", body?: unknown) {
  const res = await fetch(`${baseUrl}/api${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}
const categories = async () => (await api<any>("/meta")).data.categories as any[];
const byName = async (name: string) => (await categories()).find((c) => c.name === name);

before(async () => {
  pg = await PGlite.create();
  sock = new PGLiteSocketServer({ db: pg, port: PG_PORT, host: "127.0.0.1" });
  await sock.start();
  db = await import("../src/db.js");
  backups = await import("../src/backup.js");
  ({ migrate } = await import("../src/migrate.js"));
  const { createApp } = await import("../src/server.js");
  await migrate();
  await db.query("insert into users (name, email, password_hash) values ('Ana', 'ana@test.dev', $1)", [await bcrypt.hash("senha-forte-123", 8)]);
  await new Promise<void>((resolve) => {
    server = createApp().listen(0, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const login = await api<{ token: string }>("/auth/login", "POST", { email: "ana@test.dev", password: "senha-forte-123" });
  token = login.data.token;
});

after(async () => {
  server.close();
  await db.getPool().end();
  await sock.stop();
  await pg.close();
});

test("every default category comes with an icon and a colour", async () => {
  const all = await categories();
  assert.ok(all.length >= 16);
  assert.ok(all.every((c) => c.icon && c.color && c.hidden === false));
  assert.equal((await byName("Supermercado")).icon, "cart");
});

test("name, icon, colour and hidden can be changed, and a restart keeps the choice", async () => {
  const { id } = await byName("Lazer");
  const res = await api(`/categories/${id}`, "PATCH", { name: "  Diversão ", icon: "gift", color: "red", hidden: true });
  assert.equal(res.status, 200);
  await migrate();
  assert.deepEqual(
    (({ name, icon, color, hidden }) => ({ name, icon, color, hidden }))((await categories()).find((c) => c.id === id)),
    { name: "Diversão", icon: "gift", color: "red", hidden: true },
  );
});

test("category changes are validated", async () => {
  const { id } = await byName("Moradia");
  assert.equal((await api(`/categories/${id}`, "PATCH", { color: "#ff0000" })).status, 400);
  assert.equal((await api(`/categories/${id}`, "PATCH", { icon: "<svg>" })).status, 400);
  assert.equal((await api(`/categories/${id}`, "PATCH", { name: "   " })).status, 400);
  assert.equal((await api(`/categories/${id}`, "PATCH", {})).status, 400);
  assert.equal((await api(`/categories/${id}`, "PATCH", { name: "Supermercado" })).status, 409);
  assert.equal((await api("/categories/999999", "PATCH", { hidden: true })).status, 404);
});

test("a new category can be created with icon and colour", async () => {
  const res = await api<any>("/categories", "POST", { name: "Pets", type: "expense", icon: "pet", color: "teal" });
  assert.equal(res.status, 201);
  assert.deepEqual([res.data.icon, res.data.color, res.data.hidden], ["pet", "teal", false]);
});

test("a hidden category is no longer assigned by rules; existing entries keep it", async () => {
  const cat = await byName("Educação");
  await api("/rules", "POST", { pattern: "escola", categoryId: cat.id });
  const add = (description: string) => api<any>("/transactions", "POST", { date: "2026-03-01", description, amount: -10 });
  const first = (await add("escola de idiomas")).data;
  assert.equal(first.categoryId, cat.id);

  await api(`/categories/${cat.id}`, "PATCH", { hidden: true });
  assert.equal((await add("escola de musica")).data.categoryId, null);
  await api("/rules/apply", "POST", {});
  const rows = (await api<any[]>("/transactions")).data;
  assert.equal(rows.find((r) => r.id === first.id).categoryId, cat.id);
  assert.equal(rows.find((r) => r.description === "escola de musica").categoryId, null);
});

test("a backup made before icons existed still restores, and gets default looks", async () => {
  await api(`/categories/${(await byName("Restaurante")).id}`, "PATCH", { color: "slate" });
  const old = JSON.parse(JSON.stringify(await backups.buildBackup(db.query)));
  for (const c of old.categories) {
    delete c.icon;
    delete c.color;
    delete c.hidden;
  }
  await db.withTx(async (client) => backups.replaceData(backups.runOn(client), old));
  const restored = await byName("Restaurante");
  assert.deepEqual([restored.icon, restored.color, restored.hidden], ["utensils", "orange", false]);

  // and a current backup keeps the choices
  await api(`/categories/${restored.id}`, "PATCH", { color: "slate" });
  const current = JSON.parse(JSON.stringify(await backups.buildBackup(db.query)));
  await api(`/categories/${restored.id}`, "PATCH", { color: "red" });
  await db.withTx(async (client) => backups.replaceData(backups.runOn(client), current));
  assert.equal((await byName("Restaurante")).color, "slate");
});
