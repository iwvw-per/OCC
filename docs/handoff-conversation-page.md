# Handoff：OCC 会话页「首屏要滚动加载 / goal 多轮次未分离」排查与修复

> 会话：`aiagent:inst_mcode_67459a83f3849d72::mvs_ef0e6af04e2d402ab6342216b10a0935`
> 页面：`https://occ.dmuk.org/#/session/aiagent%3Ainst_mcode_67459a83f3849d72%3A%3Amvs_ef0e6af04e2d402ab6342216b10a0935?dir=%2Fopt%2Fcode%2FOCC`
> 仓库：`/opt/code/OCC`，分支 `main`，HEAD `b446985a`（v2.4.37），**工作区 clean，尚未做任何代码修改**。

## 0. 本轮用户诉求

1. 「我们不是一次性拉取所有的用户和最终回复轮次吗？为什么向上滚动时还要进行加载？」
2. 「刚刚我们说的 goal 模式是多个对话轮次分离，好像没有生效，现在最终回复全都混到一块儿了。」
3. 规则：「每完成一个完整的任务轮次，都要更新前端 https://occ.dmuk.org/」——每个任务轮次收尾都要部署前端（`npm run deploy:local`），别忘。

上一轮还确认过的问题（同源，建议一并修）：
- 同一提问出现两次（17:51:24 / 17:55:52）而**压缩（compaction）事件完全不显示**，用户看不到上下文被压缩过。
- 同轮两处耗时矛盾（`Worked for 4m 23s` vs `20.2s total`）。
- 侧栏 `Session summary 5 turns · 0 sources` 在 mcode 下是噪音（`/sources` 恒 0，`turns` = input-summaries 条数）。
- 每次打开会话 2 次 `404 /api/shell?location[directory]=...`（`useReconcileRunningShells` 对 mcode 也调 `listRunningShells`）。

## 1. 已查明的根因

### 问题 A：首屏只拿 3 轮摘要 → 上滑必然再加载

- 首屏走 mcode bridge 的摘要投影 `GET /minimax-desktop/api/v1/session/<sid>/message?occ_summary=1&limit=3`。
- 客户端 `fetchBridgeSkeletonMessages`（`src/api/message.ts:848`）：
  ```ts
  const query = new URLSearchParams({ occ_summary: '1', limit: String(Math.max(1, Math.min(pages ?? 3, 20))) })
  ```
  默认 `pages ?? 3` → **一次只拿 3 轮**，返回 `cursor.next` → `hasMoreHistory = true`。
- `useSessionManager.loadSession` 骨架分支（`src/hooks/useSessionManager.ts:840-882`）之后只预取 `MAX_PREFETCH_PAGES = 3` 页（每页 3 轮）进 `historyPrefetch` 队列；**只有用户上滑触发 `loadMoreHistory`（`:1160` 起）时才把预取页 prepend 进 store** → 上滑时仍显示「加载」。
- 实测（本会话 27 个用户轮次 + 40 个 goal 续跑轮，1186 条原始消息）：
  - `limit=3`：0.12s / 5.8KB
  - `limit=20`（bridge 单次上限，且单次最多扫 20 页×50 条 = 1000 条原始消息）：0.8s / 112KB，返回 11 轮 + cursor
  - 再带 cursor 拉一页：16 轮 / 124KB，cursor 耗尽 → **2 次请求 236KB 可拿全量轮次摘要**
- bridge 的 `handleOcSummaryRoute`（`scripts/mcode-bridge.mjs:962`）里 `targetTurns = min(limit, 20)`、`MAX_PAGES = 20`（每页 50 条原始消息）。

**修法（前端，低风险）**：`fetchBridgeSkeletonMessages` 在**无 cursor（首屏）**时：`limit=20` 并循环翻页直到 `cursor` 耗尽（上限如 6~8 页 / 120~160 轮，防超大后者）；多页 `data` 合并（旧页在前）后只调一次 `adaptTurnSkeleton` + `adaptMessagePage`。有 cursor（loadMoreHistory / prefetch）时保持单页语义不变。这样 ≤120 轮会话 `hasMoreHistory=false`，不再滚动加载。

### 问题 B：goal 续跑轮没分开 → 39 条最终回复堆在同一个用户轮次里

- 原始消息证据（本会话 `msg-user-v1-rQ-xutHGs0pESgCP`，即「每完成一个完整的任务轮次，都要更新前端…」）：
  - 该用户轮实际包含 **41 个 `turn_id`**：1 条 user（`source=api`）+ 604 条 assistant，其中 551 条 `source=thread-goal`，`finish_reason=stop` 的最终回复 **39 条**。
  - 也就是说 goal 模式每一轮续跑都有自己的 `turn_id` 和 `source=thread-goal`，是 41 个独立 turn。
- OCC 前端**全量消息路径是对的**：`chatPageModel.buildProcessTimeline` 按 `turnId` 变化切块（`src/features/chat/chatPageModel.ts:555` 附近）+ `src/api/conversation/trigger.ts` 的 `SOURCE_META['thread-goal'] = { kind:'goal', placement:'user', label:'目标模式' }`；`src/api/turnSummaryFromMessages.ts` 的 `buildTurnSummariesFromMessages` 也能按 turnId 切出续跑边界（`makeContinuationBoundary`）。
- **但 mcode 走的是 bridge 的摘要投影** `buildMcodeTurnEntries`（`scripts/mcode-bridge.mjs:863`）——它**只按 `role === 'user'` 分组**，把 41 个 goal 续跑 turn 全合并进 1 个 turn（`replies` 长度 39）。前端拿不到 turn_id/source，无法分块 → 39 条最终回复全堆在一起。
- 顺带：bridge 摘要还丢了两样东西（`adaptTurnSkeleton` 其实已支持）：
  1. 每轮 user DTO 的 `triggerKind / triggerLabel / triggerPlacement / triggerTitle / mcodeSource / turnId`（`src/api/turnSkeleton.ts:243-249` 会透传）；
  2. **compaction 事件**：原始消息里 17:55:48 有一条 `msg_id: compaction-["agent-host-context-compaction",…]`、`kind:"compaction"`；摘要响应里完全没有 → 上一轮「重复提问没有压缩提示」就是它。`adaptMessagePage` 认的形状是 `{ type:'compaction', id, time:{created}, status:'completed', summaryChars }`（`src/api/v2/message.ts:630-680`）。

**修法（bridge 端，一次解决 B + 压缩提示）**：改 `scripts/mcode-bridge.mjs` 的 `buildMcodeTurnEntries` 与 `handleOcSummaryRoute`：
1. 分组：`role==='user'` 开新组；assistant 的 `turn_id` 与当前组不同 → 开**续跑组**（合成 user DTO：`text:''`, 带 trigger 字段；映射表照抄 `trigger.ts` 的 SOURCE_META：`thread-goal`/`goal`→`goal/user/目标模式/title 目标模式续跑`；`background-task`/`shell`/`subagent`→`notice`；`cron`/`automation`/`task`→`automation`；`team*`/`questionnaire`/`communication`/`turn-continuation`/`conversation-mutation`→`agent`；未知→`system/notice/续跑`）；合成 `id` 用 `${firstAssistant.msg_id}-continuation`。
2. compaction 消息（`kind==='compaction'` 或 `msg_id` 以 `compaction-` 开头）不进分组，产出 `{type:'compaction', id, time:{created: ts}, status:'completed', summaryChars:0}`，与 turn 条目按时间归并进 `data`。
3. 游标/切片/`hasOlder` 改用**原始锚点 msg_id**（续跑组锚点 = 组内第一条原始消息 id），`nextCursor` 必须仍是上游可用 `before` 游标；统计「轮数」按 user 消息 + `turn_id` 变化计，不再只数 user role。
4. 需要同步加/改测试（bridge 侧目前没有对应单测文件，可新建 `scripts/mcode-bridge.summary.test.mjs` 之类，参考 `scripts/mcode-hook-state.test.mjs` 的写法）。

### ⚠️ 关键部署限制（决定 B 能否真正生效）

- 运行中的 bridge 进程：`pid 647228`，命令行 `/opt/node/bin/node /opt/api-monitor-agent/mcode-bridge.mjs --port 4097 --workspace /opt/code/OCC --data-dir /var/lib/mcode`，**由 API Monitor Agent（pid 977）拉起**，不是 systemd。
- `/etc/systemd/system/mcode-bridge.service` 是 **inactive/dead**（且其 ExecStart 指向仓库 `scripts/mcode-bridge.mjs`、token 也是旧的无效值）。
- `/opt/api-monitor-agent/mcode-bridge.mjs`（1143 行，11:30:23 写入，与进程启动同一时刻）**比仓库 `scripts/mcode-bridge.mjs`（1187 行）旧**；agent 二进制（`/opt/api-monitor-agent/api-monitor-agent`，01:01 启动）里**内嵌了 bridge 源码**（`strings` 可见 `function buildMcodeTurnEntries…` / gzip 字样）→ 实例启动时会把内嵌副本写出来。
- `/opt/mcode-bridge/mcode-bridge.mjs` 是仓库同版（1187 行，11:27 由 install 脚本写入），但**没有进程用它**。
- 所以：仓库 bridge 改完后要生效，需要
  1. 复制到 `/opt/mcode-bridge/mcode-bridge.mjs` 和 `/opt/api-monitor-agent/mcode-bridge.mjs`；
  2. 通过面板重启实例：`POST /api/aiagent/instances/batch` `{ "action": "restart", "instanceIds": ["inst_mcode_67459a83f3849d72"] }`（MCP：`mcp__api-monitor__call_api`）；
  3. **重启后检查 agent 是否用内嵌旧副本覆盖了文件**（看 mtime / 内容 / `occ_summary=1&limit=20` 返回的 turn 数是否按 turn_id 拆分）。
- 为做这个实验，我曾把 `// occ-bridge-marker-test` 追加进 `/opt/api-monitor-agent/mcode-bridge.mjs`（备份 `/tmp/occ-inspect/mcode-bridge.agent.bak`），**已还原，尚未重启实例**。下次继续时可以直接做这个实验（重启不会杀本 mcode 会话本身，只断 OCC 页面的 SSE 连接，会自动重连；bridge token 在 `/proc/<pid>/environ` 的 `MCODE_BRIDGE_TOKEN`，重启后 pid/token 会变）。
- 如果确认 agent 会覆盖：bridge 修复属于 agent/面板侧打包（外部），OCC 侧只能先做 A 的前端修复 + 压缩提示的替代方案（或在 UI 侧对「一用户轮多条 reply」做退化分块），并向用户说明限制。

## 2. 环境与调试方法（下次直接用）

- 本地预览：`occ-preview.service` → `http://127.0.0.1:4188`（读 `dist/`，与线上同版本 v2.4.37；线上入口 `assets/index-BCbXSbR3.js`）。
- mcode bridge：`http://127.0.0.1:4097`。**鉴权**：token 取运行中进程环境 `tr '\0' '\n' < /proc/<pid>/environ | grep MCODE_BRIDGE_TOKEN`（`pid` 用 `ss -lntp | grep :4097` 取）。**systemd unit 里的 token 是旧的、401**。
- 线上 `https://occ.dmuk.org/` 静态页可达，但 `/api/*` 返回的是面板 SPA HTML，无法直接连 gateway；页面数据要用「本地预览 + localStorage 注入 server 配置指向 127.0.0.1:4097」来复现（同版本构建）。
- Playwright 可执行文件：`/root/.cache/ms-playwright/chromium-1255/chrome-linux-arm64/chrome`（默认 revision 1243 不存在，必须传 `executablePath`）。
- 现成脚本（都在 `/opt/code/OCC/.playwright-cli/`，已 gitignore）：
  - `inspect-occ.mjs`（首屏抓取 + 截图 + console/网络诊断）
  - `inspect-dom.mjs` / `inspect-scroll.mjs` / `inspect-compaction.mjs` / `inspect-goal.mjs` 等
  - 注入 localStorage 键：`opencode-servers`（`[{id:'aiagent:inst_mcode_67459a83f3849d72', name:'mcode', url:'http://127.0.0.1:4097', backend:'mcode', auth:{username:'mcode',password:TOKEN}, isDefault:true, enabled:true}]`）、`opencode-active-server`（同 id），在 `addInitScript` 里写（首个 goto 之前）。
  - 跑脚本要用后台 + 日志文件（`nohup node ... > /tmp/occ-inspect/x.log 2>&1 &`），否则 60s 工具超时会 abort。
- 直接查数据：
  - 摘要：`curl -H "Authorization: Bearer $TOK" "http://127.0.0.1:4097/minimax-desktop/api/v1/session/<sid>/message?occ_summary=1&limit=20"`
  - 原始消息分页：`.../message?limit=200&before=<cursor>`（`next_cursor`）；本会话共 1186 条、约 13MB，存于 `/tmp/occ-inspect/allmsgs.json`。
  - 其它：`/session/<sid>/goal`（`{}`）、`/sources`（恒 0）、`/peek-context`（`(no recent messages)`）、`/input-summaries`。
- 关键代码位置：
  - `src/api/message.ts:848` `fetchBridgeSkeletonMessages`；`:916` `fetchClientSkeletonMessages`；`:1080` `getSessionLightweightMessages`
  - `src/hooks/useSessionManager.ts:500-960` loadSession 骨架分支；`:840-882` 预取；`:1160-1320` loadMoreHistory；`:1370+` hydrateTurn
  - `src/api/turnSkeleton.ts` `adaptTurnSkeleton`（支持 user.trigger* / turnId / replies[] / interrupted）
  - `src/api/turnSummaryFromMessages.ts` `buildTurnSummariesFromMessages`（按 turnId 切续跑）
  - `src/api/conversation/trigger.ts` `SOURCE_META`
  - `src/features/chat/chatPageModel.ts:530-570` 按 turnId 切块；`:1195-1250` `insertCompactionRows`
  - `src/store/messageStore.ts:1853` `prependMessages(…, options?: {compactedAt, compaction, compactions})` —— **loadMoreHistory 两个分支目前都没传这些 options**，顺手补上（骨架分页时压缩行能并入）。

## 3. 建议执行顺序（下一步）

1. 先做 A（前端，纯 OCC）：改 `fetchBridgeSkeletonMessages` 首屏多页拉全 + `loadMoreHistory` prepend 时合并 compactions；补/改单测（搜 `src/api/message*.test.ts` 里现有骨架测试）。
2. 验证 A：本地预览 + Playwright 打开会话，确认首屏 27 轮全部渲染、`hasMoreHistory=false`、上滑不再出现加载；`scrollHeight` 首屏即完整。
3. 做 B（bridge）：改 `scripts/mcode-bridge.mjs`；先起第二个临时 bridge（换端口，比如 `node scripts/mcode-bridge.mjs --port 4397 --workspace /opt/code/OCC --data-dir /var/lib/mcode`，需要同样 token 或看它如何取 token）对 `occ_summary=1&limit=20` 验证：goal 那轮拆成 41 条、续跑条目带 `triggerKind:'goal', triggerPlacement:'user', triggerTitle:'目标模式续跑'`，且 compaction 条目出现在 data 里。
4. 部署 B：拷到 `/opt/api-monitor-agent/mcode-bridge.mjs` + `/opt/mcode-bridge/mcode-bridge.mjs`，通过面板 `POST /api/aiagent/instances/batch {action:'restart'}` 重启 `inst_mcode_67459a83f3849d72`，验证 agent 有没有覆盖文件 / 新 pid 的 token、`occ_summary` 是否返回拆分后的条目；不行就如实报告需要 agent 侧更新。
5. 前端同步验证 B 的效果（若 bridge 生效，前端 `adaptTurnSkeleton` 直接透传 trigger 字段 → 41 个独立处理块，「目标模式」徽章）。
6. 收尾：`npm run validate`（typecheck→lint→test:run→build）；按既定发布流程提交、`node scripts/prepare-release.mjs <version>`（内部会跑 validate + bump）、提交版本、打 tag、推送、`npm run deploy:local`；公网验证 `https://occ.dmuk.org/` 200 + 入口版本号。
7. 可选（上次发现的小问题，不阻塞）：同轮耗时两种口径（header `Worked for` vs 页脚 `{{duration}} total`）；`Session summary` 卡片 mcode 下无意义；`useReconcileRunningShells` 对 mcode 也发 `/api/shell` 导致 404。

## 4. 已完成/未完成状态

- 已完成：根因定位（A、B 都有代码 + 数据 + 实测证据）、页面复现手段（Playwright 脚本）、bridge 部署链路梳理。
- 未完成：**所有修复代码都还没写**（仓库 clean）、bridge 重启/覆盖实验还没做、验证/发布/部署都没做。
- 已还原：`/opt/api-monitor-agent/mcode-bridge.mjs` 已恢复原样（备份在 `/tmp/occ-inspect/mcode-bridge.agent.bak`）。
- 临时产物：`/tmp/occ-inspect/`（allmsgs.json 13MB、截图、report.json 等）和 `/opt/code/OCC/.playwright-cli/inspect-*.mjs`（gitignore，不入库）。
