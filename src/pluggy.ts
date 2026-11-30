import { config } from "./config.js";
import { pickCategory } from "./categorize.js";
import { query, withTx } from "./db.js";
import { loadRules } from "./routes/categories.js";

const BASE_URL = "https://api.pluggy.ai";

export class PluggyError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

// ---- API client -----------------------------------------------------------------------------

let cachedKey: { key: string; expiresAt: number } | null = null;

async function getApiKey(force = false): Promise<string> {
  if (!force && cachedKey && cachedKey.expiresAt > Date.now()) return cachedKey.key;
  if (!config.pluggy.configured) {
    throw new PluggyError(503, "PLUGGY_CLIENT_ID / PLUGGY_CLIENT_SECRET are not configured on the server");
  }
  const res = await fetch(`${BASE_URL}/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clientId: config.pluggy.clientId, clientSecret: config.pluggy.clientSecret }),
  });
  if (!res.ok) throw new PluggyError(res.status, `Pluggy auth failed (${res.status}). Check the client id/secret.`);
  const { apiKey } = (await res.json()) as { apiKey: string };
  // Pluggy API keys last 2 hours
  cachedKey = { key: apiKey, expiresAt: Date.now() + 100 * 60 * 1000 };
  return apiKey;
}

async function pluggyGet<T>(path: string, params: Record<string, string | number | undefined> = {}): Promise<T> {
  const url = new URL(`${BASE_URL}${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));

  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, { headers: { "X-API-KEY": await getApiKey(attempt > 0) } });
    if ((res.status === 401 || res.status === 403) && attempt === 0) continue; // expired key, refresh once
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new PluggyError(res.status, `Pluggy ${path} failed (${res.status}) ${body.slice(0, 200)}`);
    }
    return (await res.json()) as T;
  }
  throw new PluggyError(401, "Pluggy rejected the credentials");
}

export interface PluggyAccount {
  id: string;
  type: string; // BANK | CREDIT
  subtype?: string; // CHECKING_ACCOUNT | SAVINGS_ACCOUNT | CREDIT_CARD
  name: string;
  marketingName?: string | null;
  number?: string | null;
  owner?: string | null; // cardholder / account holder name
  balance?: number;
}

export interface PluggyTransaction {
  id: string;
  description: string;
  descriptionRaw?: string | null;
  amount: number;
  date: string;
  type?: "DEBIT" | "CREDIT";
  status?: "POSTED" | "PENDING";
  creditCardMetadata?: { installmentNumber?: number; totalInstallments?: number } | null;
}

export async function fetchAccounts(itemId: string): Promise<PluggyAccount[]> {
  const data = await pluggyGet<{ results: PluggyAccount[] }>("/accounts", { itemId });
  return data.results;
}

export async function fetchTransactions(accountId: string, from: string): Promise<PluggyTransaction[]> {
  // GET /v2/transactions is cursor-paginated; `next` is a ready-to-use query string, null on the last page.
  // The legacy GET /transactions (page/totalPages) now answers 410.
  const all: PluggyTransaction[] = [];
  let data = await pluggyGet<{ results: PluggyTransaction[]; next: string | null }>("/v2/transactions", {
    accountId,
    dateFrom: from,
  });
  all.push(...data.results);
  const seen = new Set<string>();
  while (data.next && !seen.has(data.next)) {
    seen.add(data.next);
    data = await pluggyGet<{ results: PluggyTransaction[]; next: string | null }>(`/v2/transactions${data.next}`);
    all.push(...data.results);
  }
  return all;
}

// ---- Mapping --------------------------------------------------------------------------------

/**
 * Normalizes a Pluggy amount to this app's convention (negative = money out).
 * Pluggy's `type` says which direction the money moved (DEBIT = out, CREDIT = in), so it is
 * trusted over the sign, which differs between bank accounts and credit cards.
 * Without `type`: bank accounts keep their sign, credit cards are inverted (a purchase is positive there).
 */
export function toSignedAmount(tx: Pick<PluggyTransaction, "amount" | "type">, kind: ReturnType<typeof accountKind>): number {
  const magnitude = Math.abs(tx.amount);
  let signed: number;
  if (tx.type === "DEBIT") signed = -magnitude;
  else if (tx.type === "CREDIT") signed = magnitude;
  else signed = kind === "credit" ? -tx.amount : tx.amount;
  return Math.round(signed * 100) / 100;
}

export function accountKind(acc: Pick<PluggyAccount, "type" | "subtype">): "checking" | "savings" | "credit" | "other" {
  if (acc.type === "CREDIT" || acc.subtype === "CREDIT_CARD") return "credit";
  if (acc.type === "BANK") return acc.subtype === "SAVINGS_ACCOUNT" ? "savings" : "checking";
  return "other";
}

function installmentOf(tx: PluggyTransaction): string | null {
  const meta = tx.creditCardMetadata;
  if (meta?.installmentNumber && meta.totalInstallments && meta.totalInstallments > 1) {
    return `${meta.installmentNumber}/${meta.totalInstallments}`;
  }
  return null;
}

// ---- Sync -----------------------------------------------------------------------------------

export interface ItemSyncResult {
  itemId: string;
  label: string;
  ok: boolean;
  accounts: number;
  skippedAccounts: number;
  inserted: number;
  updated: number;
  error?: string;
}

interface ItemRow {
  item_id: string;
  owner_user_id: number;
  label: string;
}

export async function syncItem(item: ItemRow, days: number): Promise<ItemSyncResult> {
  const result: ItemSyncResult = { itemId: item.item_id, label: item.label, ok: true, accounts: 0, skippedAccounts: 0, inserted: 0, updated: 0 };
  try {
    const from = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
    const rules = await loadRules();
    const accounts = await fetchAccounts(item.item_id);
    result.accounts = accounts.length;

    for (const acc of accounts) {
      const kind = accountKind(acc);
      const [row] = await query<{ id: number; sync_enabled: boolean }>(
        `insert into accounts (name, kind, owner_user_id, pluggy_account_id, pluggy_item_id)
         values ($1, $2, $3, $4, $5)
         on conflict (pluggy_account_id) do update set pluggy_item_id = excluded.pluggy_item_id
         returning id, sync_enabled`,
        [acc.name, kind === "other" ? "other" : kind, item.owner_user_id, acc.id, item.item_id],
      );
      if (!row.sync_enabled) {
        result.skippedAccounts++;
        continue;
      }
      const txs = await fetchTransactions(acc.id, from);

      await withTx(async (client) => {
        for (const tx of txs) {
          const description = (tx.description || tx.descriptionRaw || "").replace(/\s+/g, " ").trim();
          if (!description) continue;
          const res = await client.query(
            `insert into transactions
               (account_id, date, description, amount, category_id, source, paid_by_user_id,
                status, installment, external_ref, raw)
             values ($1, $2, $3, $4, $5, 'pluggy', $6, $7, $8, $9, $10)
             on conflict (external_ref) where external_ref is not null do update set
               date = excluded.date, description = excluded.description, amount = excluded.amount,
               status = excluded.status, installment = excluded.installment, raw = excluded.raw,
               updated_at = now()
             returning (xmax = 0) as inserted`,
            [
              row.id,
              tx.date.slice(0, 10),
              description,
              toSignedAmount(tx, kind),
              pickCategory(description, rules),
              item.owner_user_id,
              tx.status === "PENDING" ? "pending" : "paid",
              installmentOf(tx),
              `pluggy:${tx.id}`,
              JSON.stringify(tx),
            ],
          );
          if (res.rows[0]?.inserted) result.inserted++;
          else result.updated++;
        }
      });
    }
    await query("update pluggy_items set last_synced_at = now(), last_sync_status = 'ok' where item_id = $1", [item.item_id]);
  } catch (err) {
    result.ok = false;
    result.error = err instanceof Error ? err.message : String(err);
    await query("update pluggy_items set last_sync_status = $2 where item_id = $1", [
      item.item_id,
      `error: ${result.error}`.slice(0, 300),
    ]);
  }
  return result;
}

export async function syncAll(days: number, onlyItemId?: string): Promise<ItemSyncResult[]> {
  const items = await query<ItemRow>(
    `select item_id, owner_user_id, label from pluggy_items ${onlyItemId ? "where item_id = $1" : ""} order by label`,
    onlyItemId ? [onlyItemId] : [],
  );
  const results: ItemSyncResult[] = [];
  for (const item of items) results.push(await syncItem(item, days));
  return results;
}
