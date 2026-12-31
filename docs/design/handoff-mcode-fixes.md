# Handoff：OCC × mcode 适配修复

## 目标与状态

- 目标：让 OCC 完整适配 mcode app-server：使用 harness 抽象，支持流式回复、用户消息不重复，且不误报后台任务。
- 分支：`feat/mcode-app-server`，基线提交 `3246a486`。
- 所有改动都尚未提交；仓库原有的未提交 WIP 仍需保留，备份在 `/tmp/opencode/occ-wip-before-mcode.patch`。
- 部署目标：https://occ.dmuk.org/（`occ-preview.service`，当前版本 2.4.28）。

## 本轮定位的三个根因与修复

1. **mcode 流式回复不显示**
   - 根因：`/session/:id/message` 的 SSE 外层字段是 snake_case 的 `data_json`，而 `parseMcodeSessionStreamChunk` 直接返回原始对象，内部却按 `dataJson` 读取，导致所有流式帧被静默丢弃，只有最终整段回复能显示。
   - 修复：`src/api/harness/mcode/events.ts` 增加 `normalizeMcodeStreamFrame`，统一输出 `dataJson`、`eventJson`、`cursor`、`messageActionDeltas`，同时兼容 `data_json` 入参。
   - 流式事件顺序：首帧发出 `message.updated` 创建助手骨架，以及 `message.part.updated` 创建空的 reasoning 或 text part，之后才发 `message.part.delta`；收到终态或 idle 时清理流状态缓存。

2. **用户发送的消息重复**
   - 根因：mcode 服务端不接受客户端乐观消息 ID，会生成自己的 `msg_id`；前端乐观占位与历史消息或流式回显使用不同 ID，于是同一条消息出现两行。
   - 修复：
     - `events.ts` 收到 type 2 的 user 消息时，发出带 `parts` 文本的 `message.updated`，并补发 `message.part.updated`。
     - `messageStore.handleMessageUpdated` 增加按 `parts` 或纯文本匹配并移除乐观占位的逻辑，再写入服务端的 canonical 消息。
   - 测试：`src/api/harness/mcode/reconcile.test.ts`。

3. **总是出现一个 running 状态的 BG 后台任务**
   - 根因：mcode 的 `background_task.updated` 全局事件载荷只有 `{ sessionId, taskId }`，没有状态和标题；旧映射把它直接当成完整任务，状态默认 `running`、标题回退为 `taskId`，所以每次事件都会生成一个永久的“运行中”任务。
   - 另外，mcode 的真实状态是 `queued / running / stopping / succeeded / failed / canceled / lost`，旧代码只识别 `done` / `complete` / `end` / `cancel` / `stop`，`succeeded` 会被判成 `running`。
   - 修复：
     - 新增 `src/api/harness/mcode/backgroundTasks.ts`：统一状态映射、跳过 `is_deleted`、标题优先使用 `display_name`，其次 `command`，最后 `task_id`。
     - `src/api/events.ts` 收到 `background_task.updated` 时，按 `taskId` 调 `GET /session/:sid/background-tasks/:taskId` 回查详情，再广播 `experimental.job.updated`。
     - `src/api/harness/mcode/events.ts` 对只有 `sessionId/taskId` 的更新事件返回 `null`，不再伪造任务。
     - `src/api/harness/mcode/index.ts` 的 `jobs.list` 改用新的 `nativeListMcodeBackgroundTasks`。
   - 测试：`src/api/harness/mcode/backgroundTasks.test.ts`。

## 当前验证状态

- 之前（修复流式与重复前）：`npm run validate` 通过，427 个测试文件、3609 个测试通过，构建成功。
- 修复流式、重复和后台映射后：`npx vitest run src/api/harness/mcode` 通过，5 个文件、37 个测试通过。
- **全量 `npm run validate` 尚未完成**：上次运行时发现两个 TypeScript 错误（`backgroundTasks.test.ts` 未使用的 `beforeEach`、`index.ts` 返回类型不匹配），现已修复，但随后命令被用户中断。下一步需要重新执行 `npm run validate`。
- **最新代码尚未部署**：`npm run deploy:local` 需在 validate 通过后执行。
- 部署后需要用 Playwright 复验：
  - 用户发新消息只出现 1 行。
  - 助手回复过程中文本长度连续增长，不是一次性出现。
  - 会话不再出现无标题、命令为 `bg_xxx` 的 running 后台任务。

## 相关文件

- `src/api/harness/mcode/events.ts`：mcode SSE 帧与全局事件映射
- `src/api/harness/mcode/backgroundTasks.ts`：后台任务状态映射与详情拉取
- `src/api/harness/mcode/index.ts`：harness 注册、jobs.list、cancel
- `src/api/harness/mcode/native.ts`：POST 消息流读取、Prompt 调用
- `src/api/harness/mcode/streamBus.ts`：流式帧总线
- `src/api/events.ts`：mcode 全局 SSE 连接、stream 订阅、后台任务详情回查
- `src/store/messageStore.ts`：乐观用户消息认领、part delta 应用
- `src/api/harness/mcode/reconcile.test.ts`
- `src/api/harness/mcode/backgroundTasks.test.ts`

## 运行环境

- 本地 mcode bridge：`mcode-bridge.service`，监听 `127.0.0.1:4097`，数据目录 `/var/lib/mcode`，工作区 `/opt/code/OCC`。
- mcode 配置：`/var/lib/mcode/config.yaml`（含 API Key，权限 600）。
- 桥令牌：`/etc/mcode-bridge-token`。
- 公网代理：`https://occ.dmuk.org/mcode/` 转发到 `127.0.0.1:4097/`，配置在 `/opt/1panel/www/sites/occ.dmuk.org/proxy/mcode.conf`。
- OCC 预览服务：`occ-preview.service`，监听 `127.0.0.1:4188`。
- Playwright Chromium 可执行文件：`/root/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux-arm64/chrome-headless-shell`。

## 下一步

1. 执行 `cd /opt/code/OCC && npm run validate`，确认类型检查、lint、单测和构建全部通过。
2. 执行 `npm run deploy:local` 部署到 `occ-preview.service`。
3. 用 Playwright 访问 `https://occ.dmuk.org/`（`backend: "mcode"`，URL `https://occ.dmuk.org/mcode`，Basic 用户名 `mcode`，密码取 `/etc/mcode-bridge-token`）复验流式、去重、后台任务状态。
4. 清理临时脚本 `/tmp/opencode/*.mjs` 和 `/tmp/opencode/*.sse` 可按需进行；保持 `mcode-bridge.service` 与 `occ-preview.service` 运行。
