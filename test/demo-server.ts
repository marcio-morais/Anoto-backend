// Runs the API on an in-memory Postgres (PGlite) with sample data, no database needed.
//   npm run demo      -> API on http://localhost:3000
//   login: ana@demo.dev / bruno@demo.dev, password "demo1234"
// Nothing is persisted: restart the process and the data is gone.
import bcrypt from "bcryptjs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const PG_PORT = Number(process.env.DEMO_PG_PORT ?? 54330);
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`;
process.env.JWT_SECRET ??= "demo-secret";
process.env.PG_POOL_MAX = "1";
process.env.PORT ??= "3000";
// The demo never sends real e-mail (even if the local .env has Resend keys): reset links are printed here.
process.env.RESEND_API_KEY = "";
// ...and never inherits the production CORS rule: the local web app must be able to call it.
process.env.CORS_ORIGIN = "*";
process.env.MAIL_FROM = "";
process.env.DEV_LOG_RESET_LINKS = "true";
process.env.APP_URL ??= "http://localhost:5173";
// Without real Pluggy credentials the demo simulates the Pluggy API (item below).
const MOCK_PLUGGY = !process.env.PLUGGY_CLIENT_ID;
if (MOCK_PLUGGY) {
  process.env.PLUGGY_CLIENT_ID = "demo";
  process.env.PLUGGY_CLIENT_SECRET = "demo";
}
const DEMO_ITEM_ID = "11111111-2222-4333-8444-555555555555";
// The chat is simulated too. DEMO_REAL_AI=true uses the Cloudflare keys of the local .env (only demo data is sent).
const MOCK_AI = process.env.DEMO_REAL_AI !== "true";
if (MOCK_AI) {
  process.env.AI_PROVIDER = "cloudflare";
  process.env.CLOUDFLARE_ACCOUNT_ID = "demo";
  process.env.CLOUDFLARE_AI_TOKEN = "demo";
}

const pg = await PGlite.create();
await new PGLiteSocketServer({ db: pg, port: PG_PORT, host: "127.0.0.1" }).start();

const { migrate } = await import("../src/migrate.js");
const { query } = await import("../src/db.js");
const { createApp } = await import("../src/server.js");
const { config } = await import("../src/config.js");

await migrate();

const hash = await bcrypt.hash("demo1234", 8);
const [ana] = await query<{ id: number }>(
  "insert into users (name, email, password_hash) values ('Ana', 'ana@demo.dev', $1) returning id",
  [hash],
);
const [bruno] = await query<{ id: number }>(
  "insert into users (name, email, password_hash) values ('Bruno', 'bruno@demo.dev', $1) returning id",
  [hash],
);
const [card] = await query<{ id: number }>(
  "insert into accounts (name, kind, owner_user_id) values ('Cartão', 'credit', $1) returning id",
  [ana.id],
);
const [bank] = await query<{ id: number }>(
  "insert into accounts (name, kind, owner_user_id) values ('Conta corrente', 'checking', $1) returning id",
  [ana.id],
);

const now = new Date();
const day = (d: number) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
if (MOCK_PLUGGY) {
  // A shared Pluggy Item: a credit card to import and a checking account to leave out.
  const accounts = [
    { id: "demo-card", type: "CREDIT", subtype: "CREDIT_CARD", name: "Cartão da família", owner: "MARIA SILVA", number: "5412 **** **** 4321" },
    { id: "demo-checking", type: "BANK", subtype: "CHECKING_ACCOUNT", name: "Conta corrente da família", owner: "MARIA SILVA", number: "1234/56789-0" },
  ];
  const iso = (d: number) => `${day(d)}T00:00:00.000Z`;
  const transactions: Record<string, unknown[]> = {
    "demo-card": [
      { id: "m1", description: "Supermercado Sol Loja 12", amount: 143.7, type: "DEBIT", date: iso(11), status: "POSTED" },
      { id: "m2", description: "Uber *Trip", amount: 31.5, type: "DEBIT", date: iso(12), status: "POSTED" },
      { id: "m3", description: "Amazon Prime", amount: 14.9, type: "DEBIT", date: iso(12), status: "POSTED" },
    ],
    "demo-checking": [
      { id: "m4", description: "SAQUE CAIXA ELETRONICO", amount: -300, type: "DEBIT", date: iso(11), status: "POSTED" },
      { id: "m5", description: "COMPRA DEBITO FARMACIA", amount: -58.4, type: "DEBIT", date: iso(12), status: "POSTED" },
    ],
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.host !== "api.pluggy.ai") return realFetch(input, init);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/auth") return json({ apiKey: "demo-key" });
    if (url.pathname === "/accounts") {
      return url.searchParams.get("itemId") === DEMO_ITEM_ID ? json({ results: accounts }) : json({ message: "not found" }, 404);
    }
    if (url.pathname === "/v2/transactions") {
      const results = transactions[url.searchParams.get("accountId") ?? ""] ?? [];
      return json({ results, next: null });
    }
    return json({}, 404);
  }) as typeof fetch;
}

if (MOCK_AI) {
  const nextFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.host !== "api.cloudflare.com") return nextFetch(input, init);
    const { messages, tools } = JSON.parse(init.body);
    const last = messages.at(-1);
    // no tools: the "what business is this?" question of the nickname box
    if (!tools) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      if (/erro/i.test(last.content)) return new Response("simulated failure", { status: 500 });
      const content = /sorveteria/i.test(last.content) ? "NAO SEI" : "Loja Sugerida";
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }));
    }
    // typing "erro" shows how the screen behaves when the provider fails
    if (last.role === "user" && /erro/i.test(last.content)) return new Response("simulated failure", { status: 500 });
    const call = (name: string, args: unknown) => ({ content: null, tool_calls: [{ id: "demo-1", function: { name, arguments: JSON.stringify(args) } }] });
    // asking for a spreadsheet searches the entries, so the file download can be tried
    const asked = messages.findLast((m: any) => m.role === "user");
    const wantsFile = /planilha|excel|arquivo|pdf|imagem|gr[aá]fico/i.test(asked?.content ?? "");
    const spent = last.role === "tool" ? JSON.parse(last.content).spent : undefined;
    const message =
      last.role === "tool"
        ? {
            content:
              spent === undefined
                ? "Resposta simulada do demo. Segue o arquivo."
                : `Resposta simulada do demo.
Gastos deste mês: R$ ${spent.toFixed(2).replace(".", ",")}.`,
          }
        : wantsFile
          ? call("search_transactions", { category: "Supermercado" })
          : call("month_totals", { month: day(1).slice(0, 7) });
    await new Promise((resolve) => setTimeout(resolve, 600));
    return new Response(JSON.stringify({ choices: [{ message }] }));
  }) as typeof fetch;
}

const cat = async (name: string) => (await query<{ id: number }>("select id from categories where name = $1", [name]))[0].id;

interface Row {
  d: number; desc: string; amount: number; category?: string; account: number; source: string;
  by?: number; shared?: boolean; status?: string; installment?: string; ref?: string;
}
const rows: Row[] = [
  { d: 1, desc: "SALARIO EMPRESA", amount: 7500, category: "Salário", account: bank.id, source: "ofx", ref: "o1" },
  { d: 2, desc: "SUPERMERCADO SOL LOJA 12", amount: -312.4, category: "Supermercado", account: card.id, source: "csv", ref: "c1", shared: true, by: ana.id },
  { d: 3, desc: "ATACADISTA CENTRAL", amount: -587.9, category: "Supermercado", account: card.id, source: "csv", ref: "c2", shared: true, by: bruno.id },
  { d: 3, desc: "SUPERMERCADO CENTRAL LOJA 3", amount: -249.9, category: "Supermercado", account: card.id, source: "csv", ref: "c3", installment: "2/3" },
  { d: 4, desc: "SORVETERIA POLAR", amount: -64.5, category: "Restaurante", account: card.id, source: "csv", ref: "c4" },
  { d: 5, desc: "UBER *TRIP", amount: -28.9, category: "Transporte", account: card.id, source: "csv", ref: "c5" },
  { d: 5, desc: "UBER ONE", amount: -21.9, category: "Transporte", account: card.id, source: "csv", ref: "c6" },
  { d: 6, desc: "NETFLIX.COM", amount: -55.9, category: "Streaming e serviços digitais", account: card.id, source: "csv", ref: "c7" },
  { d: 6, desc: "GOOGLE ONE", amount: -9.99, category: "Streaming e serviços digitais", account: card.id, source: "csv", ref: "c8" },
  { d: 7, desc: "UDEMY CURSO", amount: -199, category: "Educação", account: card.id, source: "csv", ref: "c9", installment: "4/12" },
  { d: 8, desc: "SEGURO CARTAO PROTEGIDO", amount: -18.5, category: "Seguros", account: card.id, source: "csv", ref: "c10" },
  { d: 9, desc: "IOF COMPRA INTERNACIONAL", amount: -4.21, category: "Internacional + IOF", account: card.id, source: "csv", ref: "c11" },
  { d: 9, desc: "FARMACIA CENTRAL", amount: -87.3, account: card.id, source: "csv", ref: "c12" },
  { d: 10, desc: "PAGAMENTO DE FATURA", amount: -2400, category: "Transferências e pagamento de fatura", account: bank.id, source: "ofx", ref: "o2" },
  { d: 10, desc: "PIX RECEBIDO FREELA", amount: 850, category: "Outras receitas", account: bank.id, source: "ofx", ref: "o3" },
  // manual entry that matches an imported row (see "Conciliação")
  { d: 4, desc: "Jantar sorveteria", amount: -64.5, category: "Restaurante", account: 0, source: "manual", shared: true, by: bruno.id },
  { d: 12, desc: "Condomínio", amount: -980, category: "Moradia", account: 0, source: "manual", status: "pending" },
];
for (const r of rows) {
  await query(
    `insert into transactions (account_id, date, description, amount, category_id, source, paid_by_user_id,
                               is_shared, status, installment, external_ref)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      r.account || null, day(r.d), r.desc, r.amount, r.category ? await cat(r.category) : null, r.source,
      r.by ?? ana.id, r.shared ?? false, r.status ?? "paid", r.installment ?? null, r.ref ? `demo:${r.ref}` : null,
    ],
  );
}

createApp().listen(config.port, () => {
  console.log(`Demo API on http://localhost:${config.port}  (ana@demo.dev / demo1234)`);
  console.log(MOCK_AI ? "The chat is simulated." : "The chat uses Cloudflare Workers AI.");
  if (MOCK_PLUGGY) console.log(`Pluggy is simulated. Try the Pluggy tab with itemId ${DEMO_ITEM_ID}`);
});
