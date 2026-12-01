import cors from "cors";
import cron from "node-cron";
import express from "express";
import { authRouter, requireAuth } from "./auth.js";
import { config } from "./config.js";
import { errorHandler } from "./http.js";
import { migrate } from "./migrate.js";
import { syncAll } from "./pluggy.js";
import { categoriesRouter } from "./routes/categories.js";
import { chatRouter } from "./routes/chat.js";
import { dataRouter } from "./routes/data.js";
import { exportRouter } from "./routes/export.js";
import { importRouter } from "./routes/import.js";
import { metaRouter } from "./routes/meta.js";
import { nicknamesRouter } from "./routes/nicknames.js";
import { pluggyRouter } from "./routes/pluggy.js";
import { reconcileRouter } from "./routes/reconcile.js";
import { summaryRouter } from "./routes/summary.js";
import { transactionsRouter } from "./routes/transactions.js";

export function createApp() {
  const app = express();
  app.set("trust proxy", 1); // Railway sits behind a proxy
  app.use(cors({ origin: config.corsOrigin === "*" ? true : config.corsOrigin.split(",").map((s) => s.trim()) }));
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.use("/api/auth", authRouter);

  const api = express.Router();
  api.use(requireAuth);
  api.use(metaRouter);
  api.use(categoriesRouter);
  api.use(nicknamesRouter);
  api.use(transactionsRouter);
  api.use(importRouter);
  api.use(reconcileRouter);
  api.use(summaryRouter);
  api.use(pluggyRouter);
  api.use(exportRouter);
  api.use(dataRouter);
  api.use(chatRouter);
  app.use("/api", api);

  app.use(errorHandler);
  return app;
}

async function main() {
  if (config.autoMigrate) await migrate();
  const app = createApp();
  app.listen(config.port, () => console.log(`API listening on :${config.port}`));

  if (config.enableCron && config.pluggy.configured) {
    // Meu Pluggy refreshes every 24h, so one daily sync is enough. It looks back 30 days so that a few days
    // (or weeks) of downtime fill themselves in; rows already imported are only updated.
    cron.schedule(
      "0 6 * * *",
      () => {
        syncAll(30).then(
          (results) => console.log("Pluggy daily sync", JSON.stringify(results)),
          (err) => console.error("Pluggy daily sync failed", err),
        );
      },
      { timezone: "America/Sao_Paulo" },
    );
    console.log("Daily Pluggy sync scheduled for 06:00 America/Sao_Paulo");
  }
}

import { fileURLToPath } from "node:url";
import path from "node:path";
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
