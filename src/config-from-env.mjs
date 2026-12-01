/**
 * 环境变量 → SapBuddy 连接配置（纯函数，便于单测）。
 *
 * 由 WorkBuddy 连接器的 `auth_mode: "token"` 表单注入，凭证只存在于进程内存，
 * 不写磁盘、不读用户主目录里的 connections.json。
 */

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{ config: object, sslMode: "default" | "allowSelfSigned" | "customCA" } | null}
 *   未提供 SAP_URL 时返回 null；提供了但不合法时抛错（由调用方 fail-closed）。
 */
export function buildEnvConfig(env = process.env) {
  const url = env.SAP_URL;
  if (!url) return null;

  // Basic Auth 会随请求发送账号口令：http:// 等于把凭证明文放在内网里。
  // 默认拒绝，确需旧式 HTTP 端口须显式 opt-in。
  if (!/^https:\/\//i.test(url) && env.SAP_ALLOW_INSECURE_HTTP !== "1") {
    throw new Error(
      "SAP_URL 必须是 https:// 地址（Basic Auth 会以明文随请求发出）。如确需 http，请设置 SAP_ALLOW_INSECURE_HTTP=1。",
    );
  }

  const client = env.SAP_CLIENT || "100";
  // 客户端号会拼进 T000 查询条件，必须是纯数字，避免注入
  if (!/^\d{1,3}$/.test(client)) {
    throw new Error(`SAP_CLIENT 必须是 1–3 位数字，当前为「${client}」`);
  }

  const writeEnabled = env.SAPBUDDY_ENABLE_WRITE === "1";
  const readOnly = !writeEnabled;

  // 自签名证书：内网 SAP（如 https://10.x.x.x:44300）默认使用自签名证书，
  // Node 的 TLS 校验会直接报 "self-signed certificate"。两种放行方式：
  //   SAP_ALLOW_SELF_SIGNED=1  —— 跳过 CA 校验（仅建议用于内网开发/测试系统）
  //   SAP_CUSTOM_CA=<pem路径>  —— 指定自建 CA/证书，保留完整校验（推荐）
  const allowSelfSigned = env.SAP_ALLOW_SELF_SIGNED === "1";
  const customCA = env.SAP_CUSTOM_CA || undefined;
  const ssl = allowSelfSigned || customCA ? { allowSelfSigned, customCA } : undefined;

  // SAP 系统时区偏移（如 "+08:00" / "UTC+8"）：供 analyze_abap_dumps 解释本地时间窗，不默猜
  const sapTimeZoneOffset = env.SAP_TIMEZONE_OFFSET?.trim() || undefined;

  const connection = {
    id: "workbuddy",
    name: env.SAP_NAME || "SAP",
    url,
    client,
    username: env.SAP_USERNAME ?? "",
    password: env.SAP_PASSWORD ?? "",
    language: env.SAP_LANGUAGE || "EN",
    security: { readOnly },
    ...(ssl ? { ssl } : {}),
    ...(sapTimeZoneOffset ? { sapTimeZoneOffset } : {}),
  };

  return {
    config: {
      connections: [connection],
      security: { readOnly },
    },
    sslMode: customCA ? "customCA" : allowSelfSigned ? "allowSelfSigned" : "default",
  };
}
