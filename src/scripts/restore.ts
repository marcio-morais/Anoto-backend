import { readFile } from "node:fs/promises";
import { restoreIntoEmpty } from "../backup.js";
import { config } from "../config.js";
import { getPool, query } from "../db.js";
import { migrate } from "../migrate.js";

// Usage: DATABASE_URL='<empty database>' npm run restore -- backup.json
const [file] = process.argv.slice(2);
if (!file) {
  console.error("Usage: npm run restore -- backup.json");
  process.exit(1);
}

try {
  const backup = JSON.parse((await readFile(file, "utf8")).replace(/^﻿/, ""));
  console.log(`Target database: ${new URL(config.databaseUrl).host}${new URL(config.databaseUrl).pathname}`);
  await migrate();
  await restoreIntoEmpty(backup);
  const [counts] = await query(
    `select (select count(*)::int from users) as users, (select count(*)::int from accounts) as accounts,
            (select count(*)::int from category_rules) as rules, (select count(*)::int from transactions) as transactions`,
  );
  console.log("Restored:", counts);
  console.log(`Users have no password yet. Set one with: npm run create-user -- "Name" email "password"`);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await getPool().end();
}
