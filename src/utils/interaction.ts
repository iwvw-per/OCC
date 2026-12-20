// ============================================
// interaction - 交互态样式词汇表
//
// 背景：此前 hover / active / focus 的写法散落在各文件手写，同一个「列表项
// 悬停」在不同文件里出现了 bg-bg-200、bg-bg-200/50、bg-bg-200/60、/40、/30
// 等 20 余种写法，视觉上无法解释为什么要不同，改一处也无法影响其他处。
//
// 这里把「交互语义」收敛成固定几档，业务代码按语义引用，不再各自调透明度。
// 需要调整全站交互观感时，只改本文件，不要在调用点覆盖。
//
// 用法：
//   import { interactive } from '../../utils/interaction'
//   <button className={cn(interactive.row, 'px-2 h-8')} />
//
// 与 ui/ 组件的关系：基础组件（Button / IconButton / MenuItem）内部已内置
// 对应态，调用方通常不需要再引本表；本表主要服务于暂未封装的列表行、面板
// 行等结构。
// ============================================

/**
 * 按交互语义划分的交互态片段。
 *
 * 每档都包含完整的 hover / 按下反馈，`focusRing` 单独提供以便组合到
 * 已经自带 hover 的控件上。
 *
 * 三条硬性约定（全站统一，不要在各调用点覆盖）：
 *
 * 1. **按下反馈只用颜色/透明度，不用几何变换。**
 *    禁止 `active:scale-*` / `active:translate-*` / `active:rotate-*`。
 *    缩放与位移会在按下瞬间改变元素的视觉边界，在密集列表里表现为相邻元素
 *    抖动；"点击不改布局"比"有点动画"更重要。
 *
 * 2. **hover 与选中态用底色表达，不用边框。**
 *    hover = `bg-hover`（与平面无关的半透明浮层），选中 = `bg-selected`
 *    + `text-text-100`（同底色，靠文字色区分）。交互底色必须是浮层而不是固定的
 *    `bg-200`：侧栏 / 顶栏 / 面板现在比内容面低一档，固定灰阶落在它们身上会看不见。
 *    加边框会撑开 1~2px 推动相邻元素；改用 ring 则会与键盘焦点环撞车，
 *    使"焦点环只在键盘导航时出现"这条约定失效。
 *
 * 3. **交互态不得改变文字样式（含颜色）。**
 *    禁止 `hover:text-*` / `active:text-*` / `group-hover:text-*` /
 *    `focus:text-*` / `focus-visible:text-*` 让文字加粗、缩放或改色的写法，
 *    交互反馈只由底色承担。例外：**纯图标按钮**（子元素只有图标、无文字）、
 *    正文链接、`DisclosureRow` 等无底色折叠标题可以用文字色表达 hover。
 *    选中/激活等持久态的"选中指示色"（如 `bg-bg-200 text-text-100`）不属于
 *    交互反馈，保留。
 *
 *    判定方式（此前 134 处 `hover:text-text-*` 里混着大量合规的图标按钮）：
 *    看这个元素**有没有文字**，而不是看它有没有 `hover:bg-*`。
 *      - 只有 <svg>/<Icon>：提亮文字色 = 唯一反馈，合规。
 *      - 带 label 的行/胶囊/按钮：文字色必须恒定，反馈交给 `bg-hover`
 *        / `bg-selected`；同时写 `hover:bg-hover hover:text-text-100` 是重复
 *        表达，应删掉后者。
 */
export const interactive = {
  /**
   * 列表行 / 菜单项：用于侧边栏会话项、文件树项、下拉选项等。
   *
   * 选中态见 `rowSelected`：两者同底色，靠文字色区分层级。
   */
  row: [
    'cursor-default-ui select-none',
    'transition-colors duration-150',
    'hover:bg-hover',
    'active:bg-selected',
  ].join(
    ' ',
  ),

  /**
   * 同 `row`，但把「整行按压底色」限定为**按到主体内容时**才出现。
   *
   * 列表行行尾常挂绝对定位的操作按钮（⋯ / 删除 / 归档）。`:active` 会沿祖先链
   * 传播：按这些按钮时整行也会被点亮，看起来像点的是整行而不是那个按钮。
   * 这里改用 `:has()` 判断主体按钮是否处于 `:active`——只有按主体按钮才给整行
   * 上底色，按行尾操作按钮则不会。用法：行用本类，主体按钮加 `data-row-main`。
   */
  rowPress: [
    'cursor-default-ui select-none',
    'transition-colors duration-150',
    'hover:bg-hover',
    '[&:has([data-row-main]:active)]:bg-selected',
  ].join(' '),

  /**
   * 列表行选中态。与 `row` 组合使用：
   * `cn(interactive.row, selected && interactive.rowSelected)`
   *
   * selected 是比 hover 更重的填充(`bg-selected`,由主题给一个明显高于 hover
   * 的 solid 值,如 Default 主题的 89% / 17%),再用 `text-text-100` 提亮文字,让"选中"
   * 一眼可辨。若选中改用 accent 浅底,会与 hover 形成两种色相,在侧边栏这类
   * 大色块区域显得杂乱;同色系、只加重量 + 提亮文字最干净。
   */
  rowSelected: 'bg-selected text-text-100 shadow-selected-inset',

  /**
   * 面板行 / 工具栏按钮：与 row 同强度。保留独立档位是因为语义不同
   * （密集排布的工具控件 vs 列表项），便于将来单独调整而不波及列表。
   */
  subtle: [
    'cursor-default-ui select-none',
    'transition-colors duration-150',
    'hover:bg-hover',
    'active:bg-selected',
  ].join(' '),

  /**
   * 内容行（消息流里的过程壳 header 等）：与 row 同样式，但左侧留出
   * 与正文相同的 padding，避免底色贴住文字。
   *
   * 消息列的 header 原本靠外层容器负 margin + px-3 对齐正文；容器负 margin
   * 被移除后 padding 也没了，底色会紧贴文字左缘。把 padding 放到 header 上，
   * 底色与正文左缘对齐的同时留出内边距。
   */
  contentRow: [
    'px-1.5 -mx-1.5',
    'cursor-default-ui select-none',
    'transition-colors duration-150',
    'hover:bg-hover',
    'active:bg-selected',
  ].join(' '),

  /**
   * 危险操作（删除、断开、清空）：悬停转为危险色浅底。
   * 文字色保持中性（交互态不得改文字色，见文件头部约定 3）。
   */
  danger: [
    'cursor-default-ui select-none',
    'transition-colors duration-150',
    'hover:bg-danger-100/10',
    'active:bg-danger-100/20',
  ].join(' '),

  /**
   * 警示操作（重置、覆盖、还原）：语义弱于 danger，用于"可恢复但有损失"的操作。
   * 文字色保持中性（交互态不得改文字色，见文件头部约定 3）。
   */
  warning: [
    'cursor-default-ui select-none',
    'transition-colors duration-150',
    'hover:bg-warning-100/10',
    'active:bg-warning-100/20',
  ].join(' '),

  /**
   * 强调操作（打开、跳转、新增）：悬停转为 accent 浅底。
   * 文字色保持中性（交互态不得改文字色，见文件头部约定 3）。
   */
  accent: [
    'cursor-default-ui select-none',
    'transition-colors duration-150',
    'hover:bg-accent-main-100/10',
    'active:bg-accent-main-100/20',
  ].join(' '),

  /**
   * 可点击卡片 / 大块区域：整块可点但内部仍含其他控件时使用。
   * 与 row 同强度（全不透明 bg-200），避免大色块 hover 反而更轻。
   */
  card: [
    'cursor-default-ui',
    'transition-[background-color,border-color,box-shadow] duration-150',
    'hover:bg-hover',
    'active:bg-selected',
  ].join(' '),

  /**
   * 焦点环。键盘导航（:focus-visible）时出现，鼠标点击不显示。
   *
   * 环本身由 `src/index.css` 顶部的全局 `:focus-visible` 规则统一绘制：
   * accent 2px 内描边，用 outline 实现，不占盒模型、不覆盖组件 shadow。
   * 因此这里不再向元素写入任何类 —— 常量保留是为了让调用点声明「这是可
   * 聚焦控件」的意图，以及避免将来又有人手写 `outline-none` 把无极障重新关掉。
   *
   * 历史：曾把焦点环整体关掉（取值 `outline-none`），导致键盘用户完全无法
   * 定位焦点（WCAG 2.4.7 失败），已按清单 P0-2 恢复。
   */
  focusRing: '',

  /** 紧凑控件的焦点环，与 focusRing 一致（同样由全局规则提供）。 */
  focusRingCompact: '',

  /**
   * 禁用态统一写法。放在交互态之后，用 `disabled:` 保证优先级不依赖顺序。
   */
  disabled: 'disabled:opacity-50 disabled:cursor-not-allowed disabled:pointer-events-none',

  /**
   * 工具栏切换按钮的「开」态：无框底色 + 中性主文字色（不加边框，避免切换时
   * `border-color: currentColor → border-200` 闪出黑框或推动布局）。
   *
   * 不用 accent 强调色：顶栏一排按钮里只有一个亮蓝，会把视线从正文拽走，
   * 而「面板开着」属于持久布局状态、不是需要被召唤的操作。
   *
   * 去色后必须靠「重量」而不是色相来区分开/关：底色比 hover 再深一档
   * （用 selected 叠一层 hover），内描边与顶部高光给一点实体感，
   * 保证与相邻未激活按钮一眼可分。内描边取 `--text-100` 低透明，随主题自动反转。
   */
  toggleActive: 'bg-selected text-text-100 shadow-toggle-inset',

  /**
   * 同 toggleActive，但内描边更淡。用于「菜单已展开 / 开关已开启」这类
   * 比持久布局态更轻的临时态。
   */
  toggleActiveNeutral: 'bg-selected text-text-100 shadow-selected-inset',
} as const

/**
 * 「可点元素」选择器:供触觉反馈判定使用。
 *
 * 与 `interactive.*` 的分工:`interactive.*` 是给 className 的视觉词汇表
 * (hover / active 的按下反馈),这里是给 DOM 查询的结构选择器 —— 两者覆盖的
 * 语义一致,但用法不同,故同放本文件,避免两处各自维护一份逐渐分叉的列表。
 *
 * 末尾的 `[data-haptic]` 让显式标注过的元素(含自定义行)也进入可点范围。
 * 无标签的自定义行(div / span)必须显式标注 `data-haptic`;不要改成探测
 * React 事件 props —— 内容容器上的委托点击会被误判成可点。
 *
 * 注意:这里只负责「是否震动」。按下高亮一律走各组件自身的 `:active`
 * (interactive.* 词汇表),不要再叠一层全局高亮 —— 两套并存时,嵌套元素会
 * 同时出现祖先的 active 底色与子元素的高亮,表现为「点一下出现两个样式」。
 */
export const PRESSABLE_SELECTOR = [
  'button',
  '[role="button"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="menuitemcheckbox"]',
  '[role="option"]',
  '[role="tab"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  'a[href]',
  'label[for]',
  'summary',
  '[data-haptic]',
].join(',')

export type HapticStrengthWord = 'light' | 'medium' | 'strong' | 'success'

export interface HapticTarget {
  /** 触发触觉的元素 */
  element: HTMLElement
  /** 语义级别;未显式标注时为 light */
  strength: HapticStrengthWord
}

const STRENGTH_WORDS: readonly HapticStrengthWord[] = ['light', 'medium', 'strong', 'success']

function isDisabledElement(element: HTMLElement): boolean {
  return element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true'
}

/**
 * 从触点向上找到「最近的可点元素」及其语义级别。
 *
 * 逐层判定,首个命中者胜出:
 *   1. `data-haptic="none"` —— 显式声明此处不参与(返回 null);
 *   2. `data-haptic="light|medium|strong|success"` —— 显式级别;
 *   3. 命中 PRESSABLE_SELECTOR(原生标签 / ARIA 角色 / 显式标注)—— 默认 light。
 *
 * 只认「元素自身是可点控件」,不去探测 React 事件 props:委托式的 onClick
 * (文档正文根、消息列表根等)会让「点背景 / 点任意文本」都震动。
 * 自定义的无标签行请在根节点标 `data-haptic`,由上一档规则接管。
 */
function findHapticTarget(target: EventTarget | null): HapticTarget | null {
  if (typeof document === 'undefined') return null
  if (!(target instanceof Element)) return null

  let element: Element | null = target
  while (element && element !== document.body) {
    if (element instanceof HTMLElement) {
      const declared = element.getAttribute('data-haptic')
      if (declared === 'none') return null
      if (element.matches(PRESSABLE_SELECTOR)) {
        if (isDisabledElement(element)) return null
        return { element, strength: STRENGTH_WORDS.find(word => word === declared) ?? 'light' }
      }
    }
    element = element.parentElement
  }
  return null
}

/** click 触觉反馈用:找出应当震动的元素与级别(由调用方决定是否启用)。 */
export function resolveHapticTarget(target: EventTarget | null): HapticTarget | null {
  return findHapticTarget(target)
}
