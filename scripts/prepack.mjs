#!/usr/bin/env node
/**
 * npm pack / publish 前置校验：
 *  1. lib/tools.bundle.mjs 存在且可正常 ESM 导入
 *  2. 必需导出齐全，工具总数 >= 41，analyze_abap_dumps 具备新版 SNAP/时间窗字段
 *  3. src/server.mjs 的 VERSION 与 package.json 一致
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const pkg = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8"));
const serverSrc = readFileSync(path.join(rootDir, "src", "server.mjs"), "utf8");
const verMatch = serverSrc.match(/const VERSION = "([^"]+)"/);
if (!verMatch || verMatch[1] !== pkg.version) {
  throw new Error(
    `prepack 失败：src/server.mjs VERSION (${verMatch?.[1] ?? "缺失"}) 与 package.json version (${pkg.version}) 不一致`,
  );
}

const bundlePath = path.join(rootDir, "lib", "tools.bundle.mjs");
if (!existsSync(bundlePath)) {
  throw new Error("prepack 失败：缺少 lib/tools.bundle.mjs，请先运行 npm run build");
}

const mod = await import(pathToFileURL(bundlePath).href);
const requiredExports = [
  "tools",
  "getConfig",
  "resolveReadOnly",
  "__setConfigForTest",
  "assertDevClient",
  "withConnMutex",
  "isConnectionDirty",
  "markConnectionDirty",
  "extractObjectNames",
  "appendAudit",
  "resolveConnectionId",
  "isWriteTool",
  "isReadOnly",
];
for (const name of requiredExports) {
  if (!(name in mod)) {
    throw new Error(`prepack 失败：lib/tools.bundle.mjs 缺少导出 ${name}`);
  }
}

if (!Array.isArray(mod.tools) || mod.tools.length < 41) {
  throw new Error(`prepack 失败：工具数量异常 (${mod.tools?.length ?? 0})`);
}

const dumpTool = mod.tools.find((t) => t.name === "analyze_abap_dumps");
const props = dumpTool?.inputSchema?.properties ?? {};
for (const field of ["date", "fromTime", "toTime", "hoursBack", "sapTimeZoneOffset", "user", "timeoutMs"]) {
  if (!(field in props)) {
    throw new Error(`prepack 失败：analyze_abap_dumps 缺少新版字段 ${field}`);
  }
}

console.log(`[prepack] 校验通过：sapbuddy-mcp@${pkg.version}，${mod.tools.length} 个工具`);
