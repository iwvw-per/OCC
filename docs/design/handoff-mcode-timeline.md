# Handoff：把 OCC Timeline 适配到 mcode

## 1. 目标与边界

目标：让 mcode 会话拥有与 OpenCode 会话一致的 Timeline（任务树、报告、批注、暂停/恢复、配置）能力，并且 OCC 现有 Timeline UI 直接复用。

已确定的架构方向：

- 不做一个能在所有 harness 上运行的通用插件运行时，也不要求 mcode 兼容 OpenCode 的 JavaScript 插件 API。
- 统一的是 OCC 前端契约和共享核心逻辑：任务树校验、进度计算、存储格式、提示词渲染抽成共享模块。
- 每个 harness 只做宿主适配：OpenCode 继续使用现有 `ctx.tool.transform` / `ctx.rpc.register` / 钩子；mcode 使用 MCP 工具 + bridge + shell Hooks 近似实现。
- 产品上作为 OCC 内置时间线能力，用户不需要自行安装某个通用插件。

非目标：

- 不重构 mcode app-server 或要求 mcode 官方新增插件 API。
- 不迁移 OpenCode 已有的时间线数据，只要求存储格式兼容。
- 不改动现有权限管理器、压缩、工具汉化等已完成的 mcode 适配。

## 2. 当前基线

- 仓库：`/opt/code/OCC`，分支 `feat/mcode-app-server`，基线提交 `3246a486`（v2.4.28）。
- 仓库有大量未提交 WIP，属于用户现有工作，禁止 reset、覆盖或删除；备份参考 `/tmp/opencode/occ-wip-before-mcode.patch`。
- 当前部署：`occ-preview.service`，`127.0.0.1:4188`，`npm run deploy:local` 可重新构建并重启。
- Timeline 当前仅 OpenCode 可用：
  - `src/api/harness/opencode/index.ts`：`capabilities.timeline = true`。
  - `src/api/harness/mcode/index.ts:46`：`capabilities.timeline = false`。
  - `src/api/harness/registry.test.ts` 断言 mcode 的 `timeline` 为 `false`，适配后需要更新。
  - `src/api/timeline.ts` 直接调用 OpenCode 插件 RPC：`POST /api/rpc/timeline/*`，读取 `get/list`，写入 `control/priority/complete/annotate`，读写 `configGet/configSet`。
  - 实时更新依赖 `rpc.timeline.changed` 事件（`src/api/v2/events.ts`、`src/hooks/useGlobalEvents.ts`），mcode 不会产生该事件。

## 3. OpenCode 插件现状

源码在 `plugins/timeline/`，安装脚本是 `scripts/install-timeline-plugin.mjs`，实际安装到 OpenCode 配置目录的 `plugins/timeline`。

插件 `index.ts` 注册了：

- 工具：`timeline_tree`（start/select/list）、`timeline_plan`（批量原子更新任务树）、`timeline_report`（保存阶段报告）。
- RPC（id=`timeline`）：`get`、`list`、`control`、`priority`、`complete`、`annotate`、`configGet`、`configSet`。
- 事件：`changed`，载荷 `{ sessionID, trees, selected, annotations, reports }`，即完整视图。
- 钩子：
  - `session.hook('context')`：每次模型请求前注入规划提示词。
  - `session.hook('experimental.step')`：每步检查任务树摘要并每 N 步注入提醒。
- 事件订阅：`session.deleted` 时清理该会话时间线。
- 存储：`ctx.storage`，键格式 `timeline/session:<sessionID>` 和 `timeline/config`。
- 纯逻辑模块：`tree.ts`、`progress.ts`、`prompts.ts`、`storage.ts`、`writes.ts`、`config.ts`、`types.ts`。

前端消费的数据结构定义在 `src/api/timeline.ts`：`TimelineState`、`TimelineTree`、`TimelineTask`、`TimelineAnnotation`、`TimelineReport`、`TimelineConfig`、`TimelineWriteResult`。UI 入口包括：

- `src/components/TimelinePanel.tsx`、`TimelineDetail.tsx`、`TimelineSettings.tsx`、`TimelineDiscussion.tsx`、`TimelineReportAxis.tsx`。
- `src/features/chat/TimelineActiveBar.tsx`。
- `src/features/workStatus/taskTreeProgress.ts`：前端进度算法必须与 `plugins/timeline/progress.ts` 保持一致。
- `src/store/timelineStore.ts`、`src/hooks/useSessionTimeline.ts`。

## 4. mcode 侧能力与限制

已验证的 mcode 信息：

- 可执行文件 `/usr/local/bin/mcode`，包目录 `/opt/node/lib/node_modules/@minimax-ai/code`，数据目录 `/var/lib/mcode`。
- 全局配置 `/var/lib/mcode/config.yaml`，MCP 配置 `/var/lib/mcode/mcp.json`，全局权限 `/var/lib/mcode/permission.json`，版本 0.9.4。
- app-server 插件路由只有：`GET /plugins/installed`、`GET /plugins/enabled`、`POST /plugins/:name/enable|disable`、`POST /plugins/refresh`，没有通用 JS 插件运行时、没有自定义 RPC、没有可注册任意实现工具/存储的插件 API。
- 本地插件（Agent Plugins v1）清单是 `plugin.json`，可打包 `skills/` 与 `mcp.json`，因此可以用本地插件分发 MCP 工具和 Skill；插件还支持 shell 生命周期 Hook，但不等价于 OpenCode 的逐步 `context` 钩子。
- Hook 文件：
  - 用户级：`/var/lib/mcode/hooks.json`，顶层必须有 `"enabled": true`，文件权限建议 600。
  - 项目级：`<project>/.minimax/hooks.json`，需要在设置中为该项目开启。
  - 支持事件：`SessionStart`、`SessionEnd`、`UserPromptSubmit`、`PreToolUse`、`PermissionRequest`、`PostToolUse`、`SubagentStart`、`SubagentStop`、`Stop`、`PreCompact`、`PostCompact`。
  - 命令通过 stdin 接收 JSON；`SessionStart` 和 `UserPromptSubmit` 的 stdout 文本会作为模型上下文；单个 hook 超时 1 到 10 秒，默认 5 秒；同一事件所有 Hook 共享 15 秒。
  - 没有 `experimental.step` 等价事件，步数提醒只能用 `PostToolUse` 计数或 Skill/提示词近似实现。
- mcode 事件流是 `GET /events` SSE（`{kind,type,payload_json}`），由 `src/api/harness/mcode/events.ts` 映射到 OCC 统一事件。

## 5. 推荐落地步骤

### 第一步：抽共享核心

把 `plugins/timeline/` 里的纯逻辑与存储格式抽成可被 OpenCode 插件和 mcode bridge 共用的核心：

- 任务树校验与更新：`tree.ts`、`writes.ts`
- 进度计算：`progress.ts`
- 提示词、摘要、提醒渲染：`prompts.ts`
- 配置与视图归一化：`config.ts`、`types.ts`
- 存储：`storage.ts` 的键格式保持 `timeline/session:<sessionID>` 与 `timeline/config`，必须保留每会话串行写锁和原子写入。

不要让前端再实现一份业务逻辑；前端只消费归一化后的视图。`src/features/workStatus/taskTreeProgress.ts` 与 `plugins/timeline/progress.ts` 必须保持同一套算法，改动后加双端测试。

### 第二步：统一 OCC 前端契约

在 `HarnessAdapter` 增加 timeline 能力（建议放到 `src/api/harness/types.ts`，实现分别在 OpenCode 与 mcode 适配器）：

- 读：`get(sessionID)`、`configGet()`
- 写：`control`、`priority`、`complete`、`annotate`、`configSet`
- 变更订阅/刷新机制由 harness 适配层负责

然后把 `src/api/timeline.ts` 改成通过 `getHarness(serverId).timeline` 分派，保留现有 `normalizeTimelineState`、`normalizeTimelineConfig` 和 `TimelineState` 对外类型，不要再直接拼 `/api/rpc/timeline/*`。

- OpenCode 适配器继续转发到现有插件 RPC，行为保持不变。
- mcode 适配器转发到 bridge 的 HTTP 接口。
- `configure` 完成后把 `src/api/harness/mcode/index.ts` 的 `timeline` 改成 `true`，更新 `registry.test.ts`。
- Timeline UI 的可用性判断继续走 `getHarnessCapabilities(serverId).timeline`，不要写死后端名。

### 第三步：mcode bridge 承载核心与 HTTP 接口

在 `scripts/mcode-bridge.mjs` 增加 bridge 自有路由，参照现有 permission 路由的写法：先在 bridge 内部处理，再放行其余 `/minimax-desktop/api/v1/...` 到 app-server。

建议接口（路径可自行收敛，但要与适配器一致）：

- `GET /minimax-desktop/api/v1/timeline/get?session_id=...`
- `POST /minimax-desktop/api/v1/timeline/control`
- `POST /minimax-desktop/api/v1/timeline/priority`
- `POST /minimax-desktop/api/v1/timeline/complete`
- `POST /minimax-desktop/api/v1/timeline/annotate`
- `GET /minimax-desktop/api/v1/timeline/config`
- `PUT/POST /minimax-desktop/api/v1/timeline/config`

要求：

- 使用与现有 permission 路由一致的 bridge token 鉴权。
- 数据存放在 mcode dataDir 下（例如 `${DATA_DIR}/timeline/`），按 sessionID 分文件，写入使用临时文件 + rename 和会话级串行锁。
- 时间线更新时通过 bridge 已有 SSE/事件通道或轮询/失效刷新通知前端；如果没有可靠通道，先实现「工具调用完成后刷新 + 面板打开时拉取」，但写操作接口本身要返回最新 `view`。
- 清理：mcode 会话删除后清理对应文件；可监听 mcode `/events` 的会话删除事件，或在 bridge 中提供清理入口。

### 第四步：让 mcode 模型能调用时间线工具

mcode 模型不能直接执行 OpenCode 插件里的工具，需要暴露 MCP 工具：

- 方案 A：在 bridge 进程内实现 MCP stdio server 脚本，交给 mcode `mcp.json` 或本地插件 `mcp.json` 启动；工具直接调用共享核心并读写同一份存储。
- 方案 B：在 bridge 上暴露 MCP HTTP 端点，mcode 作为 streamable-http MCP Server 连接。

工具签名与输出保持与旧插件一致：

- `timeline_tree`：`action=start|select|list`，参数 `tree/title/description`，返回摘要文本。
- `timeline_plan`：原子批量补丁，字段与 `plugins/timeline/tools.ts` 一致，任何校验失败整批不生效。
- `timeline_report`：保存阶段报告。

注意：

- 工具必须拿到当前 mcode `session_id`。优先利用 MCP 协议上下文或 mcode 传入的 session 信息；如果拿不到，需要在设计里明确通过 bridge 关联当前活动会话，禁止把模型写入误记到其他会话。
- 确认 mcode 对 MCP 工具的名称前缀、权限检查与展示方式；如果工具名被加上 MCP server 前缀，前端 TimelineActiveBar/工具渲染要能正常显示。

### 第五步：规划提示词与提醒

mcode 没有 `context`/`experimental.step` 钩子，用 Skill + `hooks.json` 近似：

- 提供 timeline Skill，说明何时创建任务树、何时更新、收尾前必须清理未完成任务。
- `UserPromptSubmit` hook 调用 bridge 读取当前会话任务树摘要，把规划提示词和当前任务树摘要写到 stdout；stdout 会被 mcode 作为上下文加入模型请求。
- `PostToolUse` hook 对 `timeline_*` / 工具调用计数，每 N 次输出一次 `<system-reminder>`；注意 hook 超时限制，调用 bridge 要设短超时并做好失败降级，不能阻塞对话。
- 用户 hook 文件需要 `"enabled": true`；项目 hook 需要用户在设置里开启。安装/更新 hook 时要保留用户已有 hooks 条目，写有效 JSON 和 600 权限，绝不整文件覆盖。

### 第六步：事件与刷新

- OpenCode 继续使用 `rpc.timeline.changed`。
- mcode 没有对应事件，可选：
  1. bridge 增加 SSE 事件，OCC mcode 事件适配器转成内部 timeline 更新；
  2. 或先在前端监听 mcode 工具调用完成/会话轮次结束事件，触发 `timeline` 重新拉取；
  3. 面板写操作直接用返回的 `view` 更新 `timelineStore`。
- 两种方式都必须保证 `timelineStore` 的 `{ state, available, error }` 语义不变，不可用/网络抖动不能永久标记 `available: false`。

## 6. 运行环境与部署注意

- mcode bridge 源码：`scripts/mcode-bridge.mjs`。当前还有一份部署副本 `/opt/mcode-bridge/mcode-bridge.mjs`，改完必须同步，否则运行中的 bridge 不会包含新接口。
- 当前 bridge 由 API Monitor agent 管理，进程记录在 `/opt/api-monitor-agent/aiagent_processes.json`（实例 `inst_mcode_67459a83f3849d72`）；修改脚本并重启/杀掉进程后 agent 会自动拉起。实际 token 以进程环境 `MCODE_BRIDGE_TOKEN` 为准，不要假设 `/etc/mcode-bridge-token` 与运行中的一致。
- bridge 监听 `127.0.0.1:4097`；`/api/info` 提供健康检查。
- OCC 预览服务 `occ-preview.service`，部署命令 `cd /opt/code/OCC && npm run deploy:local`。
- 修改重要接口/harness 代码后运行 `npm run validate`（typecheck、lint、test、build）；修改 bridge 后至少跑 bridge 冒烟与 `/api/info`、timeline 接口往返。
- 前端浏览器联调优先用单进程 Playwright 脚本；mcode 会话需要注入 server 配置与认证。注意 hash 路由和活动服务器作用域。

## 7. 验收标准

- mcode 会话打开右侧 Timeline 面板不再显示「请安装 opencode.timeline 插件」，而是正常加载任务树/报告。
- mcode 模型能调用 `timeline_tree`、`timeline_plan`、`timeline_report`，任务树写入按 session_id 隔离。
- 前端对任务树执行优先级、完成、暂停/恢复、批注、配置修改后，重新打开会话仍能读到最新状态；写操作失败在界面可见。
- mcode 会话的用户消息触发规划提示词与当前任务树摘要注入；长时间不更新任务树时有提醒；hook 失败不阻塞对话。
- 删除 mcode 会话后对应时间线数据被清理。
- OpenCode 侧现有 Timeline 功能、RPC、事件和存储完全不受影响。
- `npm run validate` 通过，部署后 `occ-preview.service` 正常，bridge 运行且 `/api/info` 正常。

## 8. 相关文件清单

- `plugins/timeline/index.ts`：OpenCode 插件宿主入口
- `plugins/timeline/{tree,progress,prompts,storage,writes,config,types,tools}.ts`：待抽共享核心的逻辑
- `src/api/timeline.ts`：前端 timeline facade，当前硬编码插件 RPC
- `src/api/pluginRpc.ts`：OpenCode 插件 RPC 调用与 `PluginRpcError`
- `src/api/harness/types.ts`：HarnessAdapter 与能力表
- `src/api/harness/opencode/index.ts`：OpenCode timeline 配置
- `src/api/harness/mcode/index.ts`：mcode 适配器，当前 `timeline: false`
- `src/api/harness/mcode/native.ts`：mcode 请求封装，可放 timeline bridge 调用
- `src/api/harness/mcode/events.ts`、`src/api/events.ts`：mcode 事件映射
- `src/store/timelineStore.ts`、`src/hooks/useSessionTimeline.ts`
- `src/components/Timeline*.tsx`、`src/features/chat/TimelineActiveBar.tsx`
- `src/features/workStatus/taskTreeProgress.ts`
- `scripts/mcode-bridge.mjs` 与 `/opt/mcode-bridge/mcode-bridge.mjs`
- `/var/lib/mcode/hooks.json`（或项目 `.minimax/hooks.json`）、`/var/lib/mcode/mcp.json`、`/var/lib/mcode/config.yaml`

## 9. 回滚与注意事项

- 保留 `/tmp/opencode/occ-wip-before-mcode.patch`；不要清理或覆盖仓库已有未提交改动。
- 新增的 mcode timeline 适配应通过 capability 开关控制，出现问题时把 mcode `capabilities.timeline` 关回 `false`，前端会回到隐藏 Timeline 的现状。
- 不要在 mcode 上调用 OpenCode 的 `/api/rpc/*`；也不要把 `/session/:id/compress` 当作压缩（它是归档）。
- Hook 和工具调用失败必须降级，不能影响正常对话。
- 写桥接文件时保持 permission 端点现有行为不变，token 不要写入文档或提交到仓库。
