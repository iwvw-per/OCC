# mcode 端点清单与 OCC 适配情况

数据来源：本机安装的 `@minimax-ai/code@0.9.4`，从 `chunks/chunk-TSUMVOS2.js` 的 DesktopService 路由元数据提取。
所有 HTTP 路由前缀为 `/minimax-desktop/api/v1`，另外由 `scripts/mcode-bridge.mjs` 暴露 `/api/info` 健康检查。

## 1. 总览

- 端点总数：**534**（按 method + path 去重）。
- JSON-RPC 方法：`initialize`、`initialized`、`desktopService/transport`、`runtime/authContext`、`account/read`、`account/login/start`、`account/login/cancel`、`account/logout`、`server/prepareRestart`。
- OCC 当前实际调用约 110 个端点，覆盖会话与扩展读取、消息、权限、提问、文件读写/预览/上传、Git 读写、项目读取、模型提供商管理、Skills、插件/MCP 管理。

| 域 | 端点数 | OCC 覆盖 |
| --- | ---: | --- |
| session | 67 | 主链路与扩展读取、队列细项、rewind preview、turn-diff 回滚重放、sidechat、turn-continuation、review annotation/plan 等已适配 |
| file | 50 | 约 14 个已适配，缺上传、预览、review、git 写操作、worktree 管理细项 |
| memory | 38 | 全部端点通过命名读取 + nativeCallMemoryEndpoint 通用转发适配；完整记忆管理界面未接 |
| model-access | 33 | 核心命名读写 + nativeCallModelAccessEndpoint 通用转发覆盖剩余 login/packages/import/scan/borrow/delivery 等端点；管理界面未接 |
| merge-requests | 31 | 全部 31 个端点已适配 native 与核心 OCC API（列表/徽标/关联/创建/变更/合并/评论/评审等） |
| mcp | 29 | servers/runtime 读取与开关、runtime sync/test/call、runtime tools/详情、native-tools、项目级 approve/revoke、hooks 读写与 scope 开关已适配 |
| agent | 26 | 仅 Agent 列表，CRUD/assignments/config 未适配 |
| bunny | 26 | 已提供 alarms/backups/ensure/reactions/preset/read-state/telemetry/trace/working-state 等全部命名封装，并增加 probeMcodeDomainAvailability 能力探测（404/501=未实现，502=需鉴权） |
| model-providers | 18 | 已适配 list/presets/api-key/来源/增删改测试/发现模型/参数更新 |
| project | 15 | 列表/最近/会话读取、创建、pin/hide、排序、sidebar 查询与移动已适配；本地运行时不支持 sidebar/query 时自动降级到 /projects 并标记 fallback |
| channel | 14 | 全部 14 个端点已提供命名封装（bindings/connections/各平台绑定与配对） |
| extension | 14 | 仅 command/run |
| skill-evolve | 14 | 历史/提案/信号/生命周期/usage 已适配，并在 Agent 设置页展示提案与处理动作 |
| drive | 13 | 已提供流量/站点设置/发布/别名/水印/websites 等命名封装 |
| plugins | 12 | installed/enabled/开关/refresh/install/update/uninstall/github preview+import、插件市场列表/自动更新/移除/刷新已适配 |
| preferences | 12 | 仅 global-instructions 读取 |
| miniapps | 11 | 已提供 launchpad creations/host-session/ideas/state/suggestions 全部命名封装 |
| skill | 8 | 已适配详情/文件/启用/创建/preview/install |
| artifact-spaces | 7 | 未适配 |
| debug | 7 | 未适配 |
| assignment-executor | 6 | 未适配 |
| share | 6 | 未适配 |
| canvas | 5 | 未适配 |
| cron | 5 | 未适配 |
| hooks | 5 | 列表/创建/更新/删除/启用与 scope 开关已适配，Agent 设置页（mcode）提供用户级 Hooks 管理 |
| permission | 5 | 权限与提问主链路已适配 |
| plugin-marketplaces | 5 | 列表/新增/自动更新/移除/刷新已适配 |
| model-provider-candidates | 4 | 已适配 native/API 通用转发与 list 封装 |
| agent-import | 3 | 未适配 |
| lark | 3 | 未适配 |
| models | 3 | 仅 /models/list |
| sandbox | 3 | 未适配 |
| session-file-syncs | 3 | 未适配 |
| agent-shell | 2 | 未适配（PTY 端点返回不支持） |
| artifacts | 2 | 未适配 |
| fs | 2 | 未适配 |
| marketplace | 2 | 插件列表与详情已适配 |
| pin | 2 | 未适配 |
| questionnaire | 2 | 已适配 |
| review | 2 | 未适配 |
| workspace | 2 | 未适配 |
| echo | 1 | 未适配 |
| events | 1 | 已适配 |
| field_echo | 1 | 未适配 |
| header_echo | 1 | 未适配 |
| hook-scopes | 1 | 未适配 |
| nested_field_echo | 1 | 未适配 |
| nested_query_binding_echo | 1 | 未适配 |
| path_echo | 1 | 未适配 |
| ping | 1 | 未适配 |
| query_binding_echo | 1 | 未适配 |
| runtime | 1 | 未适配 |
| session-handoff | 1 | 未适配 |
| sidebar | 1 | 未适配 |
| skill-hub | 1 | 只读列表可走 /skill-hub（未接 UI） |
| skills | 1 | /skills、/runtime/skills 与扩展查询参数已适配 |
| stream_echo | 1 | 未适配 |
| workspace-indexing | 1 | 未适配 |

## 2. OCC 现有适配映射与缺口

| 能力 | mcode 端点 | OCC 入口 | 状态 | 说明 |
| --- | --- | --- | --- | --- |
| 会话列表 | GET /session/search | nativeListSessions | 已适配 | workspace_dirs/keyword/limit/include_archived/分页；仅 status_type=1 视为 busy |
| 会话详情 | GET /session/:id | nativeGetSession | 已适配 | 映射 agent/model/workspace/visibility/session_kind/status；session 接口本身无 tokens |
| 创建会话 | POST /agent/:name/session | nativeCreateSession | 已适配 | 固定 agent=mavis |
| 更新/归档/删除 | PATCH /session/:id、POST archive、DELETE /session/:id | nativeUpdateSession / nativeRemoveSession | 已适配 |  |
| 中断/压缩/fork | POST abort/compress/fork、GET /session/:id/fork/options | nativeInterruptSession / nativeCompactSession / nativeForkSession / nativeGetSessionForkOptions | 已适配 | fork 支持标题、建议标题、独立 worktree 选项；消息操作栏走 ForkMessageDialog 读取 fork options，用户消息分叉保留草稿恢复 |
| rewind | GET /session/:id/rewind/preview、POST /session/:id/rewind、POST /session/:id/turn-diff/revert|reapply | nativeRevertMessage / nativePreviewSessionRewind / nativeRevertTurnDiff / nativeReapplyTurnDiff | 已适配 | 物理回退消息与 turn diff；无对应 unrevert，UI 已关闭 redo；preview 与 turn-diff 回滚/重放已接 native 与 OCC API；变更面板 turn 模式提供回滚/重放按钮；撤销前展示 rewind preview 确认轮次与文件数 |
| 原生编辑重发 | POST /session/:id/message/edit | nativeEditSessionMessage / editSessionMessage | 已适配 | 支持 content/attachments/rewind_turn_diff；撤回同步失败时以原生编辑原子完成回退+替换+重发，并恢复草稿 |
| 消息列表 | GET /session/:id/message | nativeListMessages | 已适配 | before 游标翻页；映射完整 usage/cache/context_window/raw_json 耗时/工具时长/attachment（含 snake_case）；mcode ask_user 工具入参与结果 answers 归一成 OCC 提问形状 |
| 发送消息 | POST /session/:id/message (SSE) | nativePrompt / readMcodeMessageStream | 已适配 | 文本+附件按 schema snake_case 发送；model 带 variant 透传；type 2/6、旧 session_status（finished/aborted/error）均已映射 |
| 队列/steer | GET/POST/PATCH/DELETE /session/:id/queue、queue/reorder、steer、queue/:item_id/sidechat | nativeSessionQueue / inbox / nativeUpdateMcodeQueueItem / nativeCreateSideChatFromQueue | 已适配 | 入队/投递/取消/重排/原地编辑与队列项转 sidechat 已接 native 与 OCC API |
| 用量统计 | GET /session/:id/usage | nativeGetSessionContext | 已适配 | summary 作为跨压缩累计兜底，逐条 assistant 用于回填 |
| 活动状态 | GET /session/:id/activity | nativeGetSessionActivity / adaptMcodeSessionActivity | 已适配 | 结构化状态枚举与 items；工作状态面板新增 mcode 活动板块（5s 轮询，idle 空态隐藏）；消息流收尾优先用单会话 activity 判断 idle |
| 上下文摘要 | GET /session/:id/peek-context | nativeGetSessionPeekContext | 已适配 | 接入 HarnessSessionCapability 与 OCC API；工作状态面板「会话摘要」板块展示 peek-context 与 input-summaries |
| 输入摘要 | GET /session/:id/input-summaries、sources、sources/detail、files | nativeListSessionInputSummaries / nativeListSessionSources / nativeGetSessionSourceDetail / nativeListSessionFiles | 已适配 | 接入 HarnessSessionCapability 与 OCC API；工作状态面板「会话摘要」板块展示 peek-context 与 input-summaries |
| 上下文回填 | GET /session/:id/message + /usage | nativeGetSessionContext | 已适配 | 输出 v2 形状 assistant + summary，contextBackfill 可回填 totals、逐条 tokens/time、contextWindow |
| 模型列表 | GET /models/list | nativeGetProviders / adaptMcodeProviders | 已适配 | context_limit 缺失时由消息 usage.context_window / context_usage.context_window_tokens 回退 |
| Agent 列表 | GET /agent、POST /agent/get、delete、config/get、PUT /agent/config | nativeListAgents / nativeGetAgentDetail / nativeGetAgentConfig / nativeSaveAgentConfig / nativeDeleteAgent | 已适配 | 列表/详情/创建/更新/config 读写/删除/assignments 已接 native 层与 OCC API；Agent 设置页（mcode）提供列表/新建/删除；会话 agent 创建后不可切换 |
| 权限 | GET /permission/requests、agent/:name/permission/:id/reply、batch-reply、DELETE requests/:id、GET/PUT /permission/mode | nativeGetPermissionRequests / nativeReplyPermissionRequest 等 | 已适配 | 兼容列表 snake_case 与事件 camelCase 字段；缺旧 question/:id/reply|reject 端点 |
| 提问表单 / Plan | GET /questionnaire/pending、agent/:name/questionnaire/:id/reply|dismiss；POST /session/:id/message 的 client_intent；session.interaction_mode.changed | nativeListQuestionnaires / nativeReplyQuestionnaire / nativeDismissQuestionnaire | 已适配 | 保留 schema_version/allow_other/requester；兼容 modePayload.planReview / plan entry；输入工具栏提供计划模式切换并透传 plan-entry/plan-exit；Plan Review 卡片支持批准/跳过/反馈 |
| 文件 | GET /file/tree、content、search、status、diffs、metadata、preview、open/reveal/open-in-ide、POST file/save、upload/* | nativeListWorkspaceFiles / nativeGetWorkspaceFileMetadata / nativePreviewWorkspaceFile / nativeBeginWorkspaceFileUpload / nativeListIdeApps / nativeOpenWorkspaceFileInIde / nativeRevealWorkspaceFile / nativeOpenWorkspaceFile | 已适配 | 补齐 metadata/preview/分块上传与 IDE 列表/在 IDE 打开/定位/系统打开；文件右键菜单接入 IDE 项；缺 review/*、file/watch、search/stream |
| Git | GET /file/git/metadata、branches、branch-picker、changes、worktrees、graph、POST commit、commit-and-push、push、create-branch、checkout、change-action、file/commit-message | nativeGetGitInfo / nativeGetWorkspaceGitChanges / nativeCommitWorkspaceGit / nativeCheckoutWorkspaceGitBranch 等 | 已适配 | 工作区 diff 走 /file/diffs?scope=all 带 patch；branch 模式退回同一份工作区 diff；Git 写操作已接 native 层，gitWrite 仍为 false（init 不支持） |
| 项目 | GET /projects、/project/recents、/project/sessions、POST /project、pin/hide、PUT /projects/order、sidebar query/move | nativeGetProjectsList / nativeCreateProject / nativeSetProjectFlag / nativeSetProjectsOrder / nativeQueryProjectSidebar | 已适配 | 兼容 {sessions:[{session}]} 与 projects[].sessions；创建/置顶/隐藏/排序与 sidebar 查询移动已接 native 层 |
| Sidechat / Turn Continuation | POST /session/:id/sidechat、queue/:item_id/sidechat、GET/POST turn-continuation | nativeCreateSideChat / nativeCreateSideChatFromQueue / nativeInspectTurnContinuation / nativeContinueTurn | 已适配 | 已接 native、OCC API 与聊天输入区入口：「继续本轮」按钮先 inspect 再 continue，「侧边对话」按钮创建 sidechat 并跳转新会话 |
| Git Review | POST /file/git/review/commits/list、content、diffs/list、search、summary | nativeListWorkspaceReviewCommits / nativeGetWorkspaceReviewContent / nativeListWorkspaceReviewDiffs / nativeSearchWorkspaceReview / nativeGetWorkspaceReviewSummary | 已适配 | 已接 native 与 OCC API |
| Merge Requests | POST /merge-requests/session/list|badges|link|unlink、create、changes、merge、review/*、discussions/*、notes/*、github-star、upload 等 31 个端点 | src/api/harness/mcode/mergeRequests.ts | 已适配 | 全部端点已接 native，并在 mcodeAdmin 暴露核心会话/MR 操作 API |
| Project Sidebar | POST /project/sidebar/query|move、PUT /projects/order 等 | nativeQueryProjectSidebar / nativeMoveProjectSidebar | 已适配（带降级） | 本地运行时 404/501 时返回 `{projects, fallback:true}`，由 /projects 降级读取；工作区设置页展示项目并支持 pin/hide/上下移动（仅相邻 workspace 项目可移动；fallback 时禁用操作）；已用两个真实 workspace 项目验证移动 200 与顺序持久化 |
| Model Access | GET /model-access/list、POST failover/get|set、policy/global|target、usage/query | nativeListModelAccess / nativeGetModelAccessFailover / nativeSetModelAccessFailover / nativeSetModelAccessGlobalPolicy / nativeSetModelAccessTargetPolicy / nativeQueryModelAccessUsage | 已适配 | 已接 native 与 OCC API，管理界面待接 |
| Memory | POST /memory/v2/status、sessions/list|doc、/memory/search | nativeGetMemoryV2Status / nativeListMemoryV2Sessions / nativeGetMemoryV2SessionDoc / nativeSearchMemory | 已适配 | 已接 native 与 OCC API，记忆管理界面待接 |
| Hooks | GET/POST /hooks、DELETE/PUT /hooks/:hook_id、PATCH enabled、PATCH /hook-scopes/enabled | nativeListHooks / nativeCreateHook / nativeUpdateHook / nativeDeleteHook / nativeSetHookEnabled / nativeSetHookScopeEnabled | 已适配 | 已接 native、OCC API 与设置页（支持用户级 scope=1 与项目级 scope=2，项目级需填项目目录） |
| 后台任务 | GET background-tasks、GET :task_id、POST :task_id/stop、DELETE :task_id、GET :task_id/output | backgroundTasks.ts / jobs.list / jobs.cancel / jobs.delete / shell 输出 | 已适配 | 兼容数字状态 0..6 与字符串状态；输出走分页接口并传所属 sessionID；cancel 用 taskID→sessionID 映射直达 |
| 目标 | GET/POST/PATCH/DELETE /session/:session_id/goal、dismiss | goal.get + command.executeCommand | 已适配 | `/goal pause|resume|clear` 映射 PatchGoal/DeleteGoal；事件 thread_goal.updated/cleared 同步 GoalBar |
| 扩展命令 | POST /extension/command/run | command.executeCommand | 已适配 | goal 命令走原生 goal 端点；其余命令转发 extension/command/run；extension render/press/input/select/island/share 未适配 |
| Skills | GET /skills、/runtime/skills、GET/PATCH /skill/:name、file(s)、enabled、POST /skill、preview、install | nativeGetSkills / nativeGetSkill / nativeSetSkillEnabled / nativeCreateSkill / nativeInstallSkill 等 | 已适配 | skill 通过 prompt 中的 /skillId 触发；详情/文件/启用/创建/预览/安装已接 native 层；skill-evolve 未适配 |
| 插件 | GET /plugins/installed、enabled、POST enable/disable、install/update/uninstall、github preview/import、refresh、plugin-marketplaces/* | nativeGetPlugins / nativeSetPluginEnabled / nativeMutatePlugin / nativePreviewGithubPlugin / nativeImportGithubPlugin / nativeListPluginMarketplaces 等 | 已适配 | 安装/更新/卸载、GitHub 预览导入、插件市场管理、marketplace 插件列表/详情与新增市场已接 native 层与 OCC API |
| MCP | GET /mcp/servers、runtime/servers、POST/PATCH servers、POST auth/start、PUT oauth/client-secret、POST runtime/servers/:name/auth|disable、runtime sync/test/call/tools、project inspect/approve/revoke、runtime/auth/status、GET/PUT/PATCH hooks | nativeGetMcpServers / nativeSyncMcpRuntimeServers / nativeTestMcpServer / nativeCallMcpRuntimeTool / nativeApproveProjectMcpServer / nativeInspectProjectMcp / nativeRevokeProjectMcpServer / nativeGetMcpRuntimeAuthStatus 等 | 已适配 | 适配 auth_state/auth_status 与 oauth client_secret 独立端点；runtime tools/call/sync/test 与项目 .mcp.json 预览（状态/target/env vars）/批准/撤销/认证 Chip 已接 McpPanel；hooks 读写已接 native；hooks 执行链路/市场未适配 |
| 配置 | GET /preferences/global-instructions、GET/PUT /permission/mode、GET /models/list、model-providers/*；bridge /occ/runtime-config | nativeGetConfigBundle / nativeGetMcodeRuntimeConfig / nativeSetMcodeRuntimeConfig 等 | 已适配（经 bridge） | config=false 仍保持；子代理并发 maxConcurrentPerSession 与压缩阈值 compactionTriggerAt 经 bridge 原子读写 config.yaml（保留注释/其它字段），设置页与上下文圆环可编辑；model-providers 面板已接 |
| 事件流 | GET /events SSE | src/api/events.ts | 已适配 | session.created/model_updated/workspace_updated/visibility_updated 异步 GetSession 补齐完整信息；映射 permission/questionnaire/compaction/llm_retry/background_task/goal/mcp/vcs/queue/prompt_suggestion/session.interaction_mode.changed/subagent.execution；子代理执行事实驱动 childSessionStore 状态/模型/插件信息并在工作状态与详情弹窗展示；输入建议已接入 PromptSuggestionChip；activity/agent 事件未接 |
| Cron/Automations | GET/POST /cron/definitions、PATCH/DELETE /cron/definitions/:cron_id、POST /cron/definitions/:cron_id/runs | src/api/mcodeCron.ts | 已适配 | OCC AutomationInfo 双向映射：prompt 动作、cron/at/every（整分钟/小时/天转 cron）、session/new target；shell/code/event 动作显式报错 |
| 洋葱分层投影（bridge 扩展） | GET /session/:id/projection?layer=turn|block、/session/:id/projection/part | src/api/onionProjection.ts / OnionTurnProcess.tsx | 已适配 | onion-v1：L1 轮壳、L2 块明细、L3 部件明细逐层懒加载；支持 404 自动回退旧 hydrate；实测本对话最大轮 L1 20 块 17KB、L2 1.4~3KB、L3 14.5KB |
| LLM 上下文检查器 | GET/PUT /debug/llm-context/capture、GET /debug/llm-context/sessions、GET/DELETE /session/:id/debug/llm-context、calls/:call_id | src/api/harness/mcode/native.ts / LlmContextInspector | 已适配 | 上下文详情弹窗提供捕获开关、会话列表、调用列表与 request/response JSON 查看、清空历史 |

## 3. 已修复的数据链路问题（对应本地会话 mvs_d9d5ab163549442db00336cac643b101）

1. `adaptMcodeMessage` / `extractMcodeMessageUsage` 映射完整 tokens（input/output/reasoning/cache.read/write/cost/context_window）与 `raw_json.usage` 的 request/decode 耗时，并兼容顶层 `context_usage`；工具调用用 `tool_call_duration_ms` 计算耗时。
2. 消息 usage 时间点拆分为 created/firstToken/streamed/completed，轮次统计可识别已结算助手步。
3. `nativeGetSessionContext` 同时输出逐条 assistant 与 `/usage` summary，`contextBackfill` 优先采用 summary 作为会话累计兜底，并把 contextWindow 一并回填。
4. `adaptMcodeSession` 修正 session 状态枚举（仅 1 busy）并保留 visibility/session_kind；`nativeActiveSessions` 与 `mapMcodeSessionStatus` 口径一致。
5. `adaptMcodeMessage` 附件读取 `meta.file_name/mime_type/local.data_url` 等 snake_case 字段，`nativePrompt` 按同一 schema 发送附件。
6. 权限/提问/MCP/项目/Git/worktree/fork/后台任务等已按实际路由 schema 与本地实测响应修正（详见上表）。

## 4. 已知限制与后续优先级

1. mcode rewind 是物理回退，没有 unrevert，OCC 侧已隐藏 redo；如需完整重做必须另存被删消息并在客户端重放。
2. branch/committed diff 没有独立基线端点，当前与 git 工作区 diff 共用 `/file/diffs?scope=all`。
3. 会话 agent 在创建时固定，OCC 创建会话固定 mavis，暂无会话级切换 agent 端点；模型 variant 已随 SendMessageReq.model.variant 透传。
4. 文件/Git 写操作与 review/*、runtime MCP tools/call/sync、hooks、插件安装更新与市场、Skills/skill-evolve、Agent CRUD/assignments、sidechat/turn-continuation、Cron、Fork options、原生 message/edit、计划模式/Plan Review、子代理执行时间线 均已接 native 与 OCC API/UI；hooks、项目侧栏、review 面板等高层 UI 待后续接入。
6. 回复延迟修复：mcode 收尾判定忽略末尾 system event 载体并对终态流+可见正文快速定稿，避免快照回拉/5s 兜底导致最终回复延迟显示。
5. Memory、merge-requests、bunny、channel、drive、miniapps、model-access 等域与当前 OCC 主链路无直接关系，保持不接或按后续需求单独适配。

## 5. 完整端点清单

### session (67)

- `DELETE /session/:id` (DeleteSession)
- `GET /session/:id` (GetSession)
- `PATCH /session/:id` (UpdateSession)
- `POST /session/:id/abort` (AbortSession)
- `GET /session/:id/activity` (GetSessionActivity)
- `POST /session/:id/archive` (ArchiveSession)
- `POST /session/:id/cloud-handoff/:dispatch_id/approve` (ApproveLocalSessionHandoff)
- `GET /session/:id/cloud-handoff/eligibility` (GetLocalSessionHandoffEligibility)
- `POST /session/:id/cloud-results/:result_id/download` (DownloadSessionResult)
- `POST /session/:id/cloud-results/:result_id/overwrite` (OverwriteSessionResult)
- `POST /session/:id/compress` (CompressSession)
- `GET /session/:id/diff` (GetSessionDiff)
- `POST /session/:id/file-syncs/query` (GetSessionFileSyncs)
- `POST /session/:id/file-syncs/record` (RecordSessionFileSync)
- `GET /session/:id/files` (ListSessionFiles)
- `POST /session/:id/fork` (ForkSession)
- `GET /session/:id/fork/options` (GetSessionForkOptions)
- `GET /session/:id/gen-ui/states` (ListGenUiWidgetStates)
- `PUT /session/:id/gen-ui/states/:widget_id` (SetGenUiWidgetState)
- `GET /session/:id/input-summaries` (ListSessionInputSummaries)
- `GET /session/:id/message` (GetMessages)
- `POST /session/:id/message` (SendMessage)
- `POST /session/:id/message/edit` (EditSessionMessage)
- `GET /session/:id/peek-context` (GetPeekContext)
- `POST /session/:id/promote` (PromoteSideChat)
- `GET /session/:id/prompt-suggestion` (GetPromptSuggestion)
- `POST /session/:id/prompt-suggestion/cancel` (CancelPromptSuggestion)
- `GET /session/:id/queue` (ListQueueMessages)
- `POST /session/:id/queue` (EnqueueMessage)
- `DELETE /session/:id/queue/:item_id` (DeleteQueueItem)
- `GET /session/:id/queue/:item_id` (GetQueueItem)
- `PATCH /session/:id/queue/:item_id` (UpdateQueueItem)
- `POST /session/:id/queue/:item_id/sidechat` (CreateSideChatFromQueue)
- `POST /session/:id/queue/reorder` (ReorderQueue)
- `POST /session/:id/remote-message` (SendRemoteMessage)
- `POST /session/:id/resume` (ResumeSession)
- `POST /session/:id/rewind` (RewindSession)
- `GET /session/:id/rewind/preview` (GetSessionRewindPreview)
- `POST /session/:id/sidechat` (CreateSideChat)
- `GET /session/:id/sources` (ListSessionSourceHistory)
- `GET /session/:id/sources/detail` (GetSessionSourceDetail)
- `POST /session/:id/steer` (SteerSession)
- `GET /session/:id/tool_call_result` (GetSessionToolCallResult)
- `GET /session/:id/turn-continuation` (InspectTurnContinuation)
- `POST /session/:id/turn-continuation` (ContinueTurn)
- `GET /session/:id/turn-diff` (GetTurnDiff)
- `POST /session/:id/turn-diff/reapply` (ReapplyTurnDiff)
- `POST /session/:id/turn-diff/revert` (RevertTurnDiff)
- `GET /session/:id/usage` (GetSessionUsage)
- `GET /session/:session_id/background-tasks` (ListBackgroundTasks)
- `DELETE /session/:session_id/background-tasks/:task_id` (DeleteBackgroundTask)
- `GET /session/:session_id/background-tasks/:task_id` (GetBackgroundTask)
- `GET /session/:session_id/background-tasks/:task_id/output` (ReadBackgroundTaskOutput)
- `POST /session/:session_id/background-tasks/:task_id/stop` (StopBackgroundTask)
- `DELETE /session/:session_id/debug/llm-context` (ClearSessionLlmContextHistory)
- `GET /session/:session_id/debug/llm-context` (GetSessionLlmContextOverview)
- `GET /session/:session_id/debug/llm-context/calls/:call_id` (GetSessionLlmContextCall)
- `DELETE /session/:session_id/goal` (DeleteGoal)
- `GET /session/:session_id/goal` (GetGoal)
- `PATCH /session/:session_id/goal` (PatchGoal)
- `POST /session/:session_id/goal` (CreateGoal)
- `POST /session/:session_id/goal/dismiss` (DismissGoal)
- `POST /session/:session_id/review/annotation/resolve` (ResolveAnnotationTarget)
- `GET /session/:session_id/task-suggestions` (ListTaskSuggestions)
- `POST /session/:session_id/task-suggestions/:id` (UpdateTaskSuggestion)
- `POST /session/cron/deliver` (DeliverCron)
- `GET /session/search` (SearchSessions)

### file (50)

- `POST /file/commit-message` (SuggestCommitMessage)
- `GET /file/content` (ReadWorkspaceFile)
- `GET /file/diff` (GetWorkspaceFileDiff)
- `GET /file/diff-context` (GetWorkspaceDiffContext)
- `GET /file/diffs` (ListWorkspaceFileDiffs)
- `GET /file/git/branch-picker` (GetWorkspaceGitBranchPicker)
- `GET /file/git/branches` (GetWorkspaceGitBranches)
- `GET /file/git/branches/recent` (ListWorkspaceRecentBranches)
- `GET /file/git/branches/search` (SearchWorkspaceGitBranches)
- `POST /file/git/change-action` (ApplyWorkspaceGitChangeAction)
- `GET /file/git/changes` (GetWorkspaceGitChanges)
- `POST /file/git/checkout` (CheckoutWorkspaceGitBranch)
- `POST /file/git/commit` (CommitWorkspaceGit)
- `POST /file/git/commit-and-push` (CommitAndPushWorkspaceGit)
- `POST /file/git/create-branch` (CreateWorkspaceGitBranch)
- `GET /file/git/default-branch` (GetWorkspaceGitDefaultBranch)
- `GET /file/git/graph` (GetWorkspaceGitGraph)
- `POST /file/git/invalidate` (InvalidateWorkspaceGitSnapshot)
- `POST /file/git/invalidate-all` (InvalidateAllWorkspaceGitSnapshots)
- `GET /file/git/metadata` (GetWorkspaceGitMetadata)
- `GET /file/git/probe` (ProbeWorkspaceGit)
- `POST /file/git/push` (PushWorkspaceGit)
- `POST /file/git/review/commits/list` (ListWorkspaceReviewCommits)
- `POST /file/git/review/content` (GetWorkspaceReviewFileContent)
- `POST /file/git/review/diffs/list` (ListWorkspaceReviewFileDiffs)
- `POST /file/git/review/search` (SearchWorkspaceReviewDiffs)
- `POST /file/git/review/summary` (GetWorkspaceReviewSummary)
- `GET /file/git/worktrees` (ListWorkspaceGitWorktrees)
- `POST /file/git/worktrees` (CreateWorkspaceGitWorktree)
- `GET /file/git/worktrees/managed` (ListManagedWorkspaceGitWorktrees)
- `POST /file/git/worktrees/managed/remove` (RemoveManagedWorkspaceGitWorktree)
- `POST /file/git/worktrees/managed/remove-batch` (RemoveManagedWorkspaceGitWorktreesBatch)
- `POST /file/git/worktrees/remove` (RemoveWorkspaceGitWorktree)
- `POST /file/git/worktrees/restore` (RestoreSessionWorktree)
- `GET /file/ide-apps` (ListIdeApps)
- `GET /file/metadata` (GetWorkspaceFileMetadata)
- `POST /file/open` (OpenWorkspaceFile)
- `GET /file/open-app` (OpenWorkspaceApp)
- `POST /file/open-in-ide` (OpenWorkspaceFileInIde)
- `GET /file/preview` (PreviewWorkspaceFile)
- `POST /file/reveal` (RevealWorkspaceFile)
- `POST /file/save` (SaveWorkspaceFile)
- `GET /file/search` (SearchWorkspaceFiles)
- `GET /file/status` (GetWorkspaceFileStatus)
- `GET /file/tree` (ListWorkspaceFileTree)
- `POST /file/upload/abort` (AbortWorkspaceFileUpload)
- `POST /file/upload/append` (AppendWorkspaceFileUpload)
- `POST /file/upload/begin` (BeginWorkspaceFileUpload)
- `POST /file/upload/commit` (CommitWorkspaceFileUpload)
- `POST /file/watch` (WatchWorkspaceFiles)

### memory (38)

- `POST /memory/append` (AppendMemory)
- `POST /memory/archive/get` (GetMemoryArchive)
- `POST /memory/archive/list` (ListMemoryArchive)
- `POST /memory/cleanup/archive-old` (ArchiveOldMemoryDaily)
- `POST /memory/cleanup/snapshot` (SnapshotForMemoryCleanup)
- `POST /memory/cleanup/trigger` (TriggerMemoryCleanup)
- `POST /memory/daily/append` (AppendMemoryDaily)
- `POST /memory/daily/delete` (DeleteMemoryDaily)
- `POST /memory/daily/get` (GetMemoryDaily)
- `POST /memory/daily/list` (ListMemoryDaily)
- `POST /memory/daily/write` (WriteMemoryDaily)
- `POST /memory/edit` (EditMemory)
- `POST /memory/get` (GetMemory)
- `POST /memory/search` (SearchMemory)
- `POST /memory/summary/write` (WriteMemorySummary)
- `POST /memory/topics/append` (AppendMemoryTopic)
- `POST /memory/topics/delete` (DeleteMemoryTopic)
- `POST /memory/topics/edit` (EditMemoryTopic)
- `POST /memory/topics/get` (GetMemoryTopic)
- `POST /memory/topics/list` (ListMemoryTopics)
- `POST /memory/topics/search` (SearchMemoryTopics)
- `POST /memory/topics/write` (WriteMemoryTopic)
- `POST /memory/tracking/mark-reflected` (MarkMemoryReflected)
- `POST /memory/tracking/mark-reminded` (MarkMemoryReminded)
- `POST /memory/tracking/mark-session` (MarkMemorySession)
- `POST /memory/tracking/reflection-ts` (GetMemoryReflectionTimestamp)
- `POST /memory/tracking/unreminded` (GetUnremindedMemorySessions)
- `POST /memory/v2/forget` (ForgetMemoryV2Content)
- `POST /memory/v2/migration/accept` (AcceptLegacyMemoryMigration)
- `POST /memory/v2/migration/discard` (DiscardLegacyMemoryMigration)
- `POST /memory/v2/migration/prepare` (PrepareLegacyMemoryMigration)
- `POST /memory/v2/onboarding/complete` (CompleteMemoryV2Onboarding)
- `POST /memory/v2/onboarding/get` (GetMemoryV2Onboarding)
- `POST /memory/v2/reset` (ResetMemoryV2Scope)
- `POST /memory/v2/sessions/doc` (GetMemoryV2SessionDoc)
- `POST /memory/v2/sessions/list` (ListMemoryV2Sessions)
- `POST /memory/v2/status` (GetMemoryV2Status)
- `POST /memory/write` (WriteMemory)

### model-access (33)

- `GET /model-access/api/candidates` (ListModelAccessApiCandidates)
- `POST /model-access/api/import` (ImportModelAccessApi)
- `POST /model-access/api/scan` (ScanModelAccessApi)
- `POST /model-access/borrow/discover` (DiscoverModelAccessBorrow)
- `POST /model-access/borrow/use` (UseModelAccessBorrow)
- `POST /model-access/delivery/opt-in` (SetModelAccessDeliveryOptIn)
- `POST /model-access/delivery/sync` (SyncModelAccessDelivery)
- `POST /model-access/dev-requests/approve` (ApproveModelAccessDevRequest)
- `POST /model-access/dev-requests/dismiss` (DismissModelAccessDevRequest)
- `POST /model-access/dev-sessions/promote` (PromoteModelAccessDevSession)
- `POST /model-access/dev-sessions/reload` (ReloadModelAccessDevSession)
- `POST /model-access/dev-sessions/start` (StartModelAccessDevSession)
- `POST /model-access/dev-sessions/stop` (StopModelAccessDevSession)
- `POST /model-access/failover/get` (GetModelAccessFailover)
- `POST /model-access/failover/set` (SetModelAccessFailover)
- `GET /model-access/list` (ListModelAccess)
- `POST /model-access/login/begin` (BeginModelAccessLogin)
- `POST /model-access/login/cancel` (CancelModelAccessLogin)
- `POST /model-access/login/status` (GetModelAccessLoginStatus)
- `POST /model-access/login/submit` (SubmitModelAccessLogin)
- `POST /model-access/packages/disable` (DisableModelAccessPackage)
- `POST /model-access/packages/enable` (EnableModelAccessPackage)
- `POST /model-access/packages/export` (ExportModelAccessPackage)
- `POST /model-access/packages/import` (ImportModelAccessPackage)
- `POST /model-access/packages/preview` (PreviewModelAccessPackage)
- `POST /model-access/packages/rollback` (RollbackModelAccessPackage)
- `POST /model-access/packages/status` (GetModelAccessExtensionStatus)
- `POST /model-access/packages/uninstall` (UninstallModelAccessPackage)
- `POST /model-access/policy/global` (SetModelAccessGlobal)
- `POST /model-access/policy/target` (SetModelAccessTarget)
- `POST /model-access/public/disable` (DisableModelAccessPublicProvider)
- `POST /model-access/public/enable` (EnableModelAccessPublicProvider)
- `POST /model-access/usage/query` (QueryModelAccessUsage)

### merge-requests (31)

- `POST /merge-requests/auto-merge/cancel` (CancelMergeRequestAutoMerge)
- `POST /merge-requests/changes` (GetMergeRequestChanges)
- `POST /merge-requests/cleanup` (CleanupMergeRequestWorktree)
- `POST /merge-requests/cleanup-plan` (GetMergeRequestCleanupPlan)
- `POST /merge-requests/comments/add` (AddMergeRequestComment)
- `POST /merge-requests/comments/diff` (AddMergeRequestDiffComment)
- `POST /merge-requests/create` (CreateMergeRequest)
- `POST /merge-requests/create-defaults` (GetMergeRequestCreateDefaults)
- `POST /merge-requests/discussions/reply` (ReplyMergeRequestDiscussion)
- `POST /merge-requests/discussions/resolve` (ResolveMergeRequestDiscussion)
- `POST /merge-requests/file-content` (GetMergeRequestFileContent)
- `GET /merge-requests/github-star` (GetGitHubStar)
- `PUT /merge-requests/github-star` (AddGitHubStar)
- `GET /merge-requests/hosting-status` (GetCodeHostingStatus)
- `POST /merge-requests/job-log` (GetMergeRequestJobLog)
- `POST /merge-requests/link-candidates` (SearchMergeRequestLinkCandidates)
- `POST /merge-requests/merge` (MergeMergeRequest)
- `POST /merge-requests/merge-options` (GetMergeRequestMergeOptions)
- `POST /merge-requests/notes/delete` (DeleteMergeRequestNote)
- `POST /merge-requests/notes/update` (UpdateMergeRequestNote)
- `POST /merge-requests/retry` (RetryMergeRequestPipeline)
- `POST /merge-requests/review/discard` (DiscardMergeRequestReview)
- `POST /merge-requests/review/revoke-approval` (RevokeMergeRequestApproval)
- `POST /merge-requests/review/submit` (SubmitMergeRequestReview)
- `POST /merge-requests/reviewers/search` (SearchMergeRequestReviewers)
- `POST /merge-requests/session/badges` (BatchGetSessionMergeRequestBadges)
- `POST /merge-requests/session/link` (LinkSessionMergeRequest)
- `POST /merge-requests/session/list` (ListSessionMergeRequests)
- `POST /merge-requests/session/unlink` (UnlinkSessionMergeRequest)
- `POST /merge-requests/update` (UpdateMergeRequest)
- `POST /merge-requests/upload` (GetMergeRequestUpload)

### mcp (29)

- `POST /mcp/auth/attempts/:attempt_id/cancel` (CancelLocalMcpAuth)
- `POST /mcp/auth/attempts/:attempt_id/complete` (CompleteLocalMcpAuth)
- `POST /mcp/auth/clear` (ClearLocalMcpAuth)
- `POST /mcp/auth/start` (StartLocalMcpAuth)
- `GET /mcp/auth/states` (ListLocalMcpAuthStates)
- `POST /mcp/auth/test` (TestLocalMcpAuthTarget)
- `GET /mcp/project` (InspectProjectMcp)
- `POST /mcp/project/approve` (ApproveProjectMcpServer)
- `POST /mcp/project/revoke` (RevokeProjectMcpServer)
- `GET /mcp/runtime/auth/status` (GetLocalMcpRuntimeAuthStatus)
- `POST /mcp/runtime/call` (CallLocalMcpRuntimeTool)
- `GET /mcp/runtime/native-tools` (ListLocalMcpRuntimeNativeTools)
- `GET /mcp/runtime/servers` (ListLocalMcpRuntimeServers)
- `GET /mcp/runtime/servers/:server_name` (GetLocalMcpRuntimeServer)
- `PUT /mcp/runtime/servers/:server_name` (UpsertLocalMcpRuntimeServer)
- `POST /mcp/runtime/servers/:server_name/auth` (StartLocalMcpRuntimeAuth)
- `POST /mcp/runtime/servers/:server_name/disable` (DisableLocalMcpRuntimeServer)
- `GET /mcp/runtime/servers/:server_name/tools` (ListLocalMcpRuntimeTools)
- `GET /mcp/runtime/servers/:server_name/tools/:tool_name` (GetLocalMcpRuntimeTool)
- `GET /mcp/runtime/sync` (GetLocalMcpRuntimeSyncStatus)
- `POST /mcp/runtime/sync` (SyncLocalMcpRuntimeServers)
- `GET /mcp/servers` (ListLocalMcpServers)
- `POST /mcp/servers` (CreateLocalMcpServer)
- `DELETE /mcp/servers/:server_name` (DeleteLocalMcpServer)
- `GET /mcp/servers/:server_name` (GetLocalMcpServer)
- `PUT /mcp/servers/:server_name` (UpdateLocalMcpServer)
- `PATCH /mcp/servers/:server_name/enabled` (SetLocalMcpServerEnabled)
- `PUT /mcp/servers/:server_name/oauth/client-secret` (SetLocalMcpServerOAuthClientSecret)
- `POST /mcp/servers/:server_name/test` (TestLocalMcpServer)

### agent (26)

- `GET /agent` (ListAgents)
- `PATCH /agent` (UpdateAgent)
- `POST /agent` (CreateAgent)
- `GET /agent/:name/:session_id/questionnaire/plan-review` (GetLatestPlanReview)
- `GET /agent/:name/assignments` (ListAgentAssignments)
- `POST /agent/:name/cron/:cron_name` (CreateCron)
- `POST /agent/:name/permission/:request_id/reply` (ReplyPermission)
- `POST /agent/:name/question/:request_id/reject` (RejectQuestion)
- `POST /agent/:name/question/:request_id/reply` (ReplyQuestion)
- `GET /agent/:name/questionnaire/:request_id` (GetQuestionnaire)
- `POST /agent/:name/questionnaire/:request_id/dismiss` (DismissQuestionnaire)
- `POST /agent/:name/questionnaire/:request_id/reply` (ReplyQuestionnaire)
- `GET /agent/:name/questionnaire/pending` (GetPendingQuestionnaire)
- `POST /agent/:name/questionnaire/plugin-recommendation/declines` (RecordPluginRecommendationDecline)
- `GET /agent/:name/session` (ListSessions)
- `POST /agent/:name/session` (CreateSession)
- `POST /agent/:name/session/:id/request-compaction` (RequestCompaction)
- `POST /agent/:name/session/:id/request-rotation` (RequestRotation)
- `GET /agent/:name/session/root` (GetRootSession)
- `PUT /agent/:name/session/root` (ReplaceRootSession)
- `GET /agent/:name/session/tree` (GetSessionTree)
- `PUT /agent/config` (PutAgentConfig)
- `POST /agent/config/get` (GetAgentConfig)
- `POST /agent/delete` (DeleteAgent)
- `POST /agent/get` (GetAgent)
- `POST /agent/legacy-history-notice/get` (GetAgentLegacyHistoryNotice)

### bunny (26)

- `GET /bunny/alerts` (ListBunnyAlerts)
- `POST /bunny/alerts/:alert_id/action` (ActBunnyAlert)
- `POST /bunny/assignment/completion` (SetAssignmentCompletion)
- `GET /bunny/backups` (ListBunnyBackups)
- `POST /bunny/backups/restore` (RestoreBunnyBackup)
- `POST /bunny/ensure` (EnsureBunny)
- `GET /bunny/external-assistants` (ListBunnyExternalAssistants)
- `POST /bunny/external-assistants/manage` (ManageBunnyExternalAssistant)
- `GET /bunny/message-reactions` (ListBunnyMessageReactions)
- `POST /bunny/message-reactions/set` (SetBunnyMessageReaction)
- `POST /bunny/model-preset` (SetBunnyModelPreset)
- `POST /bunny/permission-mode` (SetBunnyPermissionMode)
- `GET /bunny/read-state` (GetBunnyReadState)
- `POST /bunny/read-state/save` (SaveBunnyReadState)
- `POST /bunny/reset` (ResetBunny)
- `GET /bunny/state` (GetBunnyState)
- `POST /bunny/task-model` (SetBunnyTaskModel)
- `GET /bunny/task-telemetry` (ListBunnyTaskTelemetry)
- `POST /bunny/task-telemetry/ack` (AckBunnyTaskTelemetry)
- `GET /bunny/trace` (ListBunnyTraceEvents)
- `POST /bunny/view-state` (ReportBunnyViewState)
- `GET /bunny/working-state` (ListWorkingStateEntries)
- `POST /bunny/working-state/add` (AddWorkingStateEntry)
- `POST /bunny/working-state/close` (CloseWorkingStateEntry)
- `POST /bunny/working-state/confirm` (ConfirmWorkingStateEntry)
- `POST /bunny/working-state/update` (UpdateWorkingStateEntry)

### model-providers (18)

- `GET /model-providers/list` (ListModelProviders)
- `GET /model-providers/minimax-api-key/status` (GetMiniMaxApiKeyStatus)
- `POST /model-providers/minimax-api-key/upsert` (UpsertMiniMaxApiKey)
- `GET /model-providers/minimax-source` (GetMinimaxModelSource)
- `POST /model-providers/minimax-source` (SetMinimaxModelSource)
- `POST /model-providers/minimax/models/:model_id/context/update` (UpdateMinimaxModelContext)
- `GET /model-providers/presets` (ListByokProviderPresets)
- `POST /model-providers/reveal-api-key` (RevealModelProviderApiKey)
- `POST /model-providers/user/:provider_id/api-keys/:key_id/unrest` (UnrestUserModelApiKey)
- `POST /model-providers/user/:provider_id/delete` (DeleteUserModelProvider)
- `POST /model-providers/user/:provider_id/duplicate` (DuplicateUserModelProvider)
- `POST /model-providers/user/:provider_id/models/:model_id/parameters/update` (UpdateUserModelParameters)
- `POST /model-providers/user/:provider_id/models/:model_id/test` (TestUserModel)
- `GET /model-providers/user/:provider_id/models/discover` (DiscoverUserModels)
- `POST /model-providers/user/:provider_id/test` (TestUserModelProvider)
- `POST /model-providers/user/:provider_id/update` (UpdateUserModelProvider)
- `POST /model-providers/user/create` (CreateUserModelProvider)
- `GET /model-providers/user/list` (ListUserModelProviders)

### project (15)

- `PATCH /project` (UpdateProject)
- `POST /project` (CreateProject)
- `POST /project/archive-sessions` (ArchiveProjectSessions)
- `POST /project/hide` (SetProjectHidden)
- `POST /project/pin` (SetProjectPinned)
- `POST /project/recent` (TouchRecentProject)
- `GET /project/recents` (ListRecentProjects)
- `GET /project/sessions` (ListProjectSessions)
- `POST /project/sidebar/agents/query` (QuerySidebarAgents)
- `POST /project/sidebar/move` (MoveSidebarProject)
- `POST /project/sidebar/query` (QuerySidebarProjects)
- `POST /project/sidebar/session` (GetSidebarSession)
- `POST /project/sidebar/sessions/query` (QuerySidebarProjectSessions)
- `GET /projects` (ListProjects)
- `PUT /projects/order` (PutProjectsOrder)

### channel (14)

- `GET /channel` (ListChannelBindings)
- `DELETE /channel/:binding_id` (UnbindChannel)
- `PUT /channel/:binding_id/target` (UpdateChannelBindingTarget)
- `GET /channel/connections` (ListChannelConnections)
- `DELETE /channel/connections/:connection_id` (DeleteChannelConnection)
- `POST /channel/connections/:connection_id/authorization/cancel` (CancelChannelAuthorization)
- `DELETE /channel/connections/:connection_id/binding` (DisconnectChannelConnection)
- `POST /channel/connections/prepare` (PrepareChannelConnection)
- `POST /channel/feishu/bind` (BindFeishu)
- `POST /channel/feishu/pairing` (BeginFeishuBotPairing)
- `POST /channel/qq/pairing` (BeginQQBotPairing)
- `POST /channel/telegram/bind` (BindTelegram)
- `POST /channel/wechat/bind` (StartWechatBind)
- `GET /channel/wechat/bind/status` (GetWechatBindStatus)

### extension (14)

- `POST /extension/applied` (AckExtensionApplied)
- `POST /extension/command/run` (RunExtensionCommand)
- `POST /extension/input` (InputExtension)
- `GET /extension/island/bundle` (GetExtensionIslandBundle)
- `POST /extension/island/fault` (ReportExtensionIslandFault)
- `POST /extension/island/message` (SendExtensionIslandMessage)
- `GET /extension/list` (ListExtensionEntries)
- `POST /extension/pane-close` (CloseExtensionPane)
- `POST /extension/press` (PressExtension)
- `POST /extension/query-answer` (AnswerExtensionQuery)
- `POST /extension/render` (RenderExtension)
- `POST /extension/report` (ReportExtensionFallback)
- `POST /extension/select` (SelectExtension)
- `GET /extension/stream` (SubscribeExtensionStream)

### skill-evolve (14)

- `GET /skill-evolve/history` (GetSkillEvolveHistory)
- `POST /skill-evolve/lifecycle/:action` (MutateSkillEvolveLifecycle)
- `POST /skill-evolve/proposal` (ReportSkillEvolveProposal)
- `GET /skill-evolve/proposal/:proposal_id` (GetSkillEvolveProposal)
- `POST /skill-evolve/proposal/cancel` (CancelSkillEvolveProposal)
- `POST /skill-evolve/proposal/mark-acted` (MarkSkillEvolveProposalActed)
- `GET /skill-evolve/proposals` (ListSkillEvolveProposals)
- `POST /skill-evolve/revert` (RevertSkillEvolve)
- `POST /skill-evolve/scan-request` (RequestSkillEvolveScan)
- `POST /skill-evolve/signal` (ReportSkillEvolveSignal)
- `POST /skill-evolve/signal/cancel` (CancelSkillEvolveSignal)
- `GET /skill-evolve/signals` (ListSkillEvolveSignals)
- `POST /skill-evolve/trigger` (TriggerSkillEvolve)
- `GET /skill-evolve/usage` (GetSkillEvolveUsage)

### drive (13)

- `GET /drive/file/:node_id/traffic` (GetWebsiteTrafficStats)
- `GET /drive/file/:node_id/website-project-source/download-url` (GetWebsiteProjectSourceDownloadURL)
- `DELETE /drive/file/:node_id/website-settings` (CancelWebsiteDeployment)
- `GET /drive/file/:node_id/website-settings` (GetWebsiteState)
- `DELETE /drive/file/:node_id/website-settings/alias` (RemoveWebsiteAlias)
- `PUT /drive/file/:node_id/website-settings/alias` (SetWebsiteAlias)
- `POST /drive/file/:node_id/website-settings/alias/check` (CheckWebsiteAliasAvailability)
- `POST /drive/file/:node_id/website-settings/alias/unbind` (UnbindWebsiteAlias)
- `PUT /drive/file/:node_id/website-settings/name` (UpdateWebsiteDisplayName)
- `POST /drive/file/:node_id/website-settings/republish` (RepublishWebsiteDeployment)
- `POST /drive/file/:node_id/website-settings/unpublish` (UnpublishWebsiteDeployment)
- `PUT /drive/file/:node_id/website-settings/watermark` (UpdateWebsiteWatermark)
- `GET /drive/websites` (ListDeployedWebsites)

### plugins (12)

- `POST /plugins/:plugin_name/disable` (DisablePlugin)
- `POST /plugins/:plugin_name/enable` (EnablePlugin)
- `POST /plugins/:plugin_name/install` (InstallPlugin)
- `GET /plugins/:plugin_name/miniapp-appearance` (GetMiniAppAppearance)
- `POST /plugins/:plugin_name/miniapp-appearance` (UpdateMiniAppAppearance)
- `POST /plugins/:plugin_name/uninstall` (UninstallPlugin)
- `POST /plugins/:plugin_name/update` (UpdatePlugin)
- `GET /plugins/enabled` (ListEnabledPlugins)
- `POST /plugins/github/import` (ImportGithubPlugin)
- `POST /plugins/github/preview` (PreviewGithubPlugin)
- `GET /plugins/installed` (ListInstalledPlugins)
- `POST /plugins/refresh` (RefreshPlugins)

### preferences (12)

- `GET /preferences/composer-enter-behavior` (GetComposerEnterBehavior)
- `PUT /preferences/composer-enter-behavior` (PutComposerEnterBehavior)
- `GET /preferences/composer-send-behavior` (GetComposerSendBehavior)
- `PUT /preferences/composer-send-behavior` (PutComposerSendBehavior)
- `GET /preferences/computer-use-default` (GetComputerUseDefaultPreference)
- `PUT /preferences/computer-use-default` (PutComputerUseDefaultPreference)
- `GET /preferences/global-instructions` (GetGlobalInstructions)
- `PUT /preferences/global-instructions` (PutGlobalInstructions)
- `GET /preferences/pinned-items-order` (GetPinnedItemsOrder)
- `PUT /preferences/pinned-items-order` (PutPinnedItemsOrder)
- `GET /preferences/workspace-indexing-enabled` (GetWorkspaceIndexingPreference)
- `PUT /preferences/workspace-indexing-enabled` (PutWorkspaceIndexingPreference)

### miniapps (11)

- `POST /miniapps/launchpad/creations/get` (GetMiniAppCreation)
- `POST /miniapps/launchpad/creations/maintenance` (MaintainMiniAppCreation)
- `POST /miniapps/launchpad/creations/remove` (RemoveMiniAppCreation)
- `POST /miniapps/launchpad/creations/start` (StartMiniAppCreation)
- `POST /miniapps/launchpad/creations/stop` (StopMiniAppCreation)
- `POST /miniapps/launchpad/host-session` (EnsureMiniAppHostSession)
- `POST /miniapps/launchpad/ideas` (SuggestMiniAppCreationIdeas)
- `POST /miniapps/launchpad/state` (ListMiniAppLaunchpad)
- `POST /miniapps/launchpad/suggestions/cancel` (CancelMiniAppSuggestion)
- `POST /miniapps/launchpad/suggestions/dismiss` (DismissMiniAppSuggestion)
- `POST /miniapps/launchpad/suggestions/review` (ReviewMiniAppSuggestion)

### skill (8)

- `POST /skill` (CreateSkill)
- `DELETE /skill/:skill_name` (DeleteSkill)
- `GET /skill/:skill_name` (GetSkill)
- `PATCH /skill/:skill_name/enabled` (SetSkillEnabled)
- `GET /skill/:skill_name/file` (GetSkillFile)
- `GET /skill/:skill_name/files` (ListSkillFiles)
- `POST /skill/install` (InstallSkill)
- `POST /skill/preview` (PreviewSkill)

### artifact-spaces (7)

- `GET /artifact-spaces` (ListArtifactSpaces)
- `POST /artifact-spaces` (SaveArtifactSpace)
- `DELETE /artifact-spaces/:id` (DeleteArtifactSpace)
- `GET /artifact-spaces/:id` (GetArtifactSpace)
- `GET /artifact-spaces/:id/context` (GetArtifactSpaceContext)
- `PUT /artifact-spaces/:id/context` (WriteArtifactSpaceContext)
- `POST /artifact-spaces/:id/sessions` (LinkArtifactSpaceSession)

### debug (7)

- `GET /debug/llm-context/capture` (GetLlmContextCapture)
- `PUT /debug/llm-context/capture` (PutLlmContextCapture)
- `GET /debug/llm-context/sessions` (GetLlmContextSessions)
- `DELETE /debug/system-prompt-override` (DeleteSystemPromptOverride)
- `GET /debug/system-prompt-override` (GetSystemPromptOverride)
- `PUT /debug/system-prompt-override` (PutSystemPromptOverride)
- `POST /debug/system-prompt-override/preview` (PreviewSystemPrompt)

### assignment-executor (6)

- `POST /assignment-executor/close` (CloseAssignment)
- `POST /assignment-executor/continue` (ContinueAssignment)
- `POST /assignment-executor/events/ack` (AckAssignmentEvents)
- `POST /assignment-executor/events/pull` (PullAssignmentEvents)
- `POST /assignment-executor/execute` (ExecuteAssignment)
- `POST /assignment-executor/execution` (GetAssignmentExecution)

### share (6)

- `POST /share/install/commit` (CommitSharedInstall)
- `POST /share/install/discard` (DiscardSharedInstall)
- `POST /share/install/prepare` (PrepareSharedInstall)
- `GET /share/installations` (ListShareInstallations)
- `POST /share/pack` (PackShareWork)
- `POST /share/publish` (PublishShareWork)

### canvas (5)

- `POST /canvas/apply` (ApplyCanvasOperation)
- `POST /canvas/files/prepare` (PrepareCanvasFiles)
- `POST /canvas/image/enhance` (EnhanceCanvasImage)
- `POST /canvas/image/remove-background` (RemoveCanvasImageBackground)
- `POST /canvas/read` (ReadCanvas)

### cron (5)

- `GET /cron` (ListCrons)
- `DELETE /cron/:cron_id` (DeleteCron)
- `PATCH /cron/:cron_id` (UpdateCron)
- `GET /cron/:cron_id/session` (ListCronSessions)
- `POST /cron/:cron_id/trigger` (TriggerCron)

### hooks (5)

- `GET /hooks` (ListLocalHooks)
- `POST /hooks` (CreateLocalHook)
- `DELETE /hooks/:hook_id` (DeleteLocalHook)
- `PUT /hooks/:hook_id` (UpdateLocalHook)
- `PATCH /hooks/:hook_id/enabled` (SetLocalHookEnabled)

### permission (5)

- `POST /permission/batch-reply` (BatchReplyPermissions)
- `GET /permission/mode` (GetPermissionMode)
- `PUT /permission/mode` (SetPermissionMode)
- `GET /permission/requests` (ListPendingPermissions)
- `DELETE /permission/requests/:request_id` (DismissPermission)

### plugin-marketplaces (5)

- `GET /plugin-marketplaces` (ListPluginMarketplaces)
- `POST /plugin-marketplaces` (AddPluginMarketplace)
- `POST /plugin-marketplaces/:marketplace_name/auto-update` (SetPluginMarketplaceAutoUpdate)
- `POST /plugin-marketplaces/:marketplace_name/remove` (RemovePluginMarketplace)
- `POST /plugin-marketplaces/refresh` (RefreshPluginMarketplaces)

### model-provider-candidates (4)

- `POST /model-provider-candidates/user/api-keys/test` (TestUserModelApiKey)
- `POST /model-provider-candidates/user/models/discover` (DiscoverUserModelsCandidate)
- `POST /model-provider-candidates/user/save` (SaveUserModelProviderCandidate)
- `POST /model-provider-candidates/user/test` (TestUserModelCandidate)

### agent-import (3)

- `POST /agent-import/claude-code/read` (ReadClaudeCodeAgentImport)
- `POST /agent-import/codex/read` (ReadCodexAgentImport)
- `POST /agent-import/create` (CreateImportedAgent)

### lark (3)

- `POST /lark/onboard/cancel` (CancelLarkOnboard)
- `POST /lark/onboard/start` (StartLarkOnboard)
- `GET /lark/onboard/status` (GetLarkOnboardStatus)

### models (3)

- `POST /models/advisor/select` (SelectAdvisorModel)
- `GET /models/list` (ListModels)
- `POST /models/select` (SelectModel)

### sandbox (3)

- `PUT /sandbox/config` (PutSandboxConfig)
- `GET /sandbox/status` (GetSandboxStatus)
- `GET /sandbox/violations` (GetSandboxViolations)

### session-file-syncs (3)

- `POST /session-file-syncs/sources/bind-owner` (BindSessionFileSyncOwner)
- `POST /session-file-syncs/sources/invalidate` (InvalidateSessionFileSyncSources)
- `POST /session-file-syncs/sources/query` (QuerySessionFileSyncSources)

### agent-shell (2)

- `PUT /agent-shell/preference` (PutAgentShellPreference)
- `GET /agent-shell/status` (GetAgentShellStatus)

### artifacts (2)

- `GET /artifacts` (ListArtifacts)
- `POST /artifacts/import` (ImportArtifact)

### fs (2)

- `GET /fs/dirs` (ListFsDirs)
- `GET /fs/git-info` (GetFsGitInfo)

### marketplace (2)

- `GET /marketplace/plugins` (ListMarketplacePlugins)
- `GET /marketplace/plugins/:plugin_name` (GetMarketplacePlugin)

### pin (2)

- `POST /pin/agent` (PinAgent)
- `POST /pin/session` (PinSession)

### questionnaire (2)

- `POST /questionnaire/begin` (BeginQuestionnaire)
- `GET /questionnaire/pending` (ListPendingQuestionnaires)

### review (2)

- `GET /review/preferences` (GetReviewPreferences)
- `PUT /review/preferences` (UpdateReviewPreferences)

### workspace (2)

- `POST /workspace/file/search/stop` (StopWorkspaceFileSearch)
- `POST /workspace/file/search/stream` (StreamWorkspaceFileSearch)

### echo (1)

- `GET /echo` (GetEcho)

### events (1)

- `GET /events` (SubscribeGlobalEvents)

### field_echo (1)

- `POST /field_echo` (SubmitFieldEcho)

### header_echo (1)

- `GET /header_echo` (GetHeaderEcho)

### hook-scopes (1)

- `PATCH /hook-scopes/enabled` (SetLocalHookScopeEnabled)

### nested_field_echo (1)

- `POST /nested_field_echo` (SubmitNestedFieldEcho)

### nested_query_binding_echo (1)

- `GET /nested_query_binding_echo` (GetNestedQueryBindingEcho)

### path_echo (1)

- `GET /path_echo/:resource_id` (GetPathEcho)

### ping (1)

- `POST /ping` (Ping)

### query_binding_echo (1)

- `GET /query_binding_echo` (GetQueryBindingEcho)

### runtime (1)

- `GET /runtime/skills` (ListRuntimeSkills)

### session-handoff (1)

- `GET /session-handoff/:dispatch_id` (GetSessionHandoffSummary)

### sidebar (1)

- `GET /sidebar/session/tree` (GetLocalSidebarSessionTree)

### skill-hub (1)

- `GET /skill-hub` (ListSkillHub)

### skills (1)

- `GET /skills` (ListSkills)

### stream_echo (1)

- `POST /stream_echo` (StreamEcho)

### workspace-indexing (1)

- `POST /workspace-indexing/prewarm` (PrewarmWorkspaceIndexing)

