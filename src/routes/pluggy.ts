import { Router } from "express";
import { z } from "zod";
import { config } from "../config.js";
import { query } from "../db.js";
import { HttpError, wrap } from "../http.js";
import { PluggyError, accountKind, fetchAccounts, fetchTransactions, syncAll, toSignedAmount } from "../pluggy.js";

export const pluggyRouter = Router();

const uuid = z.guid();

function asHttpError(err: unknown): never {
  if (err instanceof PluggyError) throw new HttpError(err.status === 404 ? 404 : err.status === 503 ? 503 : 502, err.message);
  throw err;
}

pluggyRouter.get(
  "/pluggy/items",
  wrap(async (_req, res) => {
    const items = await query(
      `select i.item_id as "itemId", i.label, i.owner_user_id as "ownerUserId", u.name as "ownerName",
              i.last_synced_at as "lastSyncedAt", i.last_sync_status as "lastSyncStatus"
       from pluggy_items i join users u on u.id = i.owner_user_id order by i.label`,
    );
    res.json({ configured: config.pluggy.configured, items });
  }),
);

/** Lists the accounts of an Item (before saving it), so the user can choose which ones to sync. */
pluggyRouter.get(
  "/pluggy/items/:itemId/accounts",
  wrap(async (req, res) => {
    try {
      const accounts = await fetchAccounts(uuid.parse(req.params.itemId));
      res.json(
        accounts.map((a) => ({
          id: a.id,
          name: a.name,
          type: a.type,
          subtype: a.subtype ?? null,
          kind: accountKind(a),
          owner: a.owner?.trim() || null,
          last4: a.number ? a.number.replace(/\D/g, "").slice(-4) || null : null,
        })),
      );
    } catch (err) {
      asHttpError(err);
    }
  }),
);

pluggyRouter.post(
  "/pluggy/items",
  wrap(async (req, res) => {
    const body = z
      .object({
        itemId: uuid,
        label: z.string().min(1).max(80),
        ownerUserId: z.number().int().optional(),
        // Pluggy account ids to import. Omitted = all accounts of the Item.
        syncAccountIds: z.array(z.string()).optional(),
      })
      .parse(req.body);
    // Verify the item exists and is readable with our credentials before saving it.
    let accounts;
    try {
      accounts = await fetchAccounts(body.itemId);
    } catch (err) {
      asHttpError(err);
    }
    const ownerId = body.ownerUserId ?? req.user!.id;
    await query(
      `insert into pluggy_items (item_id, owner_user_id, label) values ($1, $2, $3)
       on conflict (item_id) do update set label = excluded.label, owner_user_id = excluded.owner_user_id`,
      [body.itemId, ownerId, body.label],
    );
    for (const acc of accounts!) {
      const enabled = body.syncAccountIds ? body.syncAccountIds.includes(acc.id) : true;
      const kind = accountKind(acc);
      await query(
        `insert into accounts (name, kind, owner_user_id, pluggy_account_id, pluggy_item_id, sync_enabled)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (pluggy_account_id) do update set
           pluggy_item_id = excluded.pluggy_item_id, sync_enabled = excluded.sync_enabled`,
        [acc.name, kind, ownerId, acc.id, body.itemId, enabled],
      );
    }
    res.status(201).json({
      itemId: body.itemId,
      accounts: accounts!.map((a) => ({
        id: a.id,
        name: a.name,
        type: a.type,
        sync: body.syncAccountIds ? body.syncAccountIds.includes(a.id) : true,
      })),
    });
  }),
);

pluggyRouter.delete(
  "/pluggy/items/:itemId",
  wrap(async (req, res) => {
    // Transactions already imported are kept.
    await query("delete from pluggy_items where item_id = $1", [uuid.parse(req.params.itemId)]);
    res.status(204).end();
  }),
);

pluggyRouter.post(
  "/pluggy/sync",
  wrap(async (req, res) => {
    const body = z
      .object({ itemId: uuid.optional(), days: z.number().int().min(1).max(730).default(90) })
      .parse(req.body ?? {});
    try {
      res.json({ results: await syncAll(body.days, body.itemId) });
    } catch (err) {
      asHttpError(err);
    }
  }),
);

/** Shows what Pluggy returns and how it is normalized, to double check signs before trusting the data. */
pluggyRouter.get(
  "/pluggy/debug/:itemId",
  wrap(async (req, res) => {
    const itemId = uuid.parse(req.params.itemId);
    try {
      const accounts = await fetchAccounts(itemId);
      const out = [];
      for (const acc of accounts) {
        const from = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
        const txs = (await fetchTransactions(acc.id, from)).slice(0, 5);
        const kind = accountKind(acc);
        out.push({
          account: { id: acc.id, name: acc.name, type: acc.type, subtype: acc.subtype, kind },
          sample: txs.map((t) => ({
            description: t.description,
            pluggyAmount: t.amount,
            pluggyType: t.type,
            storedAs: toSignedAmount(t, kind),
          })),
        });
      }
      res.json(out);
    } catch (err) {
      asHttpError(err);
    }
  }),
);
