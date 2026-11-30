import { Router } from "express";
import { z } from "zod";
import { pickCategory, type Rule } from "../categorize.js";
import { query } from "../db.js";
import { HttpError, idParam, wrap } from "../http.js";
import { normalizeText } from "../text.js";

export const categoriesRouter = Router();

export async function loadRules(): Promise<Rule[]> {
  return query<Rule>('select pattern, category_id as "categoryId" from category_rules');
}

categoriesRouter.post(
  "/categories",
  wrap(async (req, res) => {
    const body = z
      .object({ name: z.string().min(1).max(80), type: z.enum(["expense", "income", "transfer"]) })
      .parse(req.body);
    const [row] = await query(
      `insert into categories (name, type) values ($1, $2)
       on conflict (name) do nothing returning id, name, type`,
      [body.name.trim(), body.type],
    );
    if (!row) throw new HttpError(409, "A category with this name already exists");
    res.status(201).json(row);
  }),
);

categoriesRouter.delete(
  "/categories/:id",
  wrap(async (req, res) => {
    await query("delete from categories where id = $1", [idParam(req.params.id)]);
    res.status(204).end();
  }),
);

categoriesRouter.get(
  "/rules",
  wrap(async (_req, res) => {
    res.json(
      await query(
        `select r.id, r.pattern, r.category_id as "categoryId", c.name as "categoryName"
         from category_rules r join categories c on c.id = r.category_id
         order by c.name, r.pattern`,
      ),
    );
  }),
);

categoriesRouter.post(
  "/rules",
  wrap(async (req, res) => {
    const body = z.object({ pattern: z.string().min(1).max(100), categoryId: z.number().int() }).parse(req.body);
    const pattern = normalizeText(body.pattern);
    if (!pattern) throw new HttpError(400, "Pattern must contain letters or digits");
    const [row] = await query(
      `insert into category_rules (pattern, category_id) values ($1, $2)
       on conflict (pattern) do update set category_id = excluded.category_id
       returning id, pattern, category_id as "categoryId"`,
      [pattern, body.categoryId],
    );
    res.status(201).json(row);
  }),
);

categoriesRouter.delete(
  "/rules/:id",
  wrap(async (req, res) => {
    await query("delete from category_rules where id = $1", [idParam(req.params.id)]);
    res.status(204).end();
  }),
);

/** Applies the rules to every transaction that has no category yet. */
categoriesRouter.post(
  "/rules/apply",
  wrap(async (_req, res) => {
    const rules = await loadRules();
    const rows = await query<{ id: number; description: string }>(
      "select id, description from transactions where category_id is null",
    );
    let updated = 0;
    for (const row of rows) {
      const categoryId = pickCategory(row.description, rules);
      if (categoryId) {
        await query("update transactions set category_id = $2, updated_at = now() where id = $1", [row.id, categoryId]);
        updated++;
      }
    }
    res.json({ checked: rows.length, updated });
  }),
);
