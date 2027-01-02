# AGENTS.md

OpenCodeUI (OCC) —— OpenCode 第三方 Web / 桌面前端界面。基于 React 19 + TypeScript + Vite + TailwindCSS 构建，支持 Tauri 桌面端与 PWA。

## 常用命令与校验流程

- **启动开发服务器**：`npm run dev` (Vite, 前端默认端口 5173)
- **类型检查**：`npm run typecheck` (TypeScript 增量检查)
- **运行单元测试**：`npm run test:run` (Vitest，全量单次运行)
- **代码规范检查**：`npm run lint` (ESLint，带缓存)
- **变更相关校验**：`npm run validate:changed` (增量 typecheck + 缓存 lint + 仅运行变更相关单测 + build)
  - 默认比较 `HEAD` 的未提交变更；跨分支校验可加 `-- --base origin/main`。
  - 若变更涉及全局构建/测试配置（vitest/vite/tsconfig/package/setup），自动回退到全量单测。
- **完整流水线验证**：`npm run validate` (`typecheck` + `lint` + 全部单测 + 插件检查 + `build`)
  - 资源紧张时可用 `npm run validate -- --low-resource`（串行 + Vitest 2 workers）或 `--serial`。
- **单测执行**：`npx vitest run path/to/target.test.ts`

### 分级校验流程

1. **小范围局部改动**：运行对应的 `npx vitest run <相关测试>`，必要时补 `npm run typecheck`。
2. **跨模块 / 业务逻辑 / UI 改动**：运行 `npm run validate:changed`（只跑变更相关单测）。
3. **提交前 / 发布前 / 修改重要接口、核心 store、通信层、全局构建或测试配置**：必须保证完整 `npm run validate` 通过。
- **部署到 occ.dmuk.org**:`npm run deploy:local`(构建 -> 校验产物版本 -> 重启 `occ-preview.service` -> 探活)
- **自动部署守护**:`npm run deploy:watch`(前台调试用;常驻由 systemd `occ-autodeploy.service` 托管,源码保存后自动重建并刷新站点)
- **时间线面板联调**:`node scripts/playwright-timeline.mjs --session="<serverId>::<sessionId>"`(Playwright 直连,一次跑完打开面板/切标签/进详情/返回全流程,失败自动截图并输出结构化 JSON)

## 仓库架构与文件域导引

修改或排查问题前，优先通过 `symbol_find` 定位符号，避免直接整文件阅读。

### 1. 通信与 API 适配层 (`src/api/`)
- `client.ts`：OpenCode 客户端初始化与单例管理。
- `events.ts` / `sse.ts`：SSE 事件流订阅、解析与重连机制。
- `session.ts`：会话生命周期调用（创建、删除、中断、恢复）。
- `v2/` 目录：OpenCode v2 原生 API 适配层（Session, Message, File, Agent, Worktree 等）。
- `turnSkeleton.ts`：轮次骨架与工具调用聚合还原逻辑。
- `pluginRpc.ts`:插件 RPC 调用(`/api/rpc/:id/:method`);goal 等无 REST 端点的能力由此读取。
- `timeline.ts`:任务树(`opencode.timeline` 插件)的读接口与载荷归一化。
- `sessionLog.ts`:读取耐久会话事件日志(`session.log`),用于回放/诊断。
- `conversation/`：对话数据模型与分层投影核心（详见 `docs/design/对话数据模型与分层投影设计.md`）：
  - `canonical.ts`：`ConversationSnapshot` / `CanonicalTurn` / `ExecutionSegment` / `AssistantStep` / `TurnSummary` 契约。
  - `normalize.ts` / `stats.ts` / `toolAdapter.ts`：Canonical 归一、唯一统计口径（含 PTC 工具计数）、工具分类与结果抽取。
  - `trigger.ts`：触发型消息分类（目标模式/自动化/后台任务/Agent 代发）与标题派生。
  - `livePatch.ts` / `livePatchBridge.ts`：`ConversationPatch` reducer 与旧实时事件桥接。
  - `editTransaction.ts`：撤回/编辑事务最小状态机契约；`stepShell.ts` 步骤壳裁剪；`summaryStrategy.ts` / `summaryLoader.ts` 摘要能力协商与缓存加载。

### 2. 状态管理 (`src/store/`)
采用轻量模块化 Store 模式（基于事件驱动与自定义 hook）：
- `messageStore.ts`：会话消息流核心存储与更新。
- `compactionRows.ts`:压缩行(`CompactionRow[]`)的纯合并/upsert/finish 逻辑。
- `messageIndexCache.ts`:消息 / part 的 id→index 缓存(引用绑定 + 按会话失效)。
- `goalStore.ts`:会话持久目标(`/goal`)的客户端缓存,由 RPC 初读 + `rpc.opencode.goal.changed` 事件更新。
- `timelineStore.ts`:会话任务树(`opencode.timeline` 插件)的客户端缓存,由 RPC 初读 + `rpc.opencode.timeline.changed` 事件更新。
- `backgroundJobStore.ts`:后台任务状态;权威来源是服务端 Job registry。
- `activeSessionStore.ts`：当前激活会话、运行状态跟踪。
- `serverStore.ts`：远程/本地服务器连接配置。
- `layoutStore.ts`：UI 布局、侧边栏折叠与面板大小。
- `editTransactionStore.ts`：每会话单例撤回/编辑事务（`revertTxId`/`draftRev` 解耦、失败重试、草稿持久化与刷新 restore）。
- `conversationCache.ts`：摘要/展开明细/编辑草稿缓存（内存 LRU + IndexedDB，禁止 localStorage 存大摘要）。

### 3. 业务特征模块 (`src/features/`)
- `chat/`：聊天主界面，包含虚拟列表、流式消息渲染与滚动控制：
  - `ChatArea.tsx`：主聊天区域容器。
  - `conversationNodes/`:单个时间线节点渲染(divider / compaction / message / process-shell);`ChatArea` 按 kind 分派。
  - `virtual/useAutoScroll.ts`：自动滚动触底与粘底逻辑。
  - `chatPageModel.ts`：会话滚动锚点恢复与计算。
  - `projection/`：Canonical 投影纯函数与行级视图：`turnAssembler.ts`、`stepProjector.ts`、`rowModel.ts`、`RowViews.tsx`、`ProjectedRowsVirtualList.tsx`、`useCanonicalRows.ts`、`outlineFromSummaries.ts`；`CanonicalProjectionView` 由 flag `occ:canonical-projection` 控制预览（默认关闭）。
  - `live/`：活动轮实时合批 store（`liveTurnStore.ts`）与 `LiveTurnView.tsx`；`useGlobalEvents` 通过 `LivePatchBridge` 喂 patch。
- `message/`：单条消息渲染、Markdown 语法高亮、工具调用卡片（ToolCall）。
- `attachment/`：文件附件、图片粘贴与预览。
- `sessions/`：会话列表、归档管理与历史记录。
- `workStatus/`：任务执行状态指示器、吞吐量监控与插件面板。
  - `taskTreeProgress.ts`：任务树加权进度（与插件 `progress.ts` 同口径）。
  - `WorkStatusTaskTreeSection.tsx`：任务树板块（`taskTree` section）。

### 4. 关键通用 Hooks (`src/hooks/`)
- `sessionTurnStats.ts` / `sessionStatsCompute.ts`：会话耗时、Token 用量与工具执行统计。
- `useDynamicVirtualScroll.ts`：动态高度虚拟滚动实现。
- `useSessionManager.ts`：会话切换、数据合并与协调。
- `useSessionGoal.ts`:读取会话目标(写入口走 `/goal` 命令)。
- `useReconcileBackgroundJobs.ts`:用 `job.list` 校正后台任务。
- `compactionEvents.ts` / `pendingRequests.ts`:压缩状态机、权限/提问待处理请求。
- `useGlobalEvents.ts`：SSE 分发 + `LivePatchBridge → liveTurnStore` 活动轮 Canonical 实时状态。

### 5. 独立辅助项目
- `src-router/`：Rust 编写的动态网关服务（基于 Caddy/Axum），不参与前端 Vite 构建，仅在特定 Docker 容器与网关部署中使用。
- `src-tauri/`：Tauri 桌面端客户端配置与 Rust 原生绑定。

## 开发与调试规范

1. **定位优先**：
   - 定位函数、组件或类型定义时，优先使用 `symbol_find` 获取行号。
   - 读取大文件（如 `ChatArea.tsx`）严禁全量整读，必须配合 `offset` 与 `limit` 针对性阅读。
2. **测试驱动与测试覆盖**：
   - 业务逻辑文件（`*.ts`）必须伴随同目录的单元测试（`*.test.ts`）。
   - 修改 bug 时，优先编写或修改针对性的单元测试以重现并验证修复。
3. **性能感知**：
   - 聊天界面涉及高频流式渲染，避免在 `ChatArea` 渲染循环中引入深拷贝或重计算。
4. **浏览器联调**：
   - 用 `scripts/playwright-*.mjs` 这类单进程脚本，不要用 `playwright-cli` 逐步敲：每条 CLI 命令都要新起客户端并与常驻 daemon 握手，单步 5~10 秒，一轮面板调试 20+ 步就是好几分钟。
   - 路由是 hash 形式 `#/session/<serverKey>?dir=<dir>`；写成 `/session/xxx` 会一直停在首页。
   - `serverKey` 必须是「服务器作用域」的 `<serverId>::<sessionId>`，裸 `ses_xxx` 在非活动服务器下打不开，且 `callPluginRpc` 会因 baseUrl 与认证不匹配而一律 401。
   - React 受控输入用原生 setter + `dispatchEvent('input')` 赋值，`fill()` 有时只改 DOM 不改 state。
   - 改完样式先断言 DOM（`page.evaluate` 查节点属性），再截图；HMR 卡住时直接重启 dev server 比反复刷新更快。
   - 想给 `local` 服务器补认证时，用 `context.addInitScript` 在首个 `goto` **之前**写 localStorage。加载后再写无效：`serverStore` 已用旧值初始化且不会重读，表现是 RPC 一律 401 而配置看着是对的。同时**只能补 auth，不能覆盖整个列表**。
