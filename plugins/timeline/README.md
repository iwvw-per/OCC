# opencode.timeline

给 OpenCode 会话提供**任务树**的插件：有层级、有权重、有剩余量、有说明的计划，而不是一条扁平的勾选清单。

## 安装

插件源码放在本仓库 `plugins/timeline/`，通过脚本安装到目标机器的 OpenCode 配置目录：

```bash
npm run plugin:check     # 只校验能否加载,不写入
npm run plugin:install   # 安装到 ~/.config/opencode/plugins/timeline
node scripts/install-timeline-plugin.mjs --home /path/to/.config/opencode   # 指定目录
```

安装脚本会在写入后真正 `import` 一次插件模块：插件一旦有语法错误，宿主会**静默跳过**，表现为 RPC 一律返回 `400 rpc.unavailable`，从界面上看不出根因。

安装完成后需要重启 OpenCode 服务才能生效。

## 为什么不是 `todowrite`

`todowrite` 是模型随手记的清单，只有 `content` 和 `status` 两个有意义的字段，无法表达「这一组包含哪几步」「哪一步占的工作量大」「卡在哪里」。任务树把计划本身变成可观察对象：父任务从子任务派生进度，权重决定占比，状态变更必须带说明。

两者并存，不互相替代。任务树存在时提示词把任务树作为计划的唯一依据；模型若仍维护 `todowrite`，要求它只做任务树顶层进行中分支的简短镜像并保持状态一致，避免两份清单各自漂移。

## 工具

| 工具 | 作用 |
| --- | --- |
| `timeline_tree` | `action=start` 新建树；`action=select` 切换选中；`action=list` 列出全部 |
| `timeline_plan` | 批量打补丁；父任务与子任务要在同一批里出现 |

补丁是**整批原子**的：只要有一条非法，整批都不生效。

### 任务字段

| 字段 | 说明 |
| --- | --- |
| `id` | 稳定标识，后续补丁靠它定位 |
| `parent` | 父任务 id；`null` 为顶层 |
| `title` / `description` / `details` | 展示文案 |
| `status` | `pending` / `active` / `paused` / `blocked` / `done` / `retired` |
| `done` | `[已完成, 总量]`，展示细粒度进度 |
| `timeShare` | 同级里的相对工作量，默认 1 |
| `remaining` | 剩余量（毫秒或任意同单位数值），可为 `null` |
| `mode` | `serial` 求和 / `parallel` 取最大值，作用于子项 `remaining` 的聚合 |
| `note` | 变更说明，改动状态/进度/权重时**必填** |
| `priority` | `P0`–`P3`，可空 |
| `subtree` | `retired` 时是否连子树一起归档 |

### 校验规则

- 进入 `blocked` / `paused` / `done`、修改 `done` / `timeShare` / `parent` / `remaining` 都必须带 `note`。
- `parent` 必须指向同一棵树里已存在的任务，且不能形成环。
- 组任务不能有 `done` / `remaining` 这类自身读数以外的语义冲突。
- 单会话最多 512 棵树中的任务总量与 2 MiB 载荷有上限，超限直接拒绝写入而不是静默截断。

## 进度算法

与 `OpenCodeUI` 前端 `src/features/workStatus/taskTreeProgress.ts` 必须保持一致，否则面板数字会和模型看到的摘要对不上。

1. `retired` 整棵子树排除在统计外。
2. 叶子进度 = `done[0] / done[1]`，`done[1]` 为 0 时按 0 处理。
3. 组进度 = 子项按 `timeShare` 加权平均；组的 `timeShare` 只决定它在父级里的占比。
4. 全部完成才允许为 1，否则上限压到 `0.9999`，避免「差一点」显示成满格。
5. `remaining`：`serial` 求和、`parallel` 取最大，任一项为 `null` 则整体 `null`。

## 与模型交互的三条通道

| 通道 | 时机 | 内容 |
| --- | --- | --- |
| `session.hook('context')` | 每次请求前 | 注入规划提示词 + 当前任务树摘要 + 收尾检查提示 |
| `session.hook('experimental.step')` | 每步开始 | 连续 8 步未更新任务树时提醒一次 |
| `session.hook('experimental.idle')` | 回合结束且空闲时 | 任务树已开始推进且仍有 active/pending 叶子任务时发一次收尾核对提醒，同一任务状态不重复触发；`reminderIterations=0` 时不发 |
| `rpc.opencode.timeline/get` | 前端首屏 | 返回完整树，工具输出只给摘要 |

`context` 钩子里的读盘走**预读缓存**：宿主不等待同步钩子里的异步操作，所以第一次请求注入的是缓存的摘要，同时异步刷新供下一次使用。

## 前端对接

- RPC id：`opencode.timeline`，方法 `get` / `list`，入参 `{ sessionID }`。
- 变更事件：`rpc.opencode.timeline.changed`，载荷 `{ sessionID, trees, selected }`，自带全量树，前端无需回读。
- 事件里 `selected` 为 `null` 表示没有选中项，前端退回第一棵。

## 容错约定

> 插件出错绝不能导致对话失败。

`index.ts` 里每个注册入口（RPC、工具、钩子、事件订阅）都单独 try/catch，失败只打 `[timeline]` 前缀的日志。工具执行失败时返回 `timeline error: <原因>` 而不是抛异常。

## 存储

按会话分键：`timeline/session:<sessionID>`。会话删除时由 `session.deleted` 事件清理。

## 测试

```bash
cd ~/.config/opencode/plugins/timeline
npx vitest run
```

当前覆盖：`tree.test.ts` / `progress.test.ts` / `storage.test.ts` / `prompts.test.ts` 等，共 133 个用例。

插件目录若没有 `node_modules`，可建 junction 指向 `OpenCodeUI/node_modules`：

```powershell
New-Item -ItemType Junction -Path node_modules -Target E:\Code\OCC\node_modules
```

## 目录约定

宿主只扫描 `~/.config/opencode/plugin/` 与 `~/.config/opencode/plugins/` 两个目录（见 `packages/core/src/plugin/source-directory.ts`）。插件**必须**放在 `plugins/<name>/` 下，`package.json` 要声明 `exports`（只写 `main` 不生效）。
