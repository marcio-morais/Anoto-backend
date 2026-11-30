import { Router } from "express";
import { z } from "zod";
import { pickCategory, type Rule } from "../categorize.js";
import { COLOR_KEYS, ICON_KEYS } from "../categoryLooks.js";
import { query } from "../db.js";
import { HttpError, idParam, wrap } from "../http.js";
import { normalizeText } from "../text.js";

export const categoriesRouter = Router();

/** Rules that may assign a category: those of hidden categories are kept but not applied. */
export async function loadRules(): Promise<Rule[]> {
  return query<Rule>(
    `select r.pattern, r.category_id as "categoryId"
     from category_rules r join categories c on c.id = r.category_id where not c.hidden`,
  );
}

const looks = { icon: z.enum(ICON_KEYS).optional(), color: z.enum(COLOR_KEYS).optional() };
const categoryName = z.string().trim().min(1).max(80);
const CATEGORY_FIELDS = "id, name, type, icon, color, hidden";

categoriesRouter.post(
  "/categories",
  wrap(async (req, res) => {
    const body = z
      .object({ name: categoryName, type: z.enum(["expense", "income", "transfer"]), ...looks })
      .parse(req.body);
    const [row] = await query(
      `insert into categories (name, type, icon, color) values ($1, $2, $3, $4)
       on conflict (name) do nothing returning ${CATEGORY_FIELDS}`,
      [body.name, body.type, body.icon ?? null, body.color ?? null],
    );
    if (!row) throw new HttpError(409, "A category with this name already exists");
    res.status(201).json(row);
  }),
);

categoriesRouter.patch(
  "/categories/:id",
  wrap(async (req, res) => {
    const id = idParam(req.params.id);
    const body = z.object({ name: categoryName.optional(), hidden: z.boolean().optional(), ...looks }).parse(req.body);
    if (Object.values(body).every((v) => v === undefined)) throw new HttpError(400, "Nothing to update");
    try {
      const [row] = await query(
        `update categories set name = coalesce($2, name), icon = coalesce($3, icon), color = coalesce($4, color),
                hidden = coalesce($5, hidden)
         where id = $1 returning ${CATEGORY_FIELDS}`,
        [id, body.name ?? null, body.icon ?? null, body.color ?? null, body.hidden ?? null],
      );
      if (!row) throw new HttpError(404, "Category not found");
      res.json(row);
    } catch (err) {
      if ((err as { code?: string }).code === "23505") throw new HttpError(409, "A category with this name already exists");
      throw err;
    }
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
