// The AI chat: read-only query tools, the model loop and the route, with Workers AI mocked at the fetch level.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import bcrypt from "bcryptjs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const PG_PORT = 54340;
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`;
process.env.JWT_SECRET = "test-secret";
process.env.PG_POOL_MAX = "1";
process.env.AI_PROVIDER = "cloudflare";
process.env.AI_MODEL = "";
process.env.CLOUDFLARE_ACCOUNT_ID = "acct";
process.env.CLOUDFLARE_AI_TOKEN = "test-token";

const realFetch = globalThis.fetch;
// what the mocked model answers, one entry per round; the requests it received are kept in `asked`
let script: ((body: any) => Response)[] = [];
let asked: any[] = [];
const completion = (message: unknown) => () => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200 });
const says = (content: string | null) => completion({ role: "assistant", content });
const calls = (name: string, args: string) =>
  completion({ role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name, arguments: args } }] });
const fails = (status: number) => () => new Response(JSON.stringify({ errors: [{ message: "nope" }] }), { status });

let server: Server;
let baseUrl = "";
let token = "";

let pg: PGlite;
let sock: PGLiteSocketServer;
let query: typeof import("../src/db.js").query;
let tools: typeof import("../src/ai/tools.js");
const ids: Record<string, number> = {};

before(async () => {
  pg = await PGlite.create();
  sock = new PGLiteSocketServer({ db: pg, port: PG_PORT, host: "127.0.0.1" });
  await sock.start();
  ({ query } = await import("../src/db.js"));
  const { migrate } = await import("../src/migrate.js");
  await migrate();
  tools = await import("../src/ai/tools.js");

  globalThis.fetch = (async (input: any, init?: any) => {
    const url = new URL(String(input));
    if (url.host !== "api.cloudflare.com") return realFetch(input, init);
    assert.equal(url.pathname, "/client/v4/accounts/acct/ai/v1/chat/completions");
    assert.equal(init.headers.Authorization, "Bearer test-token");
    const body = JSON.parse(init.body);
    asked.push(body);
    const next = script.length > 1 ? script.shift()! : script[0];
    return next(body);
  }) as typeof fetch;

  const { createApp } = await import("../src/server.js");
  server = await new Promise<Server>((resolve) => {
    const s = createApp().listen(0, () => resolve(s));
  });
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  await query("insert into users (name, email, password_hash) values ('Ana', 'ana@test.dev', $1)", [await bcrypt.hash("senha-forte-123", 4)]);
  const login = await api("/api/auth/login", { email: "ana@test.dev", password: "senha-forte-123" });
  token = login.data.token;

  for (const c of await query<{ id: number; name: string }>("select id, name from categories")) ids[c.name] = c.id;
  const add = async (date: string, description: string, amount: number, category: string | null, installment: string | null = null) =>
    (
      await query<{ id: number }>(
        `insert into transactions (date, description, amount, category_id, source, installment)
         values ($1, $2, $3, $4, 'manual', $5) returning id`,
        [date, description, amount, category ? ids[category] : null, installment],
      )
    )[0].id;
  const market = await add("2026-10-03", "Mercado da Praça", -100, "Supermercado");
  await add("2026-10-20", "Mercado da Praça", 30, "Supermercado"); // refund, nets against spending
  await add("2026-10-05", "Salario", 5000, "Salário");
  await add("2026-10-10", "Pagamento da fatura", -900, "Transferências e pagamento de fatura");
  await add("2026-11-02", "Atacado Norte", -250.5, "Supermercado");
  await add("2026-11-09", "Loja Exemplo", -80, null, "1/3");
  await add("2026-12-09", "Loja Exemplo", -80, null, "2/3");
  // a manual note already reconciled with the market purchase: must not be counted twice
  const manual = await add("2026-10-03", "Feira anotada", -100, "Supermercado");
  await query("update transactions set matched_transaction_id = $1 where id = $2", [market, manual]);
  for (let i = 1; i <= 25; i++) await add(`2026-09-${String(i).padStart(2, "0")}`, `Cafe ${i}`, -10, "Restaurante");
});

async function api(path: string, body?: unknown) {
  const res = await realFetch(baseUrl + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json()) as any };
}

const ask = (content: string) => api("/api/chat", { messages: [{ role: "user", content }] });
const plan = (...steps: ((body: any) => Response)[]) => {
  script = steps;
  asked = [];
};

after(async () => {
  globalThis.fetch = realFetch;
  server?.close();
  const { getPool } = await import("../src/db.js");
  await getPool().end();
  await sock?.stop();
  await pg?.close();
});

const run = async (name: string, args: unknown) => (await tools.runTool(name, args)) as { result: any; label: string | null };

test("month totals follow the Resumo rule", async () => {
  const { result, label } = await run("month_totals", { month: "2026-10" });
  assert.equal(result.spent, 70);
  assert.equal(result.income, 5000);
  assert.equal(result.balance, 4930);
  assert.equal(result.transfers_not_counted, -900);
  assert.deepEqual(result.spent_by_category, [{ category: "Supermercado", total: 70 }]);
  assert.equal(label, "totais de outubro de 2026");
});

test("comparing months lists the biggest changes first", async () => {
  const { result, label } = await run("compare_months", { month_a: "2026-10", month_b: "2026-11" });
  assert.equal(result.spent_a, 70);
  assert.equal(result.spent_b, 330.5);
  assert.equal(result.difference, 260.5);
  assert.deepEqual(result.changes[0], { category: "Supermercado", spent_a: 70, spent_b: 250.5, difference: 180.5 });
  assert.equal(label, "comparou outubro de 2026 e novembro de 2026");
});

test("search ignores accents and case, leaves reconciled and transfer rows out", async () => {
  const found = await run("search_transactions", { text: "praca", from: "2026-10-01", to: "2026-10-31" });
  assert.equal(found.result.count, 2);
  assert.equal(found.result.total_spent, 70);
  const october = await run("search_transactions", { from: "2026-10-01", to: "2026-10-31" });
  assert.deepEqual(october.result.transactions.map((t: any) => t.description), ["Mercado da Praça", "Salario", "Mercado da Praça"]);
  assert.equal(october.result.total_received, 5000);
  const asked = await run("search_transactions", { category: "transferencias e pagamento de fatura" });
  assert.equal(asked.result.count, 1);
  assert.match(found.label!, /^buscou lançamentos: "praca", de 01\/10\/2026 a 31\/10\/2026$/);
});

test("search totals every match even when it returns only some rows", async () => {
  const cafes = await run("search_transactions", { category: "restaurante" });
  assert.equal(cafes.result.count, 25);
  assert.equal(cafes.result.total_spent, 250);
  assert.equal(cafes.result.transactions.length, 20);
  assert.equal(cafes.result.transactions[0].description, "Cafe 25");
  const largest = await run("search_transactions", { order: "largest_expense", limit: 1 });
  assert.equal(largest.result.transactions[0].description, "Atacado Norte");
});

test("installments of a month are the ones already registered", async () => {
  const { result, label } = await run("committed_installments", { month: "2026-12" });
  assert.equal(result.total, 80);
  assert.deepEqual(result.transactions, [{ date: "2026-12-09", description: "Loja Exemplo", amount: -80, installment: "2/3" }]);
  assert.equal(label, "parcelas de dezembro de 2026");
});

test("bad calls go back to the model as errors instead of failing", async () => {
  for (const [name, args] of [
    ["month_totals", { month: "novembro" }],
    ["month_totals", { month: "2026-13" }],
    ["month_totals", null],
    ["drop_everything", {}],
    ["search_transactions", { from: "2026-02-31" }],
  ] as const) {
    const out = await run(name, args);
    assert.ok(out.result.error, `${name} ${JSON.stringify(args)}`);
    assert.equal(out.label, null);
  }
  const unknown = await run("search_transactions", { category: "Viagem" });
  assert.match(unknown.result.error, /Supermercado/);
});

test("tool descriptions list the real category names", async () => {
  const specs = await tools.toolSpecs();
  assert.deepEqual(specs.map((s) => s.name), ["month_totals", "compare_months", "search_transactions", "committed_installments"]);
  assert.match(JSON.stringify(specs), /Supermercado/);
});

test("a question runs the function the model picks and says what was consulted", async () => {
  plan(calls("month_totals", '{"month":"2026-10"}'), says("Em outubro você gastou R$ 70,00."));
  const res = await ask("quanto gastei em outubro?");
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { answer: "Em outubro você gastou R$ 70,00.", queries: ["totais de outubro de 2026"], files: [] });

  assert.equal(asked[0].model, "@cf/google/gemma-4-26b-a4b-it");
  assert.equal(asked[0].tools.length, 4);
  assert.equal(asked[0].messages[0].role, "system");
  assert.match(asked[0].messages[0].content, /Hoje é [0-9]{2}[/][0-9]{2}[/][0-9]{4}/);
  const [assistant, result] = asked[1].messages.slice(-2);
  assert.equal(assistant.tool_calls[0].function.name, "month_totals");
  assert.equal(result.role, "tool");
  assert.equal(result.tool_call_id, "call-1");
  assert.equal(JSON.parse(result.content).spent, 70);
});

test("broken arguments are reported to the model, not to the user", async () => {
  plan(calls("month_totals", "{month:"), says("Não consegui consultar esse mês."));
  const res = await ask("e outubro?");
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.queries, []);
  assert.ok(JSON.parse(asked[1].messages.at(-1).content).error);
});

test("a model that never stops, or says nothing, still gives a plain answer", async () => {
  plan(calls("month_totals", '{"month":"2026-10"}'));
  const loop = await ask("oi");
  assert.equal(asked.length, 6);
  assert.match(loop.data.answer, /Não consegui/);
  assert.deepEqual(loop.data.queries, ["totais de outubro de 2026"]);
  plan(says(null));
  assert.match((await ask("oi")).data.answer, /Não consegui/);
});

test("provider failures never look like a signed-out session", async () => {
  for (const [step, status, message] of [
    [fails(429), 429, /cota/i],
    [fails(401), 502, /IA/],
    [fails(403), 502, /IA/],
    [fails(500), 502, /IA/],
    [() => { throw new TypeError("fetch failed"); }, 502, /IA/],
    [() => new Response("<html>", { status: 200 }), 502, /IA/],
  ] as const) {
    plan(step);
    const res = await ask("oi");
    assert.equal(res.status, status);
    assert.match(res.data.error, message);
  }
});

test("the conversation is validated and signing in is required", async () => {
  plan(says("ok"));
  const turn = (role: string, content = "oi") => ({ role, content });
  for (const messages of [[], [turn("assistant")], [turn("system"), turn("user")], [turn("user", "")], [turn("user", "x".repeat(4001))], Array(11).fill(turn("user"))]) {
    assert.equal((await api("/api/chat", { messages })).status, 400);
  }
  assert.equal(asked.length, 0);
  const saved = token;
  token = "";
  assert.equal((await ask("oi")).status, 401);
  token = saved;
});

test("without a token the chat is off", async () => {
  assert.equal((await api("/api/meta")).data.chatEnabled, true);
  process.env.CLOUDFLARE_AI_TOKEN = "";
  try {
    plan(says("ok"));
    assert.equal((await api("/api/meta")).data.chatEnabled, false);
    assert.equal((await ask("oi")).status, 503);
    assert.equal(asked.length, 0);
  } finally {
    process.env.CLOUDFLARE_AI_TOKEN = "test-token";
  }
});

test("empty or null optional arguments, which small models often send, are ignored", async () => {
  const out = await run("search_transactions", { category: "Restaurante", text: "", from: null, to: "", order: null, limit: null });
  assert.equal(out.result.error, undefined);
  assert.equal(out.result.count, 25);
});

test("a search carries every matching entry for a file, beyond what the model sees", async () => {
  const { result, file } = (await tools.runTool("search_transactions", { category: "Restaurante", from: "2026-09-01", to: "2026-09-30" })) as any;
  assert.equal(result.transactions.length, 20);
  assert.equal(file.rows.length, 25);
  assert.equal(file.title, "Restaurante, de 01/09/2026 a 30/09/2026");
  assert.deepEqual(file.rows[0], { date: "2026-09-25", description: "Cafe 25", category: "Restaurante", account: null, amount: -10, installment: null });
});

test("a top list gives a file of just the top ones", async () => {
  const { file } = (await tools.runTool("search_transactions", { from: "2026-09-01", to: "2026-11-30", order: "largest_expense", limit: 2 })) as any;
  assert.deepEqual(file.rows.map((r: any) => r.amount), [-250.5, -100]);
  assert.equal(file.title, "Maiores gastos, de 01/09/2026 a 30/11/2026");
});

test("no file for totals or for a search that finds nothing", async () => {
  assert.equal(((await tools.runTool("month_totals", { month: "2026-10" })) as any).file, undefined);
  assert.equal(((await tools.runTool("search_transactions", { text: "nada disso" })) as any).file, undefined);
});

test("installments of a month can be downloaded too", async () => {
  const { file } = (await tools.runTool("committed_installments", { month: "2026-12" })) as any;
  assert.equal(file.title, "Parcelas de dezembro de 2026");
  assert.deepEqual(file.rows.map((r: any) => [r.description, r.installment]), [["Loja Exemplo", "2/3"]]);
});

test("the answer comes with the files, once each, and the model is told they exist", async () => {
  const search = calls("search_transactions", JSON.stringify({ category: "Supermercado" }));
  plan(search, search, says("Segue a planilha."));
  const { data } = await ask("quero uma planilha do mercado");
  assert.equal(data.files.length, 1);
  assert.equal(data.files[0].title, "Supermercado");
  assert.equal(data.files[0].rows.length, 3);
  assert.match(asked[0].messages[0].content, /planilha/i);
  assert.match(asked[0].messages[0].content, /Excel, PDF, TXT e imagem/);
  assert.doesNotMatch(asked[0].messages[0].content, /não estão disponíveis/);
  assert.ok(!JSON.stringify(asked.at(-1).messages).includes('"account"'), "the file does not go back to the model");
});

test("an answer without a search has no files", async () => {
  plan(says("Oi."));
  assert.deepEqual((await ask("oi")).data.files, []);
});

test("the chat finds and shows entries by their nickname", async () => {
  await query("insert into nicknames (pattern, name) values ('atacado norte', 'Mercadão')");
  const { result, file } = (await tools.runTool("search_transactions", { text: "mercadao" })) as any;
  assert.deepEqual(result.transactions.map((t: any) => t.description), ["Mercadão"]);
  assert.equal(file.rows[0].description, "Mercadão");
  const byBank = (await tools.runTool("search_transactions", { text: "atacado" })) as any;
  assert.equal(byBank.result.count, 1);
  await query("delete from nicknames");
});

const suggest = (name: string) => api("/api/nicknames/suggest", { name });

test("a suggested name sends only the statement name and saves nothing", async () => {
  plan(says('"Zara."'));
  asked = [];
  const res = await suggest("INDITEX BRASIL LTDA");
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { suggestion: "Zara" });
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0].messages.map((m: any) => m.role), ["system", "user"]);
  assert.equal(asked[0].messages[1].content, "INDITEX BRASIL LTDA");
  assert.equal("tools" in asked[0], false);
  assert.equal((await query("select 1 from nicknames")).length, 0);
});

test("an unsure or rambling model gives no suggestion", async () => {
  for (const content of ["NÃO SEI", "Não sei.", "nao sei, pode ser uma loja", "Zara\numa loja de roupas", "x".repeat(61), "", null]) {
    plan(says(content));
    assert.deepEqual((await suggest("INDITEX BRASIL LTDA")).data, { suggestion: null }, String(content));
  }
});

test("a suggestion handles provider failures, bad input and a missing token like the chat", async () => {
  plan(fails(429));
  assert.equal((await suggest("INDITEX")).status, 429);
  plan(fails(401));
  assert.equal((await suggest("INDITEX")).status, 502);
  plan(says("Zara"));
  asked = [];
  for (const name of ["", " a ", "x".repeat(201)]) assert.equal((await suggest(name)).status, 400);
  process.env.CLOUDFLARE_AI_TOKEN = "";
  try {
    assert.equal((await suggest("INDITEX")).status, 503);
  } finally {
    process.env.CLOUDFLARE_AI_TOKEN = "test-token";
  }
  assert.equal(asked.length, 0);
});
