# Harness 抽象与 mcode 完整适配

## 1. 分层与目录

- `src/api/harness/types.ts`：统一的 `HarnessAdapter` 契约、能力表 `HarnessCapabilities` 与 `HarnessCapabilityError`。
- `src/api/harness/registry.ts`：唯一按 `serverId.backend` 解析适配器的地方（`getHarness` / `getHarnessCapabilities` / `registerHarness`）。
- `src/api/harness/opencode/`：原 `v2Native*.ts` 实现迁入，保留 OpenCode v2 行为。
- `src/api/harness/mcode/`：mcode DesktopService 适配（`native.ts`、`adapt.ts`、`events.ts`、`streamBus.ts`）。
- `src/api/harness/acp/`：ACP / PI 契约骨架与能力边界说明，暂未注册。
- `src/api/v2Native*.ts`：兼容层，仅把调用委托给当前服务器对应的 harness，避免改动现有调用方与测试 mock。
- `src/api/events.ts`：保留统一 `GlobalEvent` 事件模型；连接方式由 `harness.events.transport` 选择（`v2` / `mcode` / `acp`）。

业务 facade（`session.ts`、`message.ts`、`permission.ts`、`client.ts`、`mcp.ts`、`plugin.ts`、`pty.ts`、`command.ts`、`config.ts`、`pluginRpc.ts`、`opencodeFeatures.ts`）不再出现 `isMcodeServer` 分支。

## 1.1 对话 Canonical 层（harness 之上的统一归一）

- 所有 harness 差异止步于 `src/api/conversation/normalize.ts`：`normalizeMcodeConversation` / `normalizeOpencodeConversation` 输出同一套 `ConversationSnapshot`（`turns[].segments[].steps[]` 为唯一真相源）。
- `isHumanUserMessage` 统一排除 mcode `source=background-task`/`thread-goal`/`cron` 等系统注入与触发型消息；触发消息通过 `triggerKind/triggerPlacement` 独立成处理块（目标模式显示在用户侧，后台回执为通知条），见 `docs/design/对话数据模型与分层投影设计.md` §14。
- 统计口径只允许走 `stats.ts`（`computeProcessStats` / `countToolCalls`），UI 不得自行重算；PTC 成功 code 包装不重复计数。
- 实时事件经 `livePatchBridge.ts` 翻译为 `ConversationPatch` 并批量喂给 `liveTurnStore`；settle 后由 `turnAssembler` + `buildTurnSummaryFromResolved` 产出 `TurnSummary`。
- mcode/OpenCode 的旧 `ApiMessageWithParts` 适配器仍保留给未迁移调用方；新能力在 Canonical 层扩展，不往旧 UI 契约里继续堆字段。

## 2. 能力矩阵（OpenCode vs mcode vs ACP/PI）

| 能力 | OpenCode | mcode | ACP/PI |
| --- | --- | --- | --- |
| 会话 / 消息 / 流式事件 | 是 | 是 | 是（ACP 标准） |
| 权限审批 | 是 | 是（`/permission/*` + agent reply） | PI 无权限系统，待扩展 |
| 提问 / 表单 | 是（form） | 是（questionnaire，steps ↔ questions） | 待扩展 |
| 模型 / Agent | 是 | 是（`/models/list`、`/agent`） | 否 |
| 文件读写 / 搜索 / 文件状态 | 是 | 是（`/file/tree|content|save|search|status|diffs`） | ACP 不覆盖，需扩展 |
| VCS / Git / Worktree | 是 | 是（分支、元数据、变更、worktree 列表/删除；无 git init） | 否 |
| 配置 | 是（文档级读写） | 部分（global-instructions / permission mode，configWrite=false） | 否 |
| 命令 / Skills | 是 | Skills 是；无 OpenCode slash command 注册表 | 否 |
| MCP | 是 | 是（servers/runtime/enabled/auth） | 否 |
| 插件 | 是 | 是（installed/enabled/enable/disable/refresh） | 否 |
| PTY 终端 | 是 | **否**（`/agent-shell/status` 返回 `supported:false`，UI 隐藏入口） | 否 |
| 目标 / 后台任务 | 是（插件 RPC / job） | 是（`/session/:id/goal`、`/session/:id/background-tasks`） | 否 |
| 时间线 / 自动化 / 全局用量统计 | 是 | 否（`timeline=false`、`automations=false`、`usageStats=false`） | 否 |

UI 通过 `getHarnessCapabilities(serverId)` 隐藏 mcode 不支持的入口（PTY 终端、OpenCode 能力中心、Service 页签、Timeline、Automations、UsageStats、git init 按钮等）。

## 3. mcode 路由适配要点

- 路由前缀 `/minimax-desktop/api/v1`，查询参数目录使用 `workspace`（不是 `workspace_dir`）；`session/search` 使用 `workspace_dirs`。
- 会话流：`POST /session/:id/message` 是 SSE 响应，由 `nativePrompt` 后台读取，经 `streamBus` 转成 `GlobalEvent`；`/queue` 用于排队投递。
- 事件流：`GET /events` SSE（`{kind,type,payload_json}`），映射到会话状态、权限、提问、压缩、目标、后台任务、MCP、VCS 与配置更新。
- 会话操作要求：`rewind` 必须带 `client_request_id`；`fork` 必须带 `client_request_id` 与 `use_suggested_title`，目标消息字段为 `assistant_message_id`。
- 文件树条目需按父路径拼出 `path`/`absolute`；文件内容返回 `{type,content}` 直接对应 OCC `FileContent`。
- `questionnaire` 的 `steps` 映射为 OCC `QuestionInfo`（附带 `fieldKey=step.id` 与 `fieldType`），回复时按缓存的原 step 选项 ID 组装 `answers[{step_id, selected_option_ids, other_text, skipped}]`，并带 `schema_version`。
- `session/:id/diff` 与 `turn-diff`（实际字段 `file_changes`）统一转成 `FileDiff[]`。
- 当前 mcode 0.9.4 实测无 PTY 路由、无 OpenCode 插件 RPC（timeline/goal RPC），因此对应能力显式关闭或改用 mcode 原生 REST。

## 4. PI / ACP 调研结论

- 官方仓库：`earendil-works/pi`，TypeScript agent harness，提供 SDK `@earendil-works/pi-coding-agent`（`createAgentSession`、`SessionManager`、`message_update` / `message_end` / `agent_end` / `agent_settled` 事件、`prompt` / `steer` / `followUp` / `abort`、会话列表/fork/resume）与 CLI RPC/JSON 模式。
- 社区 ACP 适配器：`svkozak/pi-acp`、`regadas/pi-acp`、`openma-ai/pi-acp`、`ryanabx/pi-acp-minimal`。
- ACP 标准覆盖会话、消息流、工具调用与权限请求；不覆盖工作区文件、Git、配置、扩展管理，且 PI 没有权限系统。
- `src/api/harness/acp/index.ts` 预置 `createAcpHarness` 骨架与能力表：后续接入 stdio JSON-RPC 传输时，只需实现 `session/message` 等标准能力，文件/Git/配置/扩展通过 `extension` 单独补齐并声明能力。

## 5. 本地桥与远程集成

- `scripts/mcode-bridge.mjs`：stdio JSON-RPC ↔ 本机 HTTP/SSE 转发，`/api/info` 提供健康检查与 `workspaceDir`。
- Tauri：`src-tauri/src/app/commands/mcode.rs` 提供 `start_mcode_bridge` / `stop_mcode_bridge` / `check_mcode_bridge`，支持 `port`、`dataDir`、`workspace`、`profile`、`mcodeBin`、`bridgeScript`、`envVars`；前端封装在 `src/api/mcodeBridge.ts`，`ServerConfig.mcode` 持久化这些字段。
- API Monitor：`backend-go/internal/aiagent/providers.go` 新增 `mcode` Provider（默认端口 4097，进程匹配 `mcode-bridge`）；`agent-rust/src/aiagent_lifecycle.rs` 新增对应生命周期模板（环境变量 `API_MONITOR_AIAGENT_MCODE_BIN` 指向可执行桥包装脚本）。

## 6. 验证与回滚

- 单测：`npx vitest run src/api/harness`；全量：`npm run validate`。
- 本地桥冒烟：启动 `MCODE_BIN=... node scripts/mcode-bridge.mjs --port 4097 --data-dir ... --workspace /opt/code/OCC` 后验证 `/api/info`、`/session/search`、`/session/:id/message`（SSE）、`/file/tree`、`/file/git/metadata`、`/skills`、`/models/list`。
- 回滚点：重构前用户 WIP 备份在 `/tmp/opencode/occ-wip-before-mcode.patch`；mcode 相关实现集中在 `src/api/harness/mcode/`、`src/api/mcodeClient.ts`、`scripts/mcode-bridge.mjs` 与 `src/api/mcodeBridge.ts`，可独立回退。
