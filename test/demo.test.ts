import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

test("the demo accepts the local web app even when the environment points CORS at production", async () => {
  const port = "3977";
  const child = spawn(process.execPath, ["--import", "tsx", "test/demo-server.ts"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, PORT: port, DEMO_PG_PORT: "54977", CORS_ORIGIN: "https://app.example" },
    stdio: "ignore",
  });
  try {
    let res: Response | null = null;
    for (let i = 0; i < 100 && !res; i++) {
      res = await fetch(`http://localhost:${port}/health`, { headers: { Origin: "http://localhost:5173" } }).catch(() => null);
      if (!res) await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(res, "demo did not start");
    assert.equal(res.headers.get("access-control-allow-origin"), "http://localhost:5173");
  } finally {
    child.kill();
  }
});
