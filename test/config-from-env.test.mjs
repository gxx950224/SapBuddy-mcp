import { test } from "node:test";
import assert from "node:assert/strict";
import { buildEnvConfig } from "../src/config-from-env.mjs";

test("未提供 SAP_URL 返回 null", () => {
  assert.equal(buildEnvConfig({}), null);
});

test("默认拒绝 http://，需 SAP_ALLOW_INSECURE_HTTP=1 才放行", () => {
  assert.throws(
    () => buildEnvConfig({ SAP_URL: "http://sap.example.com:8000" }),
    /必须是 https:\/\//,
  );
  const ok = buildEnvConfig({
    SAP_URL: "http://sap.example.com:8000",
    SAP_ALLOW_INSECURE_HTTP: "1",
  });
  assert.equal(ok.config.connections[0].url, "http://sap.example.com:8000");
});

test("SAP_CLIENT 校验 1-3 位数字", () => {
  assert.throws(
    () => buildEnvConfig({ SAP_URL: "https://sap.example.com:44300", SAP_CLIENT: "100' OR '1'='1" }),
    /1–3 位数字/,
  );
  const ok = buildEnvConfig({ SAP_URL: "https://sap.example.com:44300", SAP_CLIENT: "800" });
  assert.equal(ok.config.connections[0].client, "800");
});

test("默认只读，SAPBUDDY_ENABLE_WRITE=1 才关闭只读", () => {
  const ro = buildEnvConfig({ SAP_URL: "https://sap.example.com:44300" });
  assert.equal(ro.config.security.readOnly, true);
  assert.equal(ro.config.connections[0].security.readOnly, true);

  const rw = buildEnvConfig({
    SAP_URL: "https://sap.example.com:44300",
    SAPBUDDY_ENABLE_WRITE: "1",
  });
  assert.equal(rw.config.security.readOnly, false);
  assert.equal(rw.config.connections[0].security.readOnly, false);
});

test("SSL 配置：default / allowSelfSigned / customCA", () => {
  const d = buildEnvConfig({ SAP_URL: "https://sap.example.com:44300" });
  assert.equal(d.sslMode, "default");
  assert.equal(d.config.connections[0].ssl, undefined);

  const selfSigned = buildEnvConfig({
    SAP_URL: "https://sap.example.com:44300",
    SAP_ALLOW_SELF_SIGNED: "1",
  });
  assert.equal(selfSigned.sslMode, "allowSelfSigned");
  assert.equal(selfSigned.config.connections[0].ssl.allowSelfSigned, true);

  const ca = buildEnvConfig({
    SAP_URL: "https://sap.example.com:44300",
    SAP_CUSTOM_CA: "/etc/ssl/sap.pem",
  });
  assert.equal(ca.sslMode, "customCA");
  assert.equal(ca.config.connections[0].ssl.customCA, "/etc/ssl/sap.pem");
});

test("SAP_TIMEZONE_OFFSET 透传到 connection.sapTimeZoneOffset", () => {
  const unset = buildEnvConfig({ SAP_URL: "https://sap.example.com:44300" });
  assert.equal(unset.config.connections[0].sapTimeZoneOffset, undefined);

  const blank = buildEnvConfig({
    SAP_URL: "https://sap.example.com:44300",
    SAP_TIMEZONE_OFFSET: "   ",
  });
  assert.equal(blank.config.connections[0].sapTimeZoneOffset, undefined);

  const set = buildEnvConfig({
    SAP_URL: "https://sap.example.com:44300",
    SAP_TIMEZONE_OFFSET: " +08:00 ",
  });
  assert.equal(set.config.connections[0].sapTimeZoneOffset, "+08:00");
});
