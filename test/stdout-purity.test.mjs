import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.resolve(__dirname, "..", "src", "server.mjs");

test("stdout 纯净：日志全走 stderr，stdout 仅包含合法 JSON-RPC 帧", async () => {
  const child = spawn(process.execPath, [serverPath], {
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => {
    stdout += d.toString();
  });
  child.stderr.on("data", (d) => {
    stderr += d.toString();
  });

  const initReq = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test", version: "0.0.1" },
    },
  });
  child.stdin.write(`${initReq}\n`);

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("等待 initialize 响应超时")), 8000);
    child.stdout.on("data", () => {
      if (stdout.includes("\n")) {
        clearTimeout(timer);
        resolve();
      }
    });
  });

  child.kill("SIGTERM");

  const lines = stdout
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  assert.ok(lines.length >= 1, "应至少返回一条 JSON-RPC 响应");
  for (const line of lines) {
    const parsed = JSON.parse(line);
    assert.equal(parsed.jsonrpc, "2.0");
  }
  assert.match(stderr, /\[sapbuddy-mcp\]/);
});
