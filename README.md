# sapbuddy-mcp

把 [SapBuddy](https://github.com/gxx950224/sapbuddy) 的 **45 个 SAP / ABAP 工具**以
**MCP（Model Context Protocol）stdio 服务器**的形式提供给任意 MCP 客户端，
例如 WorkBuddy、Antigravity、Claude Desktop、Cline 等。

- 面向：SAP ABAP 开发顾问、业务顾问
- 运行时：Node.js >= 20
- 传输：stdio（本地进程，无需公网暴露）

## 安装与配置

客户端配置示例：

```json
{
  "mcpServers": {
    "sapbuddy": {
      "command": "npx",
      "args": ["-y", "sapbuddy-mcp@latest"],
      "env": {
        "SAP_URL": "https://sap-dev.example.com:44300",
        "SAP_CLIENT": "100",
        "SAP_USERNAME": "DEVELOPER",
        "SAP_PASSWORD": "******",
        "SAP_TIMEZONE_OFFSET": "+08:00"
      }
    }
  }
}
```

SAP 侧需要：`/sap/bc/adt` 已在 SICF 中激活，账号具备对应 ADT 与对象权限。

## 环境变量

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `SAP_URL` | 是 | SAP 系统 HTTPS 地址（端口 = 443 + 实例号，实例 00 即 `44300`；默认强制 https） |
| `SAP_CLIENT` | 是 | 客户端号，1–3 位数字，如 `100` |
| `SAP_USERNAME` | 是 | 登录用户 |
| `SAP_PASSWORD` | 是 | 登录密码 |
| `SAP_LANGUAGE` | 否 | 登录语言，默认 `EN` |
| `SAP_TIMEZONE_OFFSET` | 否 | SAP 系统时区偏移（如 `+08:00` / `UTC+8`），供 `analyze_abap_dumps` 解释本地时间窗；未配置时可在工具参数中传入 `sapTimeZoneOffset` |
| `SAP_ALLOW_SELF_SIGNED` | 否 | 设为 `1` 跳过证书校验（内网自签名证书，仅建议开发/测试系统） |
| `SAP_CUSTOM_CA` | 否 | 自建 CA / 证书 PEM 的绝对路径，保留完整校验，优先于上一项 |
| `SAP_ALLOW_INSECURE_HTTP` | 否 | 设为 `1` 才允许 `http://`；默认强制 HTTPS（Basic Auth 会明文随 HTTP 发出） |
| `SAPBUDDY_ENABLE_WRITE` | 否 | 设为 `1` 才注册写工具，默认只读 |
| `SAPBUDDY_TOOLS` | 否 | 逗号分隔的工具白名单，用于裁剪暴露面 |

凭据只保存在客户端本地并注入到本进程，不写入磁盘。调用 SAP 时以 Basic Auth
随请求发往**你配置的那台 SAP 系统**，不经过任何云端服务。

未检测到 `SAP_URL` 时，服务以「未配置」状态运行：**不会读取本机任何凭证文件**
（包括 DeepSeek Harness 的 `~/.dsh/.agent-presets/sapbuddy/connections.json`），
所有工具调用直接返回未配置错误。

## 安全模型

1. **默认只读**：未设置 `SAPBUDDY_ENABLE_WRITE=1` 时，写工具根本不会出现在工具列表里。
2. **开发客户端守卫**：开启写能力后，写操作前会读取 `T000.CCCATEGORY`，仅 `C`（定制/开发）
   客户端允许修改；测试/生产/演示/培训/参考客户端一律拒绝，读取失败时也拒绝。
3. **审计**：写操作的成功与失败都会追加到审计日志。
4. **确认责任在客户端**：MCP 协议没有服务端发起的人工确认机制，写操作前必须由客户端
   （或其 Skill/提示词）把改动内容展示给用户确认。

## 工具清单

45 个工具覆盖：对象搜索、读源码、where-used、**ABAP ADT 直接调试**（`abap_debug_run` 全自动无 GUI 调试报表/类/函数模块 + `abap_debug_session` 断点与非阻塞 `start_listen` 外部挂载 + `abap_debug_control` 含 `snapshot` 批量抓取堆栈/变量/内表）、**多系统连接查询与切换**（`get_connected_systems` / `switch_sap_connection`）、ATC、单元测试、SQL 查询、DDIC（域/数据元素/结构/表/表类型）、文本池与文本元素、屏幕文字、消息类、函数模块接口、传输请求、激活与语法诊断、ST22（优先 `SNAP` 直查列表 + ADT 标准详情）/ ST05 分析、版本历史、Mermaid 校验等。

默认只读模式暴露 **35 个工具**（只读 30 个 + 调试 3 个 + 混合型 2 个：`manage_transport_requests` 的查询 action、`manage_text_elements` 的 read action），纯写工具 10 个需设置 `SAPBUDDY_ENABLE_WRITE=1` 后暴露（共 **45 个**）。调试工具默认全系统开放，不受只读开关与开发客户端守卫限制，但代码写操作仍严格受 `SAPBUDDY_ENABLE_WRITE=1` 与 `T000.CCCATEGORY` 约束。

写操作按**单次调用的 action** 判定，而不是按工具一刀切：查询传输请求、读文本元素不会被
误判为写操作，也不会触发开发客户端守卫。

## 与其它 SapBuddy 产物

| 包 | 形态 |
| --- | --- |
| `sapbuddy` | CLI + Web 完整产品（自带 agent） |
| `sapbuddy-dsh` | DeepSeek Harness 插件 |
| `sapbuddy-mcp`（本包） | MCP 工具层，供外部 agent 调用 |

本包的工具实现同步自 `sapbuddy-dsh` 的 `dist/sap-tools`，构建时打包进 `lib/`，不重复实现。

## 开发

```bash
npm install
npm run build     # 从 ../SapBuddy-dsh/packages/sapbuddy-dsh/dist/sap-tools 生成 lib/tools.bundle.mjs
npm test
```

可通过 `SAPBUDDY_DSH_DIR` 覆盖上游 `sapbuddy-dsh` 目录路径。

## 许可证

MIT
