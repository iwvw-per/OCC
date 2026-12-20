# 前端质感打磨 `/goal` 长期推进指南

最后更新：2026-12-13  
适用范围：`e:\Code\OCC`（OpenCodeUI 全前端，含桌面端 Tauri、Web 与移动端 PWA）  
配套权威规范：
- `docs/standards/前端组件与样式约定.md`（组件、令牌、交互、圆角、字号、浮层）
- `docs/standards/AI对话组件视觉原语.md`（消息流原语、工具组、过程壳、运行态）

> 本文档是面向长期自主执行任务（`/goal`）的**总控宪章、基线看板、分阶段路线图与验收门禁**。
> 任何一次样式打磨迭代都必须以本文档与上述两份配套规范为准绳，且**永远以仓库实际代码为最终事实来源**。

---

## 一、设计北极星（审美与质感目标）

OCC 的视觉定位是**桌面原生级、克制而有纵深的 AI 工程工作台**，不是高饱和装饰型网页：

1. **平面层次优先于线条切割**：用 `bg-sidebar` / `bg-background` / `bg-card` / `bg-menu` 等语义表面色阶差与极淡 `border-edge-muted` 划分区域；无硬线衔接处配 20–24px 同底色渐隐层。
2. **微高光与半像素高程**：浮层与关键卡片使用 `shadow-floating` / `shadow-raised`（内置 `0.5px` 主题感知 ring + 顶部 `1px` 内高光），取代生硬的 `shadow-lg` + 粗边框。
3. **几何秩序与同心圆角**：严格按层级选刻度，所有嵌套容器满足 `外半径 = 内半径 + 内边距`；图标与单行文本保持几何/光学居中，动态数字一律 `tabular-nums`。
4. **静默克制的交互反馈**：hover 统一走 `bg-hover`，active/选中统一走 `bg-selected`，**不改几何、不加外框、带字控件不改文字色**；强调色只在真正需要召唤注意力处低饱和点缀。
5. **全域一致性**：8 套内置主题（`default`、`eucalyptus`、`claude`、`breeze`、`sakura`、`ocean`、`dracula`、`obsidian`）× 明暗模式 × 桌面/移动端（含 40px 触摸目标与安全区）全部和谐自洽。

---

## 二、铁律与红线（`/goal` 期间严禁触碰）

长期运行最容易出现「过度重构、破坏性能、引入视觉漂移」。以下红线不可违背：

1. **禁止破坏业务逻辑与通信层**：样式打磨不得顺手改写 `src/api/`、`src/store/` 或 `ChatArea` 虚拟滚动核心算法；禁止在高频流式渲染路径（`ChatArea`、`MessageRenderer`）引入深拷贝或重计算。
2. **禁止新增平行令牌或硬编码色**：不得新增与 `bg-card`/`bg-menu`/`border-edge` 语义重复的变量；不得使用 `bg-white`/`text-black`/`#hex`（桌面原生关闭按钮等系统语义除外，也应抽为 CSS 变量）。
3. **禁止违反交互三铁律**：
   - 禁止 `active:scale-*` / `active:translate-*` / `active:rotate-*` / `active:skew-*`（按下不改几何）；
   - 禁止 `hover:ring-*` 或 hover/选中时动态增删外边框（防止列表抖动）；
   - 禁止给带文字的按钮/列表行写 `hover:text-*`（纯图标按钮、正文链接、`DisclosureRow` 除外）。
4. **禁止绕过字号体系**：禁止使用 Tailwind 原生 `text-xs`/`text-sm`/`text-base` 与 `text-[Npx]` 任意值，统一使用跟随 `--ui-font-size` 的 `text-ui-*`（代码/终端除外）。
5. **禁止大规模一次性盲改**：每轮迭代只聚焦 **1 个明确切面（≤ 5–10 个文件）**，改完即测即提交；不在未验证的情况下做跨 30+ 文件的批量替换。
6. **禁止弱化测试或跳过校验**：不得为了省事删除或放宽 `src/components/ui/*.test.tsx` 中的回归断言。

---

## 三、当前代码基线与审计脚本（2026-12-13 实测）

以下为当前 `main` 分支（排除 `*.test.*`）的实测基线，`/goal` 每完成一个里程碑须复跑审计脚本对比变化：

| 指标 | 当前实测值 | 目标值 | 优先级 |
|---|---:|---:|---|
| Tailwind 原生字号 `text-xs/sm/base/lg/xl` | `0` | 保持 `0` | 守护 |
| 手写 spinner 圆圈（`animate-spin` + `border-`） | `0` | 保持 `0` | 守护 |
| `hover:ring-*` / `bg-accent-main-100 text-white` | `0` / `0` | 保持 `0` | 守护 |
| 业务代码裸 `<select>` | `0` | 保持 `0` | 守护 |
| `ui/index.ts` 漏导出组件 | `0`（已完成，由 `styleGuardrails.test.ts` 守护） | 保持 `0` | 守护 |
| 绕过 `components/ui` barrel 的直接子路径导入 | `0`（原 `105`，已清零并守护） | 保持 `0` | 守护 |
| 任意字号 `text-[Npx]` | `0`（原 `34`，已清零并守护） | 保持 `0` | 守护 |
| 旧阴影 `shadow-sm/md/lg/xl` | `5`（原 `20`，仅剩 range thumb 与注释） | 仅保留极小 slider thumb 豁免 | P2 |
| 任意间距 `[pm/gap]-[Npx]` | `7`（原 `17`，仅剩几何对齐必需项） | 仅保留几何必需项 | P2 |
| 重复手写搜索框（`bg-bg-000/55 hover:bg-bg-000/85`） | 已抽 `SearchInput`（迁移 5 处） | 侧栏其余搜索框按需收敛 | P2 |
| 任意圆角 `rounded-[...]` | `27` | 仅保留 `Tabs`/输入托盘/微像素指示器等已记录特例 | P2 |
| `rounded-lg` 混用（需按表单 vs 卡片/列表项甄别） | `96`（原 `134`） | 仅表单控件保留，卡片迁 `xl`、列表项迁 `md` | P2 |
| `hover:text-*` 违规排查（排除纯图标/链接/DisclosureRow） | 已清理侧栏/弹窗等高频带字行 | 持续随域巡检 | P2 |
| 业务代码裸 `<button>` / `<input>` / `<textarea>` | `280` / `61` / `5` | 渐进收敛（优先高频域与新建 Surface） | P3 |

### 复跑审计命令（PowerShell）

```powershell
$files = Get-ChildItem -Path src -Recurse -Include *.ts,*.tsx | Where-Object { $_.Name -notmatch '\.test\.' }
$biz   = $files | Where-Object { $_.FullName -notmatch '\\src\\components\\ui\\' }
$m = [ordered]@{
  rawButton        = (Select-String -CaseSensitive -Path $biz   -Pattern '<button\b').Count
  rawInput         = (Select-String -CaseSensitive -Path $biz   -Pattern '<input\b').Count
  rawTextarea      = (Select-String -CaseSensitive -Path $biz   -Pattern '<textarea\b').Count
  rawSelect        = (Select-String -CaseSensitive -Path $biz   -Pattern '<select\b').Count
  directUiImport   = (Select-String -Path $files -Pattern "from\s+['""][^'""]*components/ui/[A-Za-z]").Count
  builtInTextSize  = (Select-String -Path $files -Pattern '\btext-(xs|sm|base|lg|xl|2xl)\b').Count
  arbitraryText    = (Select-String -Path $files -Pattern 'text-\[\d+px\]').Count
  arbitraryRadius  = (Select-String -Path $files -Pattern 'rounded(-[trbl]{1,2})?-\[').Count
  arbitrarySpacing = (Select-String -Path $files -Pattern '\b[pm][xytrbl]?-\[\d+px\]|\bgap-[xy]?-\[\d+px\]').Count
  legacyShadow     = (Select-String -Path $files -Pattern '\bshadow-(lg|xl|md|sm)\b').Count
  activeScale      = (Select-String -Path $files -Pattern 'active:(scale|translate|rotate|skew)-').Count
  hoverRing        = (Select-String -Path $files -Pattern 'hover:ring-').Count
}
$m.GetEnumerator() | ForEach-Object { "{0,-18}: {1}" -f $_.Key, $_.Value }
```

---

## 四、分阶段执行路线图（按 ROI 从高到低）

### Phase 1：设计底座对齐与高 ROI 漂移清零（建议先完成）

目标：消灭最容易引发视觉割裂的零散漂移，夯实基础原语。

- **1.1 基础原语细节修正与统一出口**
  - 在 `src/components/ui/index.ts` 补齐 `Breadcrumb` 导出；
  - 修正 `src/components/ui/Select.tsx` 中 `SelectItem` 圆角：`SelectContent` 为 `rounded-xl p-1.5`（12px − 6px = 6px），`SelectItem` 应由 `rounded-lg` 收敛为 `rounded-md` 实现数学同心；
  - 分批清理 105 处绕过 barrel 的直接子路径导入（优先 `AutomationsSurface`、`TaskRenderer`、`SidePanel`、`ConfigSettings`、`MessageRenderer`）。
- **1.2 任意字号 `text-[Npx]` 清零（34 处）**
  - 按映射表替换：`10px` → `text-ui-xs`、`11px–12px` → `text-ui-sm`、`13px` → `text-ui-caption`、`14px` → `text-ui-base`；
  - 重点热点文件：`src/features/surface/BackgroundTasksSurface.tsx`（7）、`src/features/surface/AutomationsSurface.tsx`（6）、`src/features/workStatus/WorkStatusPrimitives.tsx`（4）与 `WorkStatusSections*.tsx`（6）、`src/features/chat/ModelSelector.tsx`（3）、`src/features/settings/SettingsDialog.tsx`（3）。
- **1.3 浮层高程与旧阴影收敛（20 处）**
  - 将仍使用 `rounded-xl border border-edge glass shadow-lg` 的手写弹层统一升级为 `rounded-xl border border-popover-border bg-menu shadow-floating`：
    - `src/features/settings/components/CodeBlockThemeSettings.tsx`
    - `src/features/settings/components/configEditorControls.tsx`
    - `src/features/chat/PaneInputDock.tsx`
    - `src/features/chat/input/InputFooter.tsx`（todo swap panel）
  - 其余 `shadow-sm` 逐项核查：抬起卡片改 `shadow-raised`，普通状态指示/滑块保留或收敛为 `shadow-button`。
- **1.4 任意间距 `[Npx]` 与零星漏网项清理**
  - 收敛 17 处 `[pm/gap]-[Npx]` 为 4pt 网格（如 `pl-[30px]` → `pl-8`）；
  - 核查 `src/components/DesktopTitlebar.tsx` 关闭按钮硬编码 `#c42b1c`/`#b12316`，抽为 CSS 变量（如 `--win-close-hover` / `--win-close-active`）或注明原生平台特例。

### Phase 2：高频重复控件抽象与交互一致性

目标：把反复手写、最容易视觉走样的模式封装成唯一事实来源。

- **2.1 抽取统一 `SearchInput` 基础组件（高 ROI）**
  - 当前 `FileExplorer.tsx`、`SidePanel.tsx`（2 处）、`ModelsSettings.tsx`、`KeybindingsSection.tsx`、`SettingsSearch.tsx` 重复手写了 6+ 份几乎相同但高度/圆角/图标边距略有不同的搜索框。
  - 在 `src/components/ui/SearchInput.tsx` 封装统一搜索框（支持 `size="sm" | "md"`、前置搜索图标、一键清空 `IconButton`、可选快捷键提示、统一 `FIELD_BASE` 视觉），并在 `ui/index.ts` 导出 + 补全单测。
- **2.2 `Surface` 与 `WorkStatus` 新模块规范化**
  - `AutomationsSurface.tsx`、`BackgroundTasksSurface.tsx`、`SubagentDialog.tsx`、`BackgroundJobDialog.tsx`、`WorkStatusPrimitives.tsx` 属于近期新增功能域，样式漂移最集中：统一卡片外壳（`rounded-xl border border-card-border bg-card shadow-raised` 或轻描边）、按钮改 `Button`/`IconButton`、状态点改 `StatusDot`/`Chip`。
- **2.3 交互态违规 `hover:text-*` 审计**
  - 扫描全站 173 处 `hover:text-*`，区分：
    - 合法保留：纯图标按钮、链接、`DisclosureRow` 标题、Tab 未激活态；
    - 违规清理：带文字的菜单项、列表行、卡片按钮（改由 `interactive.row` / `interactive.subtle` 的底色承担反馈）。

### Phase 3：圆角秩序、平面层次与细节质感打磨

目标：让全站呈现出「同一个设计师一气呵成」的几何精度与质感。

- **3.1 `rounded-lg`（134 处）分类收敛**
  - 保留：表单输入（`Input` / `Textarea` / `SelectTrigger`）与 `Button md/lg`；
  - 升级为 `rounded-xl`：独立卡片、提示横幅、浮层容器；
  - 收紧为 `rounded-md`：列表行、菜单项、小按钮、内部子项（确保与外层 `rounded-xl p-1.5` 数学同心）。
- **3.2 无硬线平面过渡与滚动渐隐**
  - 核查侧栏顶/底、主聊天顶/底、设置页标题栏、右侧面板与滚动内容区的衔接处，去除多余十字分割线，缺失处补齐 `20–24px` 同底色渐隐层（`pointer-events-none bg-gradient-to-b from-<surface> to-transparent`）。
- **3.3 图标与单行文本对齐巡检**
  - 对照 `AI对话组件视觉原语.md` 的几何/光学居中约定，巡检侧栏项目/会话行、顶栏标题、面板 Tab、右键菜单、状态徽标与数字列的对齐（确保 `tabular-nums` 覆盖所有实时统计与耗时）。

### Phase 4：分业务域精修（桌面 + 移动端 + 8 主题）

按域切片推进，每域独立闭环（每次只做 1 个域）：

1. **域 A · 侧栏与导航**：`SidePanel`、`FolderRecentList`、`SessionList`、`HostQuickSwitcher`、`DesktopTitlebar`
2. **域 B · 对话主区与输入托盘**：`Header`、`InputBox`、`InputActions`、`InputFooter`、`InlineQuestion`、`PermissionDialog`、`QuestionDialog`、`OutlineIndex`
3. **域 C · 右侧与底部工具面板**：`FileExplorer`、`SessionChangesPanel`、`DiffViewer`、`WorktreePanel`、`McpPanel`、`Terminal`、`BottomPanel`
4. **域 D · 设置中心与二级页面**：`SettingsDialog`、`SettingsUI`、`AppearanceSettings`、`ConfigSettings` / `configEditor*`、`ModelsSettings`、`ServersSettings`

每域精修检查清单：
- [ ] 明暗模式 × 至少 3 套主题（`default`、`claude`、`obsidian`）下对比度 ≥ 4.5:1，无发灰/糊底/刺眼边界；
- [ ] 移动端窄屏（≤ 390px）无文字截断错乱、无横向溢出、安全区（`safe-area-inset-*`）正确、触控按钮不低于 40px（紧凑步骤行正确带 `data-compact`）；
- [ ] 空态、加载态（用 `LoadingState`/`Spinner`）、错误态（成对 `bg-danger-bg` + `text-danger-100`）、禁用态完整统一。

### Phase 5：防退化自动化守护

- 在 `src/components/ui/actions.test.tsx` 或独立静态检查测试中固化防退化断言（零 Tailwind 内置字号、零 `active:scale-*`、零 `hover:ring-*`、零裸 `<select>`、零 `ui/index.ts` 漏导出），避免后续功能开发把样式再次打散。

---

## 五、`/goal` 单轮迭代标准作业流程（SOP）

每次 `/goal` 推进必须严格按以下 6 步闭环执行：

1. **定切面**：从第四节路线图按序选取 **1 个最小可验证子任务**（建议每次修改 ≤ 5–10 个文件）。
2. **先读后改**：先阅读目标文件与关联测试，确认没有破坏特殊布局注释（如 `Header` 标题编辑态高度锁定、`DisclosureRow` 负 margin 对称公式、`useAutoScroll` 锚点等）。
3. **精准实施**：严格遵循两份规范文档与本文档红线；若发现文档与真实代码有新偏移，**同步更新规范文档**。
4. **增量验证**：
   - 修改 `src/components/ui/` 或业务组件后，先跑针对性验证：
     ```bash
     npm run typecheck
     npx eslint <changed-files>
     npx vitest run <related-test-files>
     ```
   - 完成一个 Phase 或准备推送前，必须跑完整流水线：
     ```bash
     npm run validate
     ```
5. **指标复核**：复跑第三节审计脚本，确认目标指标真实下降且守护指标保持为 `0`。
6. **原子提交与进度留痕**：每个子任务独立 commit（如 `style(ui): align SelectItem radius and export Breadcrumb`），并在 goal 进度中记录本轮前后指标与下一轮切面。

---

## 六、可直接使用的 `/goal` 启动指令模板

将以下指令直接配合 `/goal` 使用，即可让 Agent 按本指南长期、可控、可验收地推进前端质感打磨：

```text
请严格按照 docs/standards/前端质感打磨Goal指南.md、docs/standards/前端组件与样式约定.md 与 docs/standards/AI对话组件视觉原语.md 推进 OCC 前端样式与质感打磨。

执行要求：
1. 从 Phase 1 开始按序推进，每轮只聚焦 1 个小切面（≤ 10 个文件），不越级、不做无依据的大规模重写。
2. 每轮改完必须运行 typecheck + 相关 eslint + 针对性 vitest；每完成一个 Phase 运行完整 npm run validate 并复跑指南第三节的审计脚本记录指标变化。
3. 严格遵守指南第二节的所有红线（不改业务逻辑与性能关键路径、不引入硬编码色/原生字号/几何按压动画、兼顾 8 套主题明暗模式与移动端适配）。
4. 若发现规范文档与实际代码存在新偏移，以实际代码为准同步修正文档。
5. 每完成一个闭环子任务做一次清晰的原子化 git commit（不自动 push，除非我明确要求发布）。
```

