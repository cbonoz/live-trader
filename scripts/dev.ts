#!/usr/bin/env bun
/**
 * Runs the API/realtime server (Bun + Elysia, watch mode) and the Vite dev server together.
 * Server defaults: http://127.0.0.1:4310 · Web dev: http://127.0.0.1:5173 (proxies /api, /ws, health endpoints).
 */
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const env = { ...process.env };

const server = Bun.spawn(["bun", "--watch", "apps/server/src/index.ts"], {
  cwd: root,
  env,
  stdout: "inherit",
  stderr: "inherit",
  stdin: "inherit",
});

const web = Bun.spawn(["bun", "run", "dev"], {
  cwd: join(root, "apps/web"),
  env,
  stdout: "inherit",
  stderr: "inherit",
  stdin: "inherit",
});

let stopping = false;
const stop = (code = 0) => {
  if (stopping) return;
  stopping = true;
  try {
    server.kill();
  } catch {
    // ignore
  }
  try {
    web.kill();
  } catch {
    // ignore
  }
  setTimeout(() => process.exit(code), 150);
};

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));

const first = await Promise.race([server.exited.then((c) => ({ who: "server", code: c })), web.exited.then((c) => ({ who: "web", code: c }))]);
if (!stopping) {
  console.error(`[dev] ${first.who} exited with code ${first.code}`);
  stop(first.code || 1);
}
