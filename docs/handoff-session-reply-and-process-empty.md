# Handoff：会话页「最终回复消失 / 过程展开空白」排查

> 日期：2027-01-02
> 会话：`ses_d2f1ca667ffeDAqfPDTt1U00sw`（OpenCode v2 本地服务 `127.0.0.1:4096`，经 API-Monitor Agent 投影）
> 仓库：`/opt/code/OCC`，分支 `main`，基线 HEAD `0b8cc6c9`（v2.4.43）
> 状态：**根因已定位，修复代码尚未编写**；本轮只提交了排查结论与 Mica 样式改动，留待另一台主机继续。

## 0. 用户诉求

1. 修复会话 `ses_d2f1ca667ffeDAqfPDTt1U00sw` 里「有时候最终回复没有了，有时候过程处理展开也没有任何内容」。
2. 之前提过「有时候发送新消息，但上一条 Agent 回复的最终回复好像消失了」；v2.4.42（`c5b0089a`）已修过「缺 finish 的末条回答被折叠」这一子情形，但本会话仍复现。
3. 每个完整任务轮次结束后需更新前端 `https://occ.dmuk.org/`（`npm run deploy:local`）。
4. 本轮用户要求先写 handoff、提交推送，后续全部换到另一台主机做。

## 1. 现场与数据

- 会话原始 v2 消息共 28 轮（`/tmp/opencode/session-all.json`，676 条，按 `time.created` 升序；抓取脚本 `/tmp/opencode/fetch-session.mjs`）。
- 本地服务认证：用户名 `opencode`，密码在 `/proc/<pid>/environ` 的 `OPENCODE_SERVER_PASSWORD`（排查时进程 pid 1511385；换主机/重启后重新取）。
- 本地 Agent 监听 `61208`（排查时 pid 1511310），骨架/过程投影源码在 `/opt/code/API-Monitor/agent-rust/src/aiagent_projection.rs`、`aiagent.rs`。
  - ⚠️ API-Monitor 仓库当前有大量既有未提交修改（含 `aiagent_projection.rs` 的 `tail_has_idle` 改动），不要覆盖或回滚。
- 投影复现：用 `/tmp/opencode/proj` 临时 crate 引用 `aiagent_projection.rs` 生成 `/tmp/opencode/session-skeleton-projected.json`；前端时间线复现输出在 `/tmp/opencode/timeline-repro.txt`（临时文件，未入库，换主机需重跑）。
- 把真实骨架数据跑通 `adaptTurnSkeleton → adaptMessagePage → toUIMessage → buildVisibleMessageEntries → buildProcessTimeline` 后，28 轮结果：
  - 所有正常轮次的最终回复都在壳外（`finals=msg_xxx:长度`），原始 `finish=stop` 正文与骨架 `replies` 数量、长度 **0 处不一致** → 骨架投影本身没有吞回复。
  - 5 个轮次（轮 0、18、21、23、24、26 中的中断轮，实际为 0/18/21/23/24/26）显示为 `SHELL children= finals= interrupted=true hasFinal=false` 且 `needsHydrate=false hasLocal=false`，正是用户截图里的两个问题轮（23「桌面端浅色模式下…」、24「这个改完以后…」）。

## 2. 根因 A：过程展开没有任何内容（骨架中断占位被过滤）

链路：

1. 中断且无最终回复的轮次，主机骨架返回 `reply: null`、`stats.stepCount > 0`，后跟 `idle.outcome='interrupted'`。
2. `src/api/turnSkeleton.ts` 的 `adaptTurnSkeleton` 为它合成占位助手消息：
   `id: ${userId}-reply`、`content: []`、`finish: 'error'`、`error: {type:'aborted', message:'Step interrupted'}`，并挂 `lightweight` 统计（`toUIMessage` 据此设置 `isCompressed=true`、`skeletonSnapshot=true`、`compressedStats`）。
3. `src/features/chat/chatPageModel.ts`（约 1059 行）在非活跃轮次分支里：
   ```ts
   if (isAbortedMessage(m.info) && m.content.length === 0) continue
   ```
   把这条唯一助手消息从 `children` 中过滤掉；它又没有正文所以不在 `finalMessages`。于是 `ProcessShellItem` 得到 `children: []`、`finalMessage: undefined`、`interrupted: true`。
4. `src/features/chat/conversationNodes/ProcessShellNode.tsx`：
   - `needsHydrate` 只看 `item.children` / `item.finalMessage` / `item.finalMessages` 的 `isCompressed`，全为空 → `false`；
   - `hasLocalContent` 为 `false`，children 传 `null`；
   - header 的 `processStepCount(item.children)` 也因 children 为空显示 0（骨架里的 9 步/23 步统计丢失）。
5. `ProcessCollapseBlock` 因为 `needsHydrate=false` 永远不会调用 `onExpand`（`hydrateTurn`），展开后 `isEmpty && expanded && !isActive` 显示 `process.emptyAfterExpand`（「这一轮没有可展开的过程内容」）。中断提示虽在壳下方，但过程内容永远拉不回来。

修复建议（最小改动，待另一主机实现并验证）：

- `chatPageModel.ts`：空 aborted 占位消息仅在**非骨架快照**时跳过，例如：
  ```ts
  if (isAbortedMessage(m.info) && m.content.length === 0 && !m.skeletonSnapshot) continue
  ```
  让带 `skeletonSnapshot`/`compressedStats` 的占位消息进入 `children`（`processContentScope: 'inline'` 或 `'process'`），这样 `needsHydrate=true`、header 步数正确，展开时触发 `hydrateTurn` → `getSessionTurnMessages` → `replaceTurnMessages` 整段替换为真实过程消息，随后壳内渲染真实工具/思考，壳下保留「本轮已被中断」提示。
- `ProcessShellNode.tsx`：`hasLocalContent` 需排除 `skeletonSnapshot && content.length === 0` 的占位消息（目前 `Boolean(error)` 会把它算成有本地内容），否则展开首帧可能先渲染一条错误而不是加载占位。可改为：
  ```ts
  const hasLocalContent = item.children.some(
    child =>
      child.message.content.length > 0 ||
      (Boolean((child.message.info as { error?: unknown }).error) && !child.message.skeletonSnapshot),
  )
  ```
- 可选更显式方案：在 `process-shell` timeline item 上加 `needsHydrate` 字段（由 `assistants.some(m => m.isCompressed)` 计算），`ProcessShellNode` 直接消费；同步更新 `processTimelineItemEqual` 比较。
- 回归测试：
  - `src/features/chat/chatPageModel.*.test.ts`：构造「user + 空 content aborted 且带 skeletonSnapshot/compressedStats」的骨架轮，断言 `process-shell.children` 保留占位、`interrupted=true`、`processStepCount` 非 0。
  - `src/features/chat/conversationNodes/ProcessShellNode.test.tsx`：断言此类 item 的 `needsHydrate=true`，且不会因为 error 把占位当成本地内容。
  - 可参考 `src/api/turnSkeleton.interrupt.test.ts`、`src/features/chat/chatPageModel.snapshotDedup.test.ts`、`src/features/chat/chatPageModel.interruptView.test.ts`。

## 3. 根因 B：发送新消息导致上一条最终回复消失（默认中断语义）

- 本会话所有 `error=aborted` / `idle=interrupted` 的轮次，其后紧跟着下一条用户消息，间隔 0.36s ~ 1.73s：
  - 轮 18 idle 03:10:20.700 → 下条 user 03:10:22.433（+1733ms）
  - 轮 21 idle 03:28:39.758 → 下条 user 03:28:40.740（+982ms）
  - 轮 23 idle 05:18:07.029 → 下条 user 05:18:07.853（+824ms）
  - 轮 24 idle 05:30:18.516 → 下条 user 05:30:19.034（+518ms）
  - 轮 25 idle 05:31:37.682 → 下条 user 05:31:38.046（+364ms）
  - 轮 26 idle 05:33:02.422 → 下条 user 05:33:03.559（+1137ms）
- 服务端原始消息证实这些轮次最后一条是空 `finish=error / error.type=aborted`，没有任何 `stop` 正文：模型尚未产出最终回复就被 abort，不是前端把已有回复藏起来。
- 触发代码：
  - `src/store/layoutStore.ts`：`queueFollowupMessages` 默认 `false`（约 505 行），持久化键 `opencode-queue-followup`（约 238 行）；设置说明「关闭则中断当前轮次立即发送」。
  - `src/hooks/useChatSession.ts`：`handleSend` 在 `isBusy` 时按偏好决定 `shouldQueue` / `shouldInterrupt`；默认立即发送走 `sendMessageNow({ interruptCurrentTurn: true, delivery: 'steer' })`，先 `backgroundSessionTools` 再 `abortSession`，随后才 prompt。
- 用户感知：「发新消息 → 上一条最终回复没了」。从设计上要保住上一条最终回复，必须在忙碌时**不中断当前轮次**，把新消息排队到本轮结束后发送（即服务端 `delivery: 'queue'`；OCC 已有 `QueuedInboxBar`、`handlePromoteQueued`、Alt+Enter 反向切换）。
- 修复建议（需产品确认，默认方案推荐把默认改为排队）：
  1. 将 `layoutStore.ts` 默认 `queueFollowupMessages` 改为 `true`，同步更新 `src/store/layoutStore.test.ts`（当前断言 defaults to false）和设置文案。
  2. 考虑旧浏览器 localStorage 里可能已有 `opencode-queue-followup='false'`：若希望所有用户默认获得新行为，需要迁移策略（例如新增键版本/一次性迁移，或在未显式改过设置时不写入旧值）；不要无提示覆盖用户主动关闭过的设置。
  3. 备选：保留立即中断模式，但在发送前若当前轮次已有/正在生成最终回复则提示或转为排队；复杂度更高且仍可能丢正在生成的回复，不如默认排队直接。
- 注意：`c5b0089a` 已补「前一步 `finish=tool-calls`，末条回答缺 finish 时仍露正文」的兜底（`chatPageModel.ts` 约 825 行），本会话数据不命中该情形；不要把它当作本次根因。

## 4. 其他待办

- 用户此前问的「模型访问与运行时能力」面板状态已查明并实测（尚未回复用户，可稍后补一句）：
  - `/model-access/list` → 501 `MODEL_ACCESS_UNSUPPORTED_ON_LEGACY_HOST`
  - `/channel` → 404 `Local runtime route not found: /channel-bridge/status`
  - `/drive/websites` → 502 `Matrix tools require a managed-login access token.`
  - `/bunny/state` → 200 `{"enabled":false}`
  - 前端把 404/501 显示为「当前运行时未实现」，401/403 显示为「需要托管登录鉴权」，其余为「探测失败」。
- 工作区已提交内容：
  - `src/index.css` 的 Mica 浅色主机资源卡片样式改动（改用 `--surface-card` 语义卡片面，当前主机按钮恢复白色抬起面），此前已用 Playwright 截图验证并 `npm run deploy:local` 更新线上；本轮随 handoff 一起提交。
  - `docs/handoff-conversation-page.md` 为上一轮（首屏滚动加载 / goal 多轮次）handoff，一并提交留存。
- 验证与发布流程（另一台主机继续时）：
  1. 写回归测试，运行 `npx vitest run <相关测试>`。
  2. `npm run validate`（typecheck → lint → test:run → build）。
  3. 按发布规则提交、版本提交、打 tag 推送，`npm run deploy:local` 更新 `https://occ.dmuk.org/`，确认公网 200 且入口版本号。
  4. 若改了 bridge/agent 投影，注意部署链路：运行中的 bridge/agent 由 API-Monitor 面板管理，重启前先确认不会覆盖未提交修改。

## 5. 临时产物（均在 `/tmp/opencode`，不入库）

- `session-all.json`（当前会话 676 条原始 v2 消息）、`session-raw.json`
- `session-skeleton-projected.json`（投影结果）、`timeline-repro.txt`（前端时间线复现输出）
- `fetch-session.mjs`（分页拉取原始消息脚本）
- `proj/`（引用 `aiagent_projection.rs` 的临时 Rust crate）
- `shot-host-card.mjs`（Mica 主机卡片 Playwright 复现脚本）
