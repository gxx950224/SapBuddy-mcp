#!/usr/bin/env node
/**
 * sapbuddy-mcp —— 把 SapBuddy 的 45 个 SAP/ABAP 工具以 MCP stdio 服务器形式暴露。
 *
 * 设计要点：
 *  1. 工具层来自 sapbuddy-dsh 的 dist/sap-tools（构建期 bundle 进 lib/），不重复实现。
 *  2. 凭证只从环境变量读取（WorkBuddy 连接器的 auth_mode: "token" 会注入），
 *     内存合成配置，不落盘、不读用户主目录里的 connections.json。
 *  3. 写操作默认不注册：需 SAPBUDDY_ENABLE_WRITE=1 才暴露，且仍受
 *     「连接只读 + 开发客户端守卫（T000.CCCATEGORY）」两层拦截。
 *  4. stdout 是 MCP 协议通道，所有日志只能写 stderr。
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  tools,
  getConfig,
  resolveReadOnly,
  __setConfigForTest,
  assertDevClient,
  withConnMutex,
  isConnectionDirty,
  extractObjectNames,
  appendAudit,
  resolveConnectionId,
  isWriteTool,
} from "../lib/tools.bundle.mjs";
import { buildEnvConfig } from "./config-from-env.mjs";
import { looksLikeToolError } from "./tool-result.mjs";

const VERSION = "0.2.0";
const SERVER_NAME = "sapbuddy";

/**
 * stdout 是 MCP 协议通道，任何 console.log 都会破坏协议帧。
 * 工具层里存在依赖自带的调试输出（如 abap-adt-api 的 changePackagePreview），
 * 在入口处统一重定向到 stderr，避免污染协议。
 */
console.log = (...args) => console.error(...args);

const log = (...args) => console.error("[sapbuddy-mcp]", ...args);

/** 写能力开关：显式设为 1 才注册写工具 */
const WRITE_ENABLED = process.env.SAPBUDDY_ENABLE_WRITE === "1";

/** 可选白名单：SAPBUDDY_TOOLS=get_abap_object_lines,search_abap_objects */
function toolAllowlist() {
  const raw = process.env.SAPBUDDY_TOOLS;
  if (!raw || !raw.trim()) return null;
  const set = new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  return set.size > 0 ? set : null;
}

/** 表单校验失败的原因；非空时所有工具调用直接返回该错误 */
let configError = null;

/**
 * 把连接器表单注入的 env 合成内存配置。
 * 返回 true 表示已注入；false 表示没有 env 凭证或不合法（此时 fail-closed）。
 */
function applyEnvConfig() {
  let built;
  try {
    built = buildEnvConfig(process.env);
  } catch (err) {
    configError = err instanceof Error ? err.message : String(err);
    log(`连接配置不合法：${configError}`);
    return false;
  }
  if (!built) return false;

  const { config, sslMode } = built;
  const conn = config.connections[0];
  if (!conn.username || !conn.password) {
    log("SAP_URL 已设置但缺少 SAP_USERNAME / SAP_PASSWORD");
  }

  __setConfigForTest(config);
  log(
    `已从环境变量注入 SAP 连接 ${safeUrl(conn.url)} (client ${conn.client}, readOnly=${config.security?.readOnly}, ssl=${sslMode}${conn.sapTimeZoneOffset ? `, tz=${conn.sapTimeZoneOffset}` : ""})`,
  );
  return true;
}

const hasEnvConfig = applyEnvConfig();

if (!hasEnvConfig) {
  // fail-closed（安全关键）：
  // 工具层的 getConfig() 在没有 override 时会读取 <DSH_HOME>/.agent-presets/sapbuddy/
  // connections.json。若用户本机同时装了 DSH + sapbuddy-dsh，那份文件里可能有他真实的
  // SAP 账号。连接器未配置时必须显式清空，绝不能静默复用本机凭证。
  __setConfigForTest({ connections: [], security: { readOnly: true } });
  log(
    configError
      ? "连接配置不合法，保持未配置状态（不读取任何本地凭证文件）"
      : "未检测到 SAP_URL，保持未配置状态（不读取任何本地凭证文件）",
  );
}

/** 日志里只保留 scheme + host，避免把 URL 里的 userinfo 之类的敏感片段写进 stderr */
function safeUrl(raw) {
  try {
    const u = new URL(raw);
    u.username = "";
    u.password = "";
    return `${u.protocol}//${u.host}`;
  } catch {
    return "(invalid-url)";
  }
}

/** 审计失败不能影响工具响应 */
function auditSafe(entry) {
  try {
    appendAudit(entry);
  } catch (err) {
    log(`审计写入失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

/** 当前连接是否只读（连接级优先、全局兜底、fail-closed） */
function readOnlyFor(connectionId) {
  const cfg = getConfig();
  const conn =
    cfg.connections.find((c) => c.id === connectionId) ??
    cfg.connections.find((c) => c.id?.toLowerCase() === String(connectionId).toLowerCase()) ??
    cfg.connections[0];
  return resolveReadOnly(conn, cfg.security?.readOnly);
}

/** 工具层用固定前缀表达内部失败（详见 tool-result.mjs） */

const allowlist = toolAllowlist();

/**
 * 混合型写工具：同一个工具既有只读 action 也有写入 action。
 * 只读模式下也要暴露，否则业务顾问连查询传输请求、读文本元素都做不了；
 * 具体某次调用是否算写入由 isWriteTool(name, args) 按 action 判定。
 */
const MIXED_WRITE_TOOLS = new Set(["manage_transport_requests", "manage_text_elements"]);

/** 实际对外暴露的工具：只读恒可用；纯写工具需显式开启；可再叠加白名单 */
const exposed = tools.filter((t) => {
  if (t.write && !WRITE_ENABLED && !MIXED_WRITE_TOOLS.has(t.name)) return false;
  if (allowlist && !allowlist.has(t.name)) return false;
  return true;
});

const server = new Server(
  { name: SERVER_NAME, version: VERSION },
  {
    capabilities: { tools: {} },
    instructions:
      "SapBuddy：通过 SAP ADT 操作 ABAP 系统。先用 get_connected_systems 确认连接，" +
      "读码用 get_abap_object_lines，搜索用 search_abap_objects。" +
      (WRITE_ENABLED
        ? "写操作仅在开发类客户端允许，执行前必须先向用户展示改动内容并取得确认。"
        : "当前为只读模式：查询类工具可用，变更类工具未启用。"),
  },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: exposed.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: rawArgs } = request.params ?? {};
  const tool = exposed.find((t) => t.name === name);
  if (!tool) {
    return {
      content: [{ type: "text", text: `未知工具或未启用: ${name}` }],
      isError: true,
    };
  }

  if (configError) {
    return {
      content: [{ type: "text", text: `SAP 连接配置不合法：${configError}` }],
      isError: true,
    };
  }

  const args = rawArgs ?? {};
  // 注意：必须声明在 try 之外，catch 里要按它决定是否记失败审计；
  // 若在 try 内用 const 声明，赋值前抛错会让 catch 再次抛 ReferenceError。
  let isWriteCall = false;
  let connId;
  try {
    // 连接配置变更后必须先确认连接（纵深防御，与 DSH 版一致）
    if (tool.name !== "get_connected_systems" && tool.name !== "switch_sap_connection" && isConnectionDirty()) {
      return {
        content: [
          { type: "text", text: "SAP 连接配置已变更，请先调用 get_connected_systems 或 switch_sap_connection 确认当前连接。" },
        ],
        isError: true,
      };
    }

    try {
      connId = await resolveConnectionId(args.connectionId);
    } catch (err) {
      const msg = hasEnvConfig
        ? (err instanceof Error ? err.message : String(err))
        : "尚未配置可用的 SAP 连接（未检测到 SAP_URL 环境变量）。请在连接器里填写 SAP 地址、客户端、用户名和密码后重试。";
      return {
        content: [
          {
            type: "text",
            text: msg,
          },
        ],
        isError: true,
      };
    }

    // 按本次调用的 action 判定，而不是按工具一刀切：
    // manage_transport_requests 的查询、manage_text_elements 的 read 都是只读调用，
    // 不该被开发客户端守卫拦下（业务顾问会用到）。
    isWriteCall = tool.write && isWriteTool(tool.name, args);

    if (isWriteCall) {
      if (!WRITE_ENABLED) {
        auditSafe({
          event: "denied",
          tool: tool.name,
          objects: extractObjectNames(args),
          connectionId: connId,
          reason: "write-disabled",
        });
        return {
          content: [
            {
              type: "text",
              text: `当前连接器为只读模式，拒绝写入。如需写操作，请将连接器配置中的 SAPBUDDY_ENABLE_WRITE 设为 1（仍要求开发类客户端）。`,
            },
          ],
          isError: true,
        };
      }
      if (readOnlyFor(connId)) {
        auditSafe({
          event: "denied",
          tool: tool.name,
          objects: extractObjectNames(args),
          connectionId: connId,
          reason: "readonly-connection",
        });
        return {
          content: [
            {
              type: "text",
              text: `当前连接 ${connId} 处于只读模式，拒绝写操作。`,
            },
          ],
          isError: true,
        };
      }
      // 开发客户端守卫：非 C（定制/开发）类客户端一律拒绝
      await assertDevClient(connId);
    }

    const text = isWriteCall
      ? await withConnMutex(connId, () => tool.execute(args))
      : await tool.execute(args);

    // 工具层内部失败不会 throw，而是返回 `工具执行失败 [CODE]: ...` 文本
    // （toToolError）。若原样当成功返回，MCP 客户端看到的是 isError=false，
    // 审计也会把失败记成 executed。这里统一识别并改成错误结果。
    const textStr = String(text ?? "");
    const toolFailed = looksLikeToolError(textStr, tool);

    if (isWriteCall || tool.debug) {
      auditSafe({
        event: toolFailed ? "failed" : "executed",
        tool: tool.name,
        objects: extractObjectNames(args),
        connectionId: connId,
        ...(toolFailed ? { reason: textStr.slice(0, 200) } : {}),
      });
    }
    return {
      content: [{ type: "text", text: textStr }],
      ...(toolFailed ? { isError: true } : {}),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (isWriteCall || tool.debug) {
      auditSafe({
        event: "failed",
        tool: tool.name,
        objects: extractObjectNames(args),
        connectionId: connId,
        reason: message.slice(0, 200),
      });
    }
    return {
      content: [{ type: "text", text: `SAP 工具 ${tool.name} 执行失败: ${message}` }],
      isError: true,
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
log(
  `MCP 服务已就绪（${exposed.length}/${tools.length} 个工具，写操作${WRITE_ENABLED ? "已启用" : "已禁用"}）`,
);
