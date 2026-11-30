import { Router } from "express";
import { z } from "zod";
import { config } from "../config.js";
import { query } from "../db.js";
import { HttpError, idParam, wrap } from "../http.js";

export const metaRouter = Router();

/** Everything the UI needs for dropdowns. */
metaRouter.get(
  "/meta",
  wrap(async (_req, res) => {
    const [users, categories, accounts] = await Promise.all([
      query("select id, name from users order by id"),
      query("select id, name, type, icon, color, hidden from categories order by type, name"),
      query(
        // the connection is null for manual accounts and for the ones whose Pluggy Item was removed
        `select a.id, a.name, a.kind, a.owner_user_id as "ownerUserId", a.pluggy_account_id is not null as "fromPluggy",
                a.sync_enabled as "syncEnabled", i.item_id as "connectionId", i.label as "connection"
         from accounts a left join pluggy_items i on i.item_id = a.pluggy_item_id
         order by a.name`,
      ),
    ]);
    res.json({ users, categories, accounts, chatEnabled: config.ai.configured });
  }),
);

const accountBody = z.object({
  name: z.string().min(1).max(100),
  kind: z.enum(["checking", "savings", "credit", "cash", "other"]),
  ownerUserId: z.number().int().nullable().optional(),
  syncEnabled: z.boolean().optional(),
});

metaRouter.post(
  "/accounts",
  wrap(async (req, res) => {
    const body = accountBody.parse(req.body);
    const [row] = await query(
      `insert into accounts (name, kind, owner_user_id) values ($1, $2, $3)
       returning id, name, kind, owner_user_id as "ownerUserId", false as "fromPluggy", true as "syncEnabled"`,
      [body.name, body.kind, body.ownerUserId ?? req.user!.id],
    );
    res.status(201).json(row);
  }),
);

metaRouter.patch(
  "/accounts/:id",
  wrap(async (req, res) => {
    const id = idParam(req.params.id);
    const body = accountBody.partial().parse(req.body);
    const [row] = await query(
      `update accounts set
         name = coalesce($2, name),
         kind = coalesce($3, kind),
         owner_user_id = case when $4::boolean then $5 else owner_user_id end,
         sync_enabled = coalesce($6, sync_enabled)
       where id = $1
       returning id, name, kind, owner_user_id as "ownerUserId", pluggy_account_id is not null as "fromPluggy",
                 sync_enabled as "syncEnabled"`,
      [id, body.name ?? null, body.kind ?? null, body.ownerUserId !== undefined, body.ownerUserId ?? null, body.syncEnabled ?? null],
    );
    if (!row) throw new HttpError(404, "Account not found");
    res.json(row);
  }),
);
