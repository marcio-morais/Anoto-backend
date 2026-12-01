import { Router } from "express";
import { z } from "zod";
import { query } from "../db.js";
import { HttpError, idParam, wrap } from "../http.js";
import { loadNicknames } from "../nicknames.js";
import { normalizeText } from "../text.js";

export const nicknamesRouter = Router();

const body = z.object({
  // shorter patterns would rename far too much
  pattern: z.string().max(200).transform(normalizeText).pipe(z.string().min(3, "at least 3 letters or digits")),
  name: z.string().trim().min(1).max(100),
});

nicknamesRouter.get(
  "/nicknames",
  wrap(async (_req, res) => {
    res.json(await loadNicknames());
  }),
);

// the same pattern again renames
nicknamesRouter.post(
  "/nicknames",
  wrap(async (req, res) => {
    const { pattern, name } = body.parse(req.body);
    const [row] = await query(
      `insert into nicknames (pattern, name) values ($1, $2)
       on conflict (pattern) do update set name = excluded.name
       returning id, pattern, name`,
      [pattern, name],
    );
    res.status(201).json(row);
  }),
);

nicknamesRouter.delete(
  "/nicknames/:id",
  wrap(async (req, res) => {
    const rows = await query("delete from nicknames where id = $1 returning id", [idParam(req.params.id)]);
    if (!rows.length) throw new HttpError(404, "Apelido não encontrado");
    res.status(204).end();
  }),
);
