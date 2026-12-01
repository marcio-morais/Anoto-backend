// End-to-end test of the HTTP API against a real Postgres engine (PGlite over a socket)
// with the Pluggy API mocked at the fetch level.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const PG_PORT = 54329;
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`;
process.env.JWT_SECRET = "test-secret";
process.env.PG_POOL_MAX = "1";
process.env.PLUGGY_CLIENT_ID = "test-client";
process.env.PLUGGY_CLIENT_SECRET = "test-secret";
process.env.RESEND_API_KEY = "re_test_key";
process.env.MAIL_FROM = "nao-responda@exemplo.dev";
process.env.APP_URL = "https://app.test";

const ITEM_ID = "11111111-2222-4333-8444-555555555555";
const realFetch = globalThis.fetch;

// e-mails "sent" through the mocked Resend API
const sentMail: { from: string; to: string[]; subject: string; html: string; text: string }[] = [];

const pluggyAccounts = [
  { id: "acc-checking", type: "BANK", subtype: "CHECKING_ACCOUNT", name: "BANCO EXEMPLO" },
  { id: "acc-card", type: "CREDIT", subtype: "CREDIT_CARD", name: "Cartão Exemplo", owner: " MARIA SILVA ", number: "5412 **** **** 4321" },
];
const pluggyTransactions: Record<string, unknown[]> = {
  "acc-checking": [
    { id: "t1", description: "PIX RECEBIDO CLIENTE", amount: 500, type: "CREDIT", date: "2026-10-02T00:00:00.000Z", status: "POSTED" },
    { id: "t2", description: "PAGAMENTO DE FATURA", amount: -300, type: "DEBIT", date: "2026-10-05T00:00:00.000Z", status: "POSTED" },
  ],
  "acc-card": [
    { id: "c1", description: "Supermercado Sol Loja 12", amount: 150.3, type: "DEBIT", date: "2026-10-03T00:00:00.000Z", status: "POSTED" },
    { id: "c2", description: "Netflix.com", amount: 55.9, type: "DEBIT", date: "2026-10-04T00:00:00.000Z", status: "POSTED" },
    {
      id: "c3", description: "Loja Parcelada", amount: 100, type: "DEBIT", date: "2026-10-06T00:00:00.000Z", status: "PENDING",
      creditCardMetadata: { installmentNumber: 2, totalInstallments: 5 },
    },
    { id: "c4", description: "Sem tipo no cartao", amount: 20, date: "2026-10-07T00:00:00.000Z", status: "POSTED" },
  ],
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

let pg: PGlite;
let sock: PGLiteSocketServer;
let server: Server;
let baseUrl = "";
let token = "";
let anaId = 0;
let brunoId = 0;

async function api<T = any>(path: string, opts: { method?: string; body?: unknown; form?: FormData; auth?: boolean } = {}) {
  const headers: Record<string, string> = {};
  if (opts.auth !== false && token) headers.Authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const res = await realFetch(`${baseUrl}${path}`, { method: opts.method ?? "GET", headers, body });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}

function upload(fileName: string, content: string, accountId: number, invertSign: boolean) {
  const form = new FormData();
  form.append("file", new Blob([content]), fileName);
  form.append("accountId", String(accountId));
  form.append("invertSign", String(invertSign));
  return api("/api/import", { method: "POST", form });
}

before(async () => {
  pg = await PGlite.create();
  sock = new PGLiteSocketServer({ db: pg, port: PG_PORT, host: "127.0.0.1" });
  await sock.start();

  globalThis.fetch = (async (input: any, init?: any) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.host === "api.resend.com" && url.pathname === "/emails") {
      if (init?.headers?.Authorization !== "Bearer re_test_key") return jsonResponse({ message: "unauthorized" }, 401);
      sentMail.push(JSON.parse(init.body));
      return jsonResponse({ id: "mail-" + sentMail.length });
    }
    if (url.host !== "api.pluggy.ai") return realFetch(input, init);
    if (url.pathname === "/auth") return jsonResponse({ apiKey: "fake-key" });
    if (init?.headers?.["X-API-KEY"] !== "fake-key") return jsonResponse({ message: "unauthorized" }, 401);
    if (url.pathname === "/accounts") {
      return url.searchParams.get("itemId") === ITEM_ID ? jsonResponse({ results: pluggyAccounts }) : jsonResponse({}, 404);
    }
    if (url.pathname === "/transactions") return jsonResponse({ code: "ENDPOINT_DEPRECATED" }, 410);
    if (url.pathname === "/v2/transactions") {
      // cursor pagination, 2 rows per page, so the loop in fetchTransactions is exercised
      const accountId = url.searchParams.get("accountId") ?? "";
      const all = pluggyTransactions[accountId] ?? [];
      const start = Number(url.searchParams.get("after") ?? 0);
      const next = start + 2 < all.length ? `?accountId=${accountId}&dateFrom=${url.searchParams.get("dateFrom")}&after=${start + 2}` : null;
      return jsonResponse({ results: all.slice(start, start + 2), next });
    }
    return jsonResponse({}, 404);
  }) as typeof fetch;

  const { migrate } = await import("../src/migrate.js");
  const { query } = await import("../src/db.js");
  const { createApp } = await import("../src/server.js");
  await migrate();
  await migrate(); // must be idempotent

  const hash = await bcrypt.hash("senha-forte-123", 4);
  const [m] = await query<{ id: number }>("insert into users (name, email, password_hash) values ('Ana', 'ana@test.dev', $1) returning id", [hash]);
  const [c] = await query<{ id: number }>("insert into users (name, email, password_hash) values ('Bruno', 'bruno@test.dev', $1) returning id", [hash]);
  anaId = m.id;
  brunoId = c.id;

  server = await new Promise<Server>((resolve) => {
    const s = createApp().listen(0, () => resolve(s));
  });
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
  globalThis.fetch = realFetch;
  server?.close();
  const { getPool } = await import("../src/db.js");
  await getPool().end();
  await sock?.stop();
  await pg?.close();
});

test("auth: login, wrong password and protected routes", async () => {
  assert.equal((await api("/api/meta", { auth: false })).status, 401);
  assert.equal((await api("/api/auth/login", { method: "POST", body: { email: "ana@test.dev", password: "errada" }, auth: false })).status, 401);
  const ok = await api<{ token: string; user: { name: string } }>("/api/auth/login", {
    method: "POST",
    body: { email: "ana@test.dev", password: "senha-forte-123" },
    auth: false,
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.name, "Ana");
  token = ok.data.token;
  assert.equal((await api("/api/auth/me")).status, 200);
});

let cardAccountId = 0;
let bankAccountId = 0;

test("meta: seeded categories and accounts", async () => {
  const meta = await api<any>("/api/meta");
  assert.equal(meta.data.users.length, 2);
  const names = meta.data.categories.map((c: any) => c.name);
  assert.ok(names.includes("Supermercado") && names.includes("Streaming e serviços digitais"));

  const card = await api<any>("/api/accounts", { method: "POST", body: { name: "Cartão", kind: "credit", ownerUserId: anaId } });
  const bank = await api<any>("/api/accounts", { method: "POST", body: { name: "Conta corrente", kind: "checking", ownerUserId: anaId } });
  assert.equal(card.status, 201);
  cardAccountId = card.data.id;
  bankAccountId = bank.data.id;
});

test("import CSV: parses, categorizes by saved rules and dedupes on re-import", async () => {
  const csv = [
    "Data de Compra;Descrição;Parcela;Valor (em R$)",
    "03/10/2026;Supermercado Central Loja 3;Única;1.250,90",
    "08/10/2026;Uber One;Única;21,90",
  ].join("\n");
  const first = await upload("fatura.csv", csv, cardAccountId, true);
  assert.equal(first.status, 201, JSON.stringify(first.data));
  assert.equal((first.data as any).imported, 2);
  assert.equal((first.data as any).categorized, 2);
  const again = await upload("fatura.csv", csv, cardAccountId, true);
  assert.equal((again.data as any).imported, 0);
  assert.equal((again.data as any).duplicates, 2);

  const list = await api<any[]>("/api/transactions?month=2026-10");
  const market = list.data.find((t) => t.description === "Supermercado Central Loja 3");
  assert.equal(market.amount, -1250.9);
  assert.equal(market.categoryName, "Supermercado");
  assert.equal(list.data.find((t) => t.description === "Uber One").categoryName, "Transporte");
});

test("import OFX and reject garbage", async () => {
  const ofx = `<OFX><BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261009<TRNAMT>-45.90<FITID>f1<MEMO>MERCADO CENTRAL</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261010<TRNAMT>5000.00<FITID>f2<MEMO>SALARIO EMPRESA</STMTTRN>
</BANKTRANLIST></OFX>`;
  const res = await upload("extrato.ofx", ofx, bankAccountId, false);
  assert.equal((res.data as any).imported, 2);
  assert.equal((await upload("extrato.ofx", ofx, bankAccountId, false)).data && ((await upload("extrato.ofx", ofx, bankAccountId, false)).data as any).imported, 0);
  const bad = await upload("lixo.csv", "foo,bar\n1,2\n", bankAccountId, false);
  assert.equal(bad.status, 422);
  assert.match((bad.data as any).error, /Could not detect/);
  const wrongType = await upload("foto.png", "x", bankAccountId, false);
  assert.equal(wrongType.status, 422);
});

test("manual entry + reconciliation + shared settlement + summary", async () => {
  const created = await api<any>("/api/transactions", {
    method: "POST",
    body: {
      date: "2026-10-03",
      description: "supermercado semana",
      amount: -1250.9,
      isShared: true,
      splitPercent: 50,
      paidByUserId: anaId,
      notes: "compras do mês",
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.categoryName, "Supermercado"); // auto-categorized from the saved rule
  const manualId = created.data.id;

  const suggestions = await api<any[]>("/api/reconcile/suggestions");
  assert.equal(suggestions.data.length, 1);
  assert.equal(suggestions.data[0].manual.id, manualId);
  assert.equal(suggestions.data[0].candidates.length, 1);
  assert.equal(suggestions.data[0].candidates[0].description, "Supermercado Central Loja 3");

  const auto = await api<any>("/api/reconcile/auto", { method: "POST", body: {} });
  assert.equal(auto.data.matched, 1);
  assert.equal((await api<any[]>("/api/reconcile/suggestions")).data.length, 0);

  const list = await api<any[]>("/api/transactions?month=2026-10");
  const imported = list.data.find((t) => t.description === "Supermercado Central Loja 3");
  assert.equal(imported.isShared, true);
  assert.equal(imported.paidByUserId, anaId);
  assert.equal(imported.notes, "compras do mês");
  assert.equal(imported.hasManualMatch, true);
  assert.ok(list.data.find((t) => t.id === manualId).matchedTransactionId);

  // Reconciled manual row must not be counted twice
  const summary = await api<any>("/api/summary?month=2026-10");
  const supermercado = summary.data.expenseByCategory.find((l: any) => l.category === "Supermercado");
  assert.equal(supermercado.total, 1250.9);
  assert.equal(supermercado.count, 1);
  assert.equal(supermercado.items[0].description, "Supermercado Central Loja 3");
  const balances = Object.fromEntries(summary.data.settlement.balances.map((b: any) => [b.name, b.net]));
  assert.equal(balances.Ana, 625.45);
  assert.equal(balances.Bruno, -625.45);

  // unmatch brings the manual row back into suggestions
  await api("/api/reconcile/unmatch", { method: "POST", body: { manualId } });
  assert.equal((await api<any[]>("/api/reconcile/suggestions")).data.length, 1);
  await api("/api/reconcile/match", { method: "POST", body: { manualId, importedId: imported.id } });
  assert.equal((await api("/api/reconcile/match", { method: "POST", body: { manualId, importedId: imported.id } })).status, 409);
});

test("transactions: filters, patch and delete", async () => {
  const payable = await api<any>("/api/transactions", {
    method: "POST",
    body: { date: "2026-10-20", description: "Condomínio", amount: -800, status: "pending", dueDate: "2026-10-20" },
  });
  assert.equal(payable.data.status, "pending");
  assert.equal(payable.data.categoryId, null);

  const pending = await api<any[]>("/api/transactions?status=pending");
  assert.ok(pending.data.some((t) => t.description === "Condomínio"));
  const uncategorized = await api<any[]>("/api/transactions?uncategorized=1");
  assert.ok(uncategorized.data.some((t) => t.description === "Condomínio"));

  const meta = await api<any>("/api/meta");
  const moradia = meta.data.categories.find((c: any) => c.name === "Moradia").id;
  const patched = await api<any>(`/api/transactions/${payable.data.id}`, { method: "PATCH", body: { categoryId: moradia, status: "paid" } });
  assert.equal(patched.data.categoryName, "Moradia");
  assert.equal(patched.data.status, "paid");
  assert.equal((await api(`/api/transactions/${payable.data.id}`, { method: "PATCH", body: {} })).status, 400);
  assert.equal((await api("/api/transactions", { method: "POST", body: { date: "oct 3", description: "x", amount: -1 } })).status, 400);
  assert.equal((await api(`/api/transactions/${payable.data.id}`, { method: "DELETE" })).status, 204);
});

test("rules: add a rule and apply it to uncategorized transactions", async () => {
  const meta = await api<any>("/api/meta");
  const lazer = meta.data.categories.find((c: any) => c.name === "Lazer").id;
  await api("/api/transactions", { method: "POST", body: { date: "2026-10-12", description: "Cinemark Barra", amount: -60 } });
  const rule = await api<any>("/api/rules", { method: "POST", body: { pattern: "CINEMARK", categoryId: lazer } });
  assert.equal(rule.data.pattern, "cinemark");
  const applied = await api<any>("/api/rules/apply", { method: "POST", body: {} });
  assert.ok(applied.data.updated >= 1);
  const row = (await api<any[]>("/api/transactions?q=cinemark")).data[0];
  assert.equal(row.categoryName, "Lazer");
});

test("pluggy: add item, sync, normalize signs, idempotent re-sync, bad item", async () => {
  const list = await api<any>("/api/pluggy/items");
  assert.equal(list.data.configured, true);

  const bad = await api("/api/pluggy/items", { method: "POST", body: { itemId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", label: "Fantasma" } });
  assert.equal(bad.status, 404);
  assert.equal((await api("/api/pluggy/items", { method: "POST", body: { itemId: "nope", label: "x" } })).status, 400);

  // The account list can be previewed before saving the item
  const preview = await api<any[]>(`/api/pluggy/items/${ITEM_ID}/accounts`);
  assert.deepEqual(preview.data.map((a) => [a.id, a.kind]), [["acc-checking", "checking"], ["acc-card", "credit"]]);
  assert.deepEqual([preview.data[1].owner, preview.data[1].last4], ["MARIA SILVA", "4321"]);

  // Someone else's checking account must not be imported: only the credit card is selected.
  const added = await api<any>("/api/pluggy/items", {
    method: "POST",
    body: { itemId: ITEM_ID, label: "Ana (MeuPluggy)", syncAccountIds: ["acc-card"] },
  });
  assert.equal(added.status, 201);
  assert.equal(added.data.accounts.length, 2);
  assert.deepEqual(added.data.accounts.map((a: any) => a.sync), [false, true]);

  const firstSync = await api<any>("/api/pluggy/sync", { method: "POST", body: { days: 90 } });
  assert.equal(firstSync.status, 200);
  assert.equal(firstSync.data.results[0].ok, true, JSON.stringify(firstSync.data));
  assert.equal(firstSync.data.results[0].inserted, 4); // card only
  assert.equal(firstSync.data.results[0].skippedAccounts, 1);
  const afterFirst = (await api<any[]>("/api/transactions?month=2026-10")).data.filter((t) => t.source === "pluggy");
  assert.equal(afterFirst.length, 4);
  assert.ok(!afterFirst.some((t) => t.description === "PIX RECEBIDO CLIENTE"));

  // Turning the checking account on later (Ajustes) imports it on the next sync
  const accountsMeta = (await api<any>("/api/meta")).data.accounts;
  const checking = accountsMeta.find((a: any) => a.name === "BANCO EXEMPLO");
  assert.equal(checking.syncEnabled, false);
  const toggled = await api<any>(`/api/accounts/${checking.id}`, { method: "PATCH", body: { syncEnabled: true } });
  assert.equal(toggled.data.syncEnabled, true);

  const sync = await api<any>("/api/pluggy/sync", { method: "POST", body: { days: 90 } });
  assert.equal(sync.data.results[0].inserted, 2);
  assert.equal(sync.data.results[0].updated, 4);
  assert.equal(sync.data.results[0].skippedAccounts, 0);

  const txs = (await api<any[]>("/api/transactions?month=2026-10")).data.filter((t) => t.source === "pluggy");
  const by = (d: string) => txs.find((t) => t.description === d);
  assert.equal(by("PIX RECEBIDO CLIENTE").amount, 500);
  assert.equal(by("PAGAMENTO DE FATURA").amount, -300);
  assert.equal(by("PAGAMENTO DE FATURA").categoryType, "transfer");
  assert.equal(by("Supermercado Sol Loja 12").amount, -150.3);
  assert.equal(by("Supermercado Sol Loja 12").categoryName, "Supermercado");
  assert.equal(by("Netflix.com").categoryName, "Streaming e serviços digitais");
  assert.equal(by("Loja Parcelada").installment, "2/5");
  assert.equal(by("Loja Parcelada").status, "pending");
  assert.equal(by("Sem tipo no cartao").amount, -20); // no `type`: credit card purchase is positive in Pluggy
  assert.equal(by("Supermercado Sol Loja 12").paidByUserId, anaId);

  const again = await api<any>("/api/pluggy/sync", { method: "POST", body: { itemId: ITEM_ID } });
  assert.equal(again.data.results[0].inserted, 0);
  assert.equal(again.data.results[0].updated, 6);

  const summary = (await api<any>("/api/summary?month=2026-10")).data;
  assert.equal(summary.transfers, -300);
  assert.ok(!summary.expenseByCategory.some((l: any) => l.category.startsWith("Transferências")));

  const meta = await api<any>("/api/meta");
  assert.ok(meta.data.accounts.some((a: any) => a.name === "Cartão Exemplo" && a.fromPluggy && a.kind === "credit"));
  const items = await api<any>("/api/pluggy/items");
  assert.equal(items.data.items[0].lastSyncStatus, "ok");

  const debug = await api<any[]>(`/api/pluggy/debug/${ITEM_ID}`);
  assert.equal(debug.data.length, 2);
  assert.equal(debug.data[1].sample[0].storedAs, -150.3);
});

test("summary: income vs expense totals for the month", async () => {
  const s = (await api<any>("/api/summary?month=2026-10")).data;
  // income: PIX 500 (pluggy) + salary 5000 (ofx); transfers are excluded
  assert.equal(s.income, 5500);
  assert.ok(s.expense > 0);
  assert.equal(s.net, Math.round((s.income - s.expense) * 100) / 100);
  assert.equal((await api("/api/summary?month=2026-13")).status, 400);
});

// ---- password reset, password change and profile --------------------------------------------------

async function waitForMail(count: number) {
  for (let i = 0; i < 40 && sentMail.length < count; i++) await new Promise((r) => setTimeout(r, 25));
  return sentMail[count - 1];
}
const tokenFromMail = (mail: any) => /[?&]reset=([A-Za-z0-9_-]+)/.exec(mail.text)![1];
const login = (email: string, password: string) =>
  api<{ token: string }>("/api/auth/login", { method: "POST", body: { email, password }, auth: false });

test("password reset: unknown e-mail answers the same and sends nothing", async () => {
  const before = sentMail.length;
  const res = await api("/api/auth/forgot-password", { method: "POST", body: { email: "ninguem@test.dev" }, auth: false });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { ok: true });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(sentMail.length, before);
});

test("password reset: e-mail is sent via Resend and the link works exactly once", async () => {
  const before = sentMail.length;
  const res = await api("/api/auth/forgot-password", { method: "POST", body: { email: "bruno@test.dev" }, auth: false });
  assert.equal(res.status, 200);
  const mail = await waitForMail(before + 1);
  assert.equal(mail.to[0], "bruno@test.dev");
  assert.match(mail.from, /^Anotô </);
  assert.match(mail.text, /^Oi, Bruno/);
  assert.ok(mail.text.includes("https://app.test/?reset="));
  const resetToken = tokenFromMail(mail);

  // the raw token must never be stored
  const { query } = await import("../src/db.js");
  const stored = await query<{ token_hash: string }>("select token_hash from password_resets");
  assert.ok(stored.every((r) => r.token_hash !== resetToken && r.token_hash.length === 64));

  assert.equal((await api("/api/auth/reset-password", { method: "POST", body: { token: resetToken, password: "curta" }, auth: false })).status, 400);
  assert.equal((await api("/api/auth/reset-password", { method: "POST", body: { token: "x".repeat(43), password: "nova-senha-123" }, auth: false })).status, 400);

  const sessionBeforeReset = (await login("bruno@test.dev", "senha-forte-123")).data.token;
  const ok = await api("/api/auth/reset-password", { method: "POST", body: { token: resetToken, password: "nova-senha-123" }, auth: false });
  assert.equal(ok.status, 200);
  assert.equal((await realFetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${sessionBeforeReset}` } })).status, 401, "a password reset ends older sessions");
  assert.equal((await login("bruno@test.dev", "nova-senha-123")).status, 200);
  assert.equal((await login("bruno@test.dev", "senha-forte-123")).status, 401);

  const reuse = await api("/api/auth/reset-password", { method: "POST", body: { token: resetToken, password: "outra-senha-123" }, auth: false });
  assert.equal(reuse.status, 400);
  assert.equal((await login("bruno@test.dev", "nova-senha-123")).status, 200);
});

test("password reset: a newer link invalidates the older one, and expired links are refused", async () => {
  const before = sentMail.length;
  await api("/api/auth/forgot-password", { method: "POST", body: { email: "bruno@test.dev" }, auth: false });
  const first = tokenFromMail(await waitForMail(before + 1));
  await api("/api/auth/forgot-password", { method: "POST", body: { email: "bruno@test.dev" }, auth: false });
  const second = tokenFromMail(await waitForMail(before + 2));
  assert.notEqual(first, second);
  assert.equal((await api("/api/auth/reset-password", { method: "POST", body: { token: first, password: "primeira-123" }, auth: false })).status, 400);

  const { query } = await import("../src/db.js");
  await query("update password_resets set expires_at = now() - interval '1 minute' where used_at is null");
  assert.equal((await api("/api/auth/reset-password", { method: "POST", body: { token: second, password: "segunda-123" }, auth: false })).status, 400);
  assert.equal((await login("bruno@test.dev", "nova-senha-123")).status, 200);
});

test("password reset: asking too often for the same e-mail stops sending", async () => {
  const before = sentMail.length;
  for (let i = 0; i < 4; i++) {
    const res = await api("/api/auth/forgot-password", { method: "POST", body: { email: "bruno@test.dev" }, auth: false });
    assert.equal(res.status, 200); // same answer even when throttled
  }
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(sentMail.length, before, "the per-email limit (3 per hour) was already used by the previous tests");
});

test("change password and profile", async () => {
  let bruno = (await login("bruno@test.dev", "nova-senha-123")).data.token;
  const asBruno = async <T = any>(path: string, opts: Parameters<typeof api>[1] = {}) => {
    const saved = token;
    token = bruno;
    try {
      return await api<T>(path, opts);
    } finally {
      token = saved;
    }
  };

  assert.equal((await api("/api/auth/change-password", { method: "POST", body: { currentPassword: "x", newPassword: "abcdefgh1" }, auth: false })).status, 401);
  assert.equal((await asBruno("/api/auth/change-password", { method: "POST", body: { currentPassword: "errada", newPassword: "abcdefgh1" } })).status, 400);
  assert.equal((await asBruno("/api/auth/change-password", { method: "POST", body: { currentPassword: "nova-senha-123", newPassword: "curta" } })).status, 400);
  const oldSession = bruno;
  const changed = await asBruno<{ token: string }>("/api/auth/change-password", { method: "POST", body: { currentPassword: "nova-senha-123", newPassword: "senha-trocada-9" } });
  assert.equal(changed.status, 200);
  assert.equal((await realFetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${oldSession}` } })).status, 401, "changing the password ends other sessions");
  assert.equal((await realFetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${changed.data.token}` } })).status, 200, "the current device gets a working token");
  bruno = changed.data.token;
  assert.equal((await login("bruno@test.dev", "senha-trocada-9")).status, 200);
  assert.equal((await login("bruno@test.dev", "nova-senha-123")).status, 401);

  // name only: no password needed, a fresh token carries the new name
  const renamed = await asBruno<{ token: string; user: { name: string } }>("/api/auth/me", { method: "PATCH", body: { name: "Bruno M." } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.user.name, "Bruno M.");
  assert.ok(renamed.data.token);

  // e-mail change needs the current password, and cannot take an address that is already used
  assert.equal((await asBruno("/api/auth/me", { method: "PATCH", body: { email: "nova@test.dev" } })).status, 400);
  assert.equal((await asBruno("/api/auth/me", { method: "PATCH", body: { email: "nova@test.dev", currentPassword: "errada" } })).status, 400);
  assert.equal((await asBruno("/api/auth/me", { method: "PATCH", body: { email: "ana@test.dev", currentPassword: "senha-trocada-9" } })).status, 409);
  const moved = await asBruno<{ user: { email: string } }>("/api/auth/me", { method: "PATCH", body: { email: "Nova@Test.dev", currentPassword: "senha-trocada-9" } });
  assert.equal(moved.status, 200);
  assert.equal(moved.data.user.email, "nova@test.dev");
  assert.equal((await login("nova@test.dev", "senha-trocada-9")).status, 200);
});

test("sessions issued before token versions stay valid until the password changes", async () => {
  const legacy = jwt.sign({ id: anaId, name: "Ana", email: "ana@test.dev" }, "test-secret", { expiresIn: "1h" });
  assert.equal((await realFetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${legacy}` } })).status, 200);
});

test("login and forgot-password refuse oversized e-mail addresses", async () => {
  const email = "a".repeat(250) + "@test.dev";
  assert.equal((await api("/api/auth/login", { method: "POST", body: { email, password: "x" }, auth: false })).status, 400);
  assert.equal((await api("/api/auth/forgot-password", { method: "POST", body: { email }, auth: false })).status, 400);
});

test("create-user on an existing e-mail ends that user's sessions", async () => {
  const { saveUser } = await import("../src/users.js");
  await saveUser("Carla", "carla@test.dev", "primeira-senha-1");
  const session = (await login("carla@test.dev", "primeira-senha-1")).data.token;
  await saveUser("Carla", "Carla@Test.dev", "segunda-senha-2");
  const res = await realFetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${session}` } });
  assert.equal(res.status, 401);
  assert.equal((await login("carla@test.dev", "segunda-senha-2")).status, 200);
});

test("export: requires login and returns every transaction, past the list limit", async () => {
  assert.equal((await api("/api/export/transactions.csv", { auth: false })).status, 401);
  assert.equal((await api("/api/export/backup.json", { auth: false })).status, 401);

  const { query } = await import("../src/db.js");
  await query(
    `insert into transactions (date, description, amount, source)
     select date '2020-01-01', 'volume ' || n, -1, 'manual' from generate_series(1, 2100) n`,
  );
  const [{ total }] = await query<{ total: number }>("select count(*)::int as total from transactions");

  const res = await realFetch(`${baseUrl}/api/export/transactions.csv`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^text\/csv; charset=utf-8/);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const rows = (await res.text()).split("\r\n").filter(Boolean);
  assert.equal(rows.length, total + 1);

  const backup = (await api<any>("/api/export/backup.json")).data;
  assert.equal(backup.app, "anoto");
  assert.equal(backup.version, 1);
  assert.equal(backup.transactions.length, total);
  for (const key of ["users", "categories", "categoryRules", "accounts", "pluggyItems", "imports"]) {
    assert.ok(Array.isArray(backup[key]) && backup[key].length > 0, key);
  }
  assert.deepEqual(Object.keys(backup.users[0]).sort(), ["createdAt", "email", "id", "name"]);
  assert.ok(!/password|token_version|token_hash|\$2[aby]\$/i.test(JSON.stringify(backup)), "no credentials in the backup");

  await query("delete from transactions where description like 'volume %'");
});

test("summary and transactions can be limited to some accounts", async () => {
  const account = async (name: string, kind: string) => (await api<any>("/api/accounts", { method: "POST", body: { name, kind } })).data.id;
  const card = await account("Cartão do filtro", "credit");
  const bank = await account("Conta do filtro", "checking");
  for (const [description, amount, accountId] of [["no cartao", -100, card], ["na conta", -30, bank], ["sem conta", -7, null]]) {
    await api("/api/transactions", { method: "POST", body: { date: "2031-01-10", description, amount, accountId } });
  }
  const spent = async (accounts: string) => (await api<any>(`/api/summary?month=2031-01${accounts}`)).data.expense;
  assert.equal(await spent(""), 137);
  assert.equal(await spent(`&accounts=${card}`), 100);
  assert.equal(await spent(`&accounts=${card},${bank}`), 130);

  const rows = (await api<any[]>(`/api/transactions?month=2031-01&accounts=${bank}`)).data;
  assert.deepEqual(rows.map((r) => r.description), ["na conta"]);

  for (const bad of ["abc", "1;drop", "", "1,,2"]) {
    assert.equal((await api(`/api/summary?month=2031-01&accounts=${bad}`)).status, 400, `summary accounts=${bad}`);
    assert.equal((await api(`/api/transactions?accounts=${bad}`)).status, 400, `transactions accounts=${bad}`);
  }
});

test("meta tells which Pluggy connection each account belongs to", async () => {
  await api("/api/accounts", { method: "POST", body: { name: "Carteira sem conexão", kind: "cash" } });
  const { accounts } = (await api<any>("/api/meta")).data;
  const synced = accounts.find((a: any) => a.name === "BANCO EXEMPLO");
  assert.equal(synced.connectionId, ITEM_ID);
  assert.equal(synced.connection, "Ana (MeuPluggy)");
  const manual = accounts.find((a: any) => a.name === "Carteira sem conexão");
  assert.deepEqual([manual.connectionId, manual.connection], [null, null]);
});

test("a savings account is its own kind", async () => {
  const { accountKind } = await import("../src/pluggy.js");
  assert.equal(accountKind({ type: "BANK", subtype: "SAVINGS_ACCOUNT" }), "savings");
  assert.equal(accountKind({ type: "BANK", subtype: "CHECKING_ACCOUNT" }), "checking");
  const created = await api<any>("/api/accounts", { method: "POST", body: { name: "Poupança", kind: "savings" } });
  assert.equal(created.status, 201);
  assert.equal(created.data.kind, "savings");
});

test("summary splits transfers into money in and money out", async () => {
  const meta = (await api<any>("/api/meta")).data;
  const transfer = meta.categories.find((c: any) => c.type === "transfer").id;
  const bank = (await api<any>("/api/accounts", { method: "POST", body: { name: "Conta das transferências", kind: "checking" } })).data.id;
  for (const amount of [-500, -20.5, 300]) {
    await api("/api/transactions", { method: "POST", body: { date: "2032-03-10", description: "movimento", amount, categoryId: transfer, accountId: bank } });
  }
  const { data } = await api<any>(`/api/summary?month=2032-03&accounts=${bank}`);
  assert.deepEqual([data.transfersIn, data.transfersOut, data.transfers], [300, 520.5, -220.5]);
  assert.deepEqual([data.income, data.expense], [0, 0]);
});

test("nicknames rename entries in the list and in the search, the longest pattern winning", async () => {
  const add = (description: string) => api("/api/transactions", { method: "POST", body: { date: "2033-05-10", description, amount: -10 } });
  await add("ACME COMERCIO LTDACIDADE");
  await add("ACME COMERCIO POSTO 2");
  const first = await api<any>("/api/nicknames", { method: "POST", body: { pattern: "Acme Comércio", name: "Loja Acme" } });
  assert.equal(first.status, 201);
  assert.equal(first.data.pattern, "acme comercio");
  await api("/api/nicknames", { method: "POST", body: { pattern: "acme comercio posto", name: "Posto Acme" } });

  const names = async (q = "") => (await api<any[]>(`/api/transactions?month=2033-05${q}`)).data.map((t) => t.nickname).sort();
  assert.deepEqual(await names(), ["Loja Acme", "Posto Acme"]);
  assert.deepEqual(await names("&q=loja"), ["Loja Acme"]); // by the nickname
  assert.deepEqual(await names("&q=comercio"), ["Loja Acme", "Posto Acme"]); // still by the bank's text

  // the same pattern again only changes the name
  const again = await api<any>("/api/nicknames", { method: "POST", body: { pattern: "ACME COMERCIO", name: "Acme" } });
  assert.equal(again.data.id, first.data.id);
  const list = (await api<any[]>("/api/nicknames")).data;
  assert.deepEqual(list.map((n) => n.name).sort(), ["Acme", "Posto Acme"]);

  for (const bad of [{ pattern: "ab", name: "x" }, { pattern: "acme", name: " " }, { pattern: "**", name: "x" }]) {
    assert.equal((await api("/api/nicknames", { method: "POST", body: bad })).status, 400, JSON.stringify(bad));
  }
  for (const n of list) assert.equal((await api(`/api/nicknames/${n.id}`, { method: "DELETE" })).status, 204);
  assert.deepEqual(await names(), [null, null]);
});

test("nicknames go into the backup, and older backups without them still load", async () => {
  await api("/api/nicknames", { method: "POST", body: { pattern: "acme comercio", name: "Loja Acme" } });
  const backup = (await api<any>("/api/export/backup.json")).data;
  assert.deepEqual(backup.nicknames.map((n: any) => [n.pattern, n.name]), [["acme comercio", "Loja Acme"]]);
  const { parseBackup } = await import("../src/backup.js");
  const { nicknames, ...older } = backup;
  assert.deepEqual(parseBackup(older).nicknames, []);
});
