// ============================================
// playwright-timeline.mjs — 时间线面板的浏览器联调脚本
// ============================================
//
// 为什么不用 `playwright-cli` 逐步敲：
//   每条 CLI 命令都要新起客户端 + 与常驻 daemon 握手，单步 5~10s，
//   而一轮面板调试需要 20+ 步。这里一次进程内跑完，单轮 10~20s。
//
// 这轮调试踩过的坑，全部在这里被吸收掉：
//   1. 路由是 hash 形式 `#/session/<key>?dir=`，写成 `/session/xxx` 会一直停在首页。
//   2. 会话 key 是「服务器作用域」的，`aiagent:inst_xxx::ses_xxx` 才算完整，
//      裸 `ses_xxx` 在 aiagent 服务器下打不开。
//   3. React 受控输入不能用 `fill` 直接灌值（不会触发 onChange），
//      要经原生 setter + dispatchEvent('input')。
//   4. 直接写 localStorage 会被 store 初始化覆盖，必须走 store 的方法。
//   5. 改完样式先看 DOM 是否更新，再截图；HMR 卡住时直接重启 dev server 更快。
//
// 用法：
//   node scripts/playwright-timeline.mjs                    # 默认连本机 5176
//   node scripts/playwright-timeline.mjs --url=... --session=...
//   node scripts/playwright-timeline.mjs --headed           # 需要肉眼看时

import { chromium } from 'playwright'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const outDir = resolve(scriptDir, '..', '.playwright-cli', 'timeline-debug')

const args = new Map(
  process.argv.slice(2).map(arg => {
    const [key, ...rest] = arg.replace(/^--/, '').split('=')
    return [key, rest.length > 0 ? rest.join('=') : 'true']
  }),
)

const baseUrl = (args.get('url') || process.env.OCC_URL || 'http://127.0.0.1:5176/').replace(/\/+$/, '')
const headed = args.get('headed') === 'true'
const sessionKey = args.get('session') || process.env.OCC_SESSION_KEY || ''
const sessionDir = args.get('dir') || process.env.OCC_SESSION_DIR || 'E:/Code/OCC'
const username = args.get('user') || process.env.OCC_USER || 'opencode'
const password = args.get('password') || process.env.OPENCODE_SERVER_PASSWORD || ''

mkdirSync(outDir, { recursive: true })

const report = { baseUrl, headed, steps: [], consoleErrors: [], ok: false }
const started = Date.now()

/**
 * React 受控组件专用赋值：绕过 React 的 value 追踪，让 onChange 真的触发。
 *
 * `locator.fill()` 走的是 CDP Input 域，对原生 input 有效，但对被 React 接管
 * value 的控件有时只改 DOM 不改 state —— 表现为"框里有字、提交是空的"。
 */
async function reactFill(locator, value) {
  await locator.evaluate((el, v) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    setter?.call(el, v)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }, value)
}

/** 等某个断言成立，超时就带上现场信息；比裸 waitForSelector 好排查。 */
async function waitFor(page, predicate, { label, timeout = 15000, probe } = {}) {
  const deadline = Date.now() + timeout
  for (;;) {
    const ok = await page.evaluate(predicate).catch(() => false)
    if (ok) return ok
    if (Date.now() > deadline) {
      const state = probe ? await page.evaluate(probe).catch(() => null) : null
      throw new Error(`等待超时：${label ?? 'condition'}${state ? ` · 现场=${JSON.stringify(state)}` : ''}`)
    }
    await page.waitForTimeout(150)
  }
}

/** 每一步失败都截一张图，省得回头再复现。 */
async function step(page, name, fn) {
  const t0 = Date.now()
  try {
    const detail = await fn()
    report.steps.push({ name, ok: true, ms: Date.now() - t0, detail })
    return detail
  } catch (error) {
    const shot = resolve(outDir, `fail-${name}-${Date.now()}.png`)
    await page.screenshot({ path: shot, fullPage: false }).catch(() => {})
    report.steps.push({
      name,
      ok: false,
      ms: Date.now() - t0,
      error: String(error?.message || error),
      screenshot: shot,
    })
    throw error
  }
}

const browser = await chromium.launch({ headless: !headed })
const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
const page = await context.newPage()

page.on('console', entry => {
  if (entry.type() !== 'error') return
  const url = entry.location()?.url ?? ''
  // Vite 的 ?t= 是 HMR 时间戳，同样的错误会重复刷屏。
  if (url.includes('?t=')) return
  const text = entry.text().slice(0, 300)
  if (!report.consoleErrors.includes(text)) report.consoleErrors.push(text)
})

try {
  await step(page, 'open-session', async () => {
    // 先落在同源空白页写入凭据，再进目标路由。
    //
    // 不用 `addInitScript`：它在每次导航时执行，但 store 可能在注入完成前
    // 就已经读到空 localStorage，表现为「明明写了还是 401」。
    await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 60000 })

    if (password) {
      await page.evaluate(
        ([user, pass]) => {
          // 只给 local 补认证，不能覆盖整个列表：
          // 会话 key 里带的 `aiagent:inst_xxx` 必须能在 serverStore 里找到对应
          // 服务器，否则 baseUrl 与认证会串到 local 上，所有 RPC 一律 401。
          const raw = localStorage.getItem('opencode-servers')
          let servers = []
          try {
            servers = raw ? JSON.parse(raw) : []
          } catch {
            servers = []
          }
          if (!Array.isArray(servers)) servers = []
          const index = servers.findIndex(s => s.id === 'local')
          const next = {
            id: 'local',
            name: 'Local',
            url: 'http://127.0.0.1:4096',
            isDefault: true,
            auth: { username: user, password: pass },
          }
          if (index >= 0) servers[index] = { ...servers[index], auth: next.auth }
          else servers.unshift(next)
          localStorage.setItem('opencode-servers', JSON.stringify(servers))
          // 活动服务器保持会话所在的那个；只有完全没有时才退回 local。
          const active = localStorage.getItem('opencode-active-server') || sessionStorage.getItem('opencode-active-server')
          if (!active) localStorage.setItem('opencode-active-server', 'local')
        },
        [username, password],
      )
    }

    const hash = sessionKey
      ? `#/session/${encodeURIComponent(sessionKey)}?dir=${encodeURIComponent(sessionDir)}`
      : ''
    if (hash) {
      // hash 变化不会重新加载文档，store 仍持着「无认证」的旧快照，
      // 所以先 reload 让初始化重新读一次 localStorage。
      await page.goto(`${baseUrl}/${hash}`, { waitUntil: 'load', timeout: 60000 })
      await page.reload({ waitUntil: 'load', timeout: 60000 })
    }
    await page.waitForTimeout(3000)
    return {
      url: page.url(),
      title: await page.title(),
      storedServers: await page.evaluate(() => {
        const raw = localStorage.getItem('opencode-servers')
        if (!raw) return null
        try {
          return JSON.parse(raw).map(s => ({ id: s.id, hasAuth: !!s.auth }))
        } catch {
          return 'unparseable'
        }
      }),
    }
  })

  await step(page, 'dismiss-dialogs', async () => {
    const dismissed = []
    for (const label of ['忽略', '关闭']) {
      const btn = page.getByRole('button', { name: label, exact: true }).first()
      if (await btn.isVisible().catch(() => false)) {
        await btn.click().catch(() => {})
        dismissed.push(label)
      }
    }
    return dismissed
  })

  await step(page, 'open-timeline', async () => {
    const opened = await page.evaluate(() => {
      const api = window.__occDebug
      if (!api) return 'no-debug-api'
      api.openTimeline()
      return 'called'
    })
    if (opened === 'no-debug-api') {
      // 生产构建没有调试入口时，退回点空态里的「时间线」卡片。
      const card = page.getByRole('button', { name: '时间线' }).first()
      if (await card.isVisible().catch(() => false)) await card.click()
    }
    await waitFor(page, () => !!document.querySelector('[data-timeline-panel]'), {
      label: '时间线面板出现',
      probe: () => ({
        tabs: [...document.querySelectorAll('[role=tab]')].map(t => t.textContent?.trim()),
      }),
    })
    return opened
  })

  await step(page, 'panel-structure', async () => {
    return page.evaluate(() => {
      const panel = document.querySelector('[data-timeline-panel]')
      const text = sel => panel?.querySelector(sel)?.textContent?.trim() ?? null
      return {
        tablist: [...(panel?.querySelectorAll('[role=tab]') ?? [])].map(t => ({
          text: t.textContent?.trim(),
          selected: t.getAttribute('aria-selected'),
        })),
        progress: text('[data-timeline-overall-percent]'),
        leaves: text('[data-timeline-leaves]'),
        treeChips: [...(panel?.querySelectorAll('[data-timeline-tree]') ?? [])].map(t => t.textContent?.trim()),
        rows: panel?.querySelectorAll('li').length ?? 0,
      }
    })
  })

  await step(page, 'switch-reports', async () => {
    const tab = page.locator('[role=tab]').filter({ hasText: '报告' }).last()
    await tab.click()
    await waitFor(page, () => !!document.querySelector('[data-timeline-axis]'), {
      label: '报告时间轴出现',
    })
    return page.evaluate(() => {
      const axis = document.querySelector('[data-timeline-axis]')
      return {
        hasAxis: !!axis,
        ticks: axis?.querySelectorAll('[data-timeline-tick]').length ?? 0,
        zoomLabel: axis?.querySelector('[data-timeline-zoom]')?.textContent?.trim() ?? null,
      }
    })
  })

  await step(page, 'switch-tasks', async () => {
    const tab = page.locator('[role=tab]').filter({ hasText: '任务树' }).last()
    await tab.click()
    await waitFor(page, () => !document.querySelector('[data-timeline-axis]'), { label: '回到任务树' })
    return true
  })

  await step(page, 'open-detail', async () => {
    // 点一个叶子行：分组行点标题也会打开详情，但它的折叠按钮在同一行上，
    // 用 `:not([aria-expanded])` 把「有子任务的组」排除掉更稳。
    const row = page.locator('li:not(:has([aria-expanded])) [data-row-main]').first()
    if ((await row.count()) === 0) {
      const fallback = page.locator('[data-row-main]').first()
      await fallback.click()
    } else {
      await row.click()
    }
    await waitFor(page, () => !!document.querySelector('[data-timeline-detail]'), {
      label: '详情页出现',
      probe: () => ({
        rows: document.querySelectorAll('[data-row-main]').length,
        detail: !!document.querySelector('[data-timeline-detail]'),
      }),
    })
    return page.evaluate(() => {
      const detail = document.querySelector('[data-timeline-detail]')
      return {
        title: detail?.querySelector('[data-detail-title]')?.textContent?.trim() ?? null,
        stats: [...(detail?.querySelectorAll('[data-detail-stat]') ?? [])].map(s => s.textContent?.trim()),
        hasDiscussion: !!detail?.querySelector('[data-detail-discussion]'),
        hasRevisions: !!detail?.querySelector('[data-detail-revisions]'),
        hasFooter: !!detail?.querySelector('[data-detail-footer]'),
      }
    })
  })

  await step(page, 'back-to-list', async () => {
    await page.locator('[data-detail-back]').first().click()
    await waitFor(page, () => !document.querySelector('[data-timeline-detail]'), { label: '返回列表' })
    return true
  })

  await step(page, 'screenshot', async () => {
    const shot = resolve(outDir, `timeline-${Date.now()}.png`)
    await page.screenshot({ path: shot, fullPage: false })
    return shot
  })

  report.ok = report.steps.every(s => s.ok)
} catch (error) {
  report.failure = String(error?.message || error)
} finally {
  report.ms = Date.now() - started
  await browser.close()
  const file = resolve(outDir, `report-${Date.now()}.json`)
  writeFileSync(file, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  console.log(`\n报告：${file}`)
}
