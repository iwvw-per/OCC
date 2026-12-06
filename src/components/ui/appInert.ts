// ============================================
// appInert — 模态打开时把应用根节点从无障碍树中移除
//
// 弹层都 portal 到 document.body，#root 里的应用内容在被模态遮挡后
// 依然会被屏幕阅读器读到、被 Tab 走到。键盘焦点陷阱只能挡住键盘，
// 挡不住 VoiceOver/TalkBack 的滑动导航。inert 会同时移除焦点与无障碍树，
// 是这块的正确答案。
//
// 用引用计数：可能同时存在多层弹层（设置套配置编辑器、命令面板等），
// 任意一层关闭都不能过早解除 inert。
// ============================================

let acquireCount = 0

function getRoot(): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.getElementById('root')
}

/** 使应用根节点 inert；返回释放函数（务必在 effect 清理里调用）。 */
export function acquireAppInert(): () => void {
  const root = getRoot()
  if (!root) return () => {}

  acquireCount += 1
  root.setAttribute('inert', '')
  root.setAttribute('aria-hidden', 'true')

  let released = false
  return () => {
    if (released) return
    released = true
    acquireCount = Math.max(0, acquireCount - 1)
    if (acquireCount === 0) {
      root.removeAttribute('inert')
      root.removeAttribute('aria-hidden')
    }
  }
}

/** 仅供测试：把计数与根节点属性复位。 */
export function __resetAppInertForTest(): void {
  acquireCount = 0
  const root = getRoot()
  root?.removeAttribute('inert')
  root?.removeAttribute('aria-hidden')
}
