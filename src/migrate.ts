import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { applyDefaultLooks } from "./categoryLooks.js";
import { getPool, query } from "./db.js";
import { DEFAULT_CATEGORIES, DEFAULT_RULES } from "./seed.js";

export async function migrate(): Promise<void> {
  const schemaPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../sql/schema.sql");
  const schema = await readFile(schemaPath, "utf8");
  await query(schema);

  for (const cat of DEFAULT_CATEGORIES) {
    await query("insert into categories (name, type) values ($1, $2) on conflict (name) do nothing", [
      cat.name,
      cat.type,
    ]);
  }
  await applyDefaultLooks(query);
  for (const [pattern, categoryName] of DEFAULT_RULES) {
    await query(
      `insert into category_rules (pattern, category_id)
       select $1, id from categories where name = $2
       on conflict (pattern) do nothing`,
      [pattern, categoryName],
    );
  }
}

// `npm run migrate`
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  migrate()
    .then(async () => {
      console.log("Migration done.");
      await getPool().end();
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
