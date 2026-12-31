// ============================================
// mcode 流作用域
// ============================================
//
// mcode app-server 的 DesktopService transport 会按 `_mavis_stream_scope`
// 划分可被新请求取代的流：`GET /events`、`POST /session/:id/message`、
// `POST /session/:id/resume`。不传 scope 时同一路径共用一把锁，第二个客户端
// （API Monitor 隧道、另一标签页、桌面端）或重复发送会 abort 前一条流，
// 表现为全局事件丢失、后台任务状态不更新、回复流中途停止刷新。
//
// 每次建立流都带一个随机 scope，让 OCC 自己稳定持有自己的流。

export function newMcodeStreamScope(): string {
  let token = ''
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      token = crypto.randomUUID().replace(/[^a-z0-9]/gi, '')
    }
  } catch {
    // ignore
  }
  if (!token) token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
  return `occ-${token.toLowerCase().slice(0, 32)}`
}

export function withMcodeStreamScope(url: string, scope = newMcodeStreamScope()): string {
  const sep = url.includes('?') ? '&' : '?'
  return `${url}${sep}_mavis_stream_scope=${encodeURIComponent(scope)}`
}
