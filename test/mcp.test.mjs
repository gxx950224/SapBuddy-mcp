import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  tools,
  __setConfigForTest,
  __setClientFactoryForTest,
} from "../lib/tools.bundle.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.resolve(__dirname, "..", "src", "server.mjs");

async function callServer(env, requests) {
  const child = spawn(process.execPath, [serverPath], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let buf = "";
  const responses = new Map();
  let waiters = [];

  child.stdout.on("data", (chunk) => {
    buf += chunk.toString();
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined) {
        responses.set(msg.id, msg);
        for (const w of waiters) w();
      }
    }
  });

  const sendAndWait = (req) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`请求 ${req.method} 超时`)), 8000);
      const check = () => {
        if (responses.has(req.id)) {
          clearTimeout(timer);
          waiters = waiters.filter((w) => w !== check);
          resolve(responses.get(req.id));
        }
      };
      waiters.push(check);
      child.stdin.write(`${JSON.stringify(req)}\n`);
    });

  try {
    await sendAndWait({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "test", version: "0.0.1" },
      },
    });
    const out = [];
    for (const r of requests) {
      out.push(await sendAndWait(r));
    }
    return out;
  } finally {
    child.kill("SIGTERM");
  }
}

test("默认只读模式暴露 35 个工具（含 3 个调试工具 + 切换连接），开启写模式暴露全部 45 个工具", async () => {
  const [roList] = await callServer({}, [{ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }]);
  assert.equal(roList.result.tools.length, 35);

  const [rwList] = await callServer(
    { SAPBUDDY_ENABLE_WRITE: "1" },
    [{ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }],
  );
  assert.equal(rwList.result.tools.length, 45);
  assert.ok(roList.result.tools.find((t) => t.name === "switch_sap_connection"), "应暴露 switch_sap_connection");

  for (const dbgName of ["abap_debug_run", "abap_debug_session", "abap_debug_control"]) {
    assert.ok(roList.result.tools.find((t) => t.name === dbgName), `默认模式应暴露调试工具 ${dbgName}`);
  }
  const dbgRun = roList.result.tools.find((t) => t.name === "abap_debug_run");
  for (const key of ["programName", "objectType", "breakpoints", "selectionParams", "variant", "runnerProgram", "afterStop"]) {
    assert.ok(key in dbgRun.inputSchema.properties, `abap_debug_run 应包含参数 ${key}`);
  }

  const dumpTool = roList.result.tools.find((t) => t.name === "analyze_abap_dumps");
  assert.ok(dumpTool, "只读模式应暴露 analyze_abap_dumps");
  assert.match(dumpTool.description, /SNAP/);
  for (const key of ["action", "dumpId", "date", "fromTime", "toTime", "hoursBack", "sapTimeZoneOffset", "user", "timeoutMs"]) {
    assert.ok(key in dumpTool.inputSchema.properties, `analyze_abap_dumps 应包含参数 ${key}`);
  }
});

test("未配置 SAP_URL 时 fail-closed 不读本地凭证", async () => {
  const [res] = await callServer({}, [
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "analyze_abap_dumps", arguments: { action: "list_dumps" } },
    },
  ]);
  assert.equal(res.result.isError, true);
  assert.match(res.result.content[0].text, /尚未配置可用的 SAP 连接/);
});

test("新版 analyze_abap_dumps：SNAP 直查列表 + snap: dumpId 走 ADT 标准详情", async () => {
  const dumpTool = tools.find((t) => t.name === "analyze_abap_dumps");
  assert.ok(dumpTool);

  const sqlCalls = [];
  const httpCalls = [];
  const mockClient = {
    login: async () => undefined,
    runQuery: async (sql) => {
      sqlCalls.push(sql);
      if (sql.includes("SEQNO = '000'")) {
        return {
          values: [
            {
              DATUM: "2026-12-01",
              UZEIT: "095529",
              AHOST: "sapapp01_DEV_00",
              UNAME: "SAPUSER",
              MANDT: "200",
              MODNO: 49,
              SEQNO: "000",
              FLIST: "FC015RAISE_EXCEPTIONAP010SAPLVVSRCHAI010LVVSRCHU01AL00231",
            },
          ],
        };
      }
      return {
        values: [
          {
            DATUM: "2026-12-01",
            UZEIT: "095529",
            AHOST: "sapapp01_DEV_00",
            UNAME: "SAPUSER",
            MANDT: "200",
            MODNO: 49,
            SEQNO: "000",
            FLIST: "FC015RAISE_EXCEPTIONAP010SAPLVVSRCHAI010LVVSRCHU01AL00231",
          },
        ],
      };
    },
    httpClient: {
      request: async (reqPath) => {
        httpCalls.push(reqPath);
        if (reqPath.startsWith("/sap/bc/adt/runtime/dump/") && reqPath.endsWith("/formatted")) {
          return { body: 'Short Text\nException condition "DAY_IN_NO_DATE" triggered\n' };
        }
        throw new Error(`unexpected path: ${reqPath}`);
      },
    },
  };

  __setConfigForTest({
    connections: [
      {
        id: "workbuddy",
        name: "DEV-200",
        url: "https://sap.example.com:44300",
        client: "200",
        username: "U",
        password: "P",
        sapTimeZoneOffset: "+08:00",
        security: { readOnly: true },
      },
    ],
    security: { readOnly: true },
  });
  __setClientFactoryForTest(() => mockClient);

  try {
    const listOut = await dumpTool.execute({
      action: "list_dumps",
      date: "2026-12-01",
      fromTime: "09:00",
      toTime: "10:00",
    });
    assert.equal(sqlCalls.length, 1);
    assert.match(sqlCalls[0], /FROM SNAP/i);
    assert.match(listOut, /RAISE_EXCEPTION/);
    const m = listOut.match(/dumpId:\s*(\S+)/);
    assert.ok(m, "列表应返回 snap1| dumpId");
    assert.match(m[1], /^snap1\|/);

    const detailOut = await dumpTool.execute({
      action: "analyze_dump",
      dumpId: m[1],
    });
    assert.match(detailOut, /Dump 标准详情（ADT）/);
    assert.match(detailOut, /DAY_IN_NO_DATE/);
    assert.ok(httpCalls.some((p) => p.includes("/sap/bc/adt/runtime/dump/") && p.endsWith("/formatted")));
  } finally {
    __setClientFactoryForTest(null);
    __setConfigForTest({ connections: [], security: { readOnly: true } });
  }
});
