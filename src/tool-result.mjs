/**
 * 工具结果判定：区分「工具层内部失败」与「成功」。
 *
 * 背景：上游工具层（sapbuddy-dsh 的 dist/sap-tools）在 catch 后返回文本而不是 throw，
 * 因此 MCP 适配层必须自己识别失败信号，否则：
 *   - MCP 客户端收到 isError=false 的“成功”结果
 *   - 审计把真实失败记成 executed
 *
 * 失败信号来源（宁可漏判也不要误判）：
 *   1. `工具执行失败 [CODE]:` —— toToolError 的固定前缀，全工具通用
 *   2. `⛔`                   —— 连接/参数/授权类拒绝，全工具通用
 *   3. 写工具专属：
 *      - 首行 `❌`            —— 激活失败、写入失败、回滚等
 *      - 文本含 `未写入`      —— `⚠️ …（未写入）` 这类零写入结果
 *      - 文本含 `自动创建传输请求失败`
 *      - 文本含 `已回滚`
 *
 * 为什么 ❌ 只对写工具生效：只读工具（如 run_unit_tests）也用 `❌ N/M 失败` 作
 * 结果摘要，那是“测试结果”而不是“工具本身失败”，不能标 isError。
 *
 * @param {string} text 工具返回文本
 * @param {{ write?: boolean }} tool 工具定义
 */
export function looksLikeToolError(text, tool) {
  const s = String(text ?? "").trimStart();
  if (s.startsWith("工具执行失败 [")) return true;
  if (s.startsWith("⛔")) return true;

  if (tool?.write) {
    if (s.startsWith("❌")) return true;
    if (s.includes("未写入")) return true;
    if (s.includes("自动创建传输请求失败")) return true;
    if (s.includes("已回滚")) return true;
  }

  return false;
}
