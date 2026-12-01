import { test } from "node:test";
import assert from "node:assert/strict";
import { looksLikeToolError } from "../src/tool-result.mjs";

test("通用错误前缀对只读与写工具均生效", () => {
  assert.equal(looksLikeToolError("工具执行失败 [TOOL_ERROR]: bad sql", { write: false }), true);
  assert.equal(looksLikeToolError("  ⛔ 权限不足", { write: false }), true);
  assert.equal(looksLikeToolError("正常输出", { write: false }), false);
});

test("写工具专属失败信号不误判只读工具", () => {
  assert.equal(looksLikeToolError("❌ 激活失败", { write: true }), true);
  assert.equal(looksLikeToolError("⚠️ 仅预览（未写入）", { write: true }), true);
  assert.equal(looksLikeToolError("自动创建传输请求失败: ...", { write: true }), true);
  assert.equal(looksLikeToolError("写入异常，已回滚", { write: true }), true);

  // 只读工具（如 run_unit_tests）的 ❌ 摘要不是工具本身失败
  assert.equal(looksLikeToolError("❌ 1/5 失败", { write: false }), false);
});
