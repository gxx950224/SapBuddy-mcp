import { test } from "node:test";
import assert from "node:assert/strict";
import { isWriteTool } from "../lib/tools.bundle.mjs";

test("纯只读与调试工具始终返回 false", () => {
  assert.equal(isWriteTool("get_connected_systems"), false);
  assert.equal(isWriteTool("switch_sap_connection", { connectionId: "100" }), false);
  assert.equal(isWriteTool("analyze_abap_dumps", { action: "list_dumps" }), false);
  assert.equal(isWriteTool("execute_data_query", { sqlQuery: "SELECT * FROM snap" }), false);
  assert.equal(isWriteTool("abap_debug_run", { programName: "ZDEMO" }), false);
  assert.equal(isWriteTool("abap_debug_session", { action: "attach" }), false);
  assert.equal(isWriteTool("abap_debug_control", { action: "step" }), false);
});

test("纯写工具返回 true", () => {
  assert.equal(isWriteTool("replace_string_in_abap_object", {}), true);
  assert.equal(isWriteTool("abap_activate", {}), true);
});

test("混合型工具按 action 精确区分读写", () => {
  assert.equal(isWriteTool("manage_transport_requests", { action: "list_user_transports" }), false);
  assert.equal(isWriteTool("manage_transport_requests", { action: "get_transport_details" }), false);
  assert.equal(isWriteTool("manage_transport_requests", { action: "get_object_transport" }), false);
  assert.equal(isWriteTool("manage_transport_requests", { action: "create_transport" }), true);

  assert.equal(isWriteTool("manage_text_elements", { action: "read" }), false);
  assert.equal(isWriteTool("manage_text_elements", { action: "update" }), true);
});
