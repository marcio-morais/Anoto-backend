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

test("the demo answers the chat with a simulated model, even if the environment has real keys", async () => {
  const port = "3978";
  const child = spawn(process.execPath, ["--import", "tsx", "test/demo-server.ts"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, PORT: port, DEMO_PG_PORT: "54978", CLOUDFLARE_ACCOUNT_ID: "real-account", CLOUDFLARE_AI_TOKEN: "real-token" },
    stdio: "ignore",
  });
  const call = async (path: string, body?: unknown, token?: string) => {
    const res = await fetch(`http://localhost:${port}${path}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: (await res.json()) as any };
  };
  try {
    let up = false;
    for (let i = 0; i < 100 && !up; i++) {
      up = await call("/health").then(() => true, () => false);
      if (!up) await new Promise((r) => setTimeout(r, 200));
    }
    const { data } = await call("/api/auth/login", { email: "ana@demo.dev", password: "demo1234" });
    const res = await call("/api/chat", { messages: [{ role: "user", content: "quanto gastei?" }] }, data.token);
    assert.equal(res.status, 200);
    assert.match(res.data.answer, /simulada/);
    assert.equal(res.data.queries.length, 1);
    const failing = await call("/api/chat", { messages: [{ role: "user", content: "simular erro" }] }, data.token);
    assert.equal(failing.status, 502);
  } finally {
    child.kill();
  }
});
