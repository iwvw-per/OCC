import { chromium } from 'playwright'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const outDir = resolve(scriptDir, '..', '.playwright-cli', 'occ-e2e')

const baseUrl = process.argv[2] || process.env.OCC_URL || 'http://127.0.0.1:5176/'
const message = process.argv[3] || '结构化调试冒烟测试'

mkdirSync(outDir, { recursive: true })

const report = {
  baseUrl,
  steps: [],
  consoleErrors: [],
  testIds: {},
  ok: false,
}

const started = Date.now()

const browser = await chromium.launch({ headless: true })
const context = await browser.newContext()
const page = await context.newPage()

page.on('console', entry => {
  if (entry.type() !== 'error') return
  const text = entry.text().slice(0, 300)
  if (entry.location()?.url?.includes('?t=')) return
  report.consoleErrors.push(text)
})

const step = async (name, fn) => {
  const t0 = Date.now()
  try {
    const detail = await fn()
    report.steps.push({ name, ok: true, ms: Date.now() - t0, detail })
    return detail
  } catch (error) {
    report.steps.push({ name, ok: false, ms: Date.now() - t0, error: String(error?.message || error) })
    throw error
  }
}

try {
  await step('open', async () => {
    await page.goto(baseUrl, { waitUntil: 'load', timeout: 60000 })
    await page.waitForSelector('[data-testid="chat-area"], [data-testid="composer-input"]', { timeout: 30000 })
    return page.title()
  })

  await step('enumerate-testids', async () => {
    report.testIds = await page.evaluate(() => {
      const counts = {}
      for (const el of document.querySelectorAll('[data-testid]')) {
        const id = el.getAttribute('data-testid')
        counts[id] = (counts[id] || 0) + 1
      }
      return counts
    })
    return report.testIds
  })

  await step('composer-input', async () => {
    const input = page.getByTestId('composer-input')
    await input.waitFor({ state: 'visible', timeout: 20000 })
    await input.fill(message)
    const text = await input.inputValue()
    if (text !== message) throw new Error(`输入未生效: ${text}`)
    return text
  })

  await step('composer-send', async () => {
    const send = page.getByTestId('composer-send')
    await send.waitFor({ state: 'visible', timeout: 20000 })
    const state = await send.evaluate(el => ({
      disabled: el.disabled,
      mode: el.getAttribute('data-mode'),
      label: el.getAttribute('aria-label'),
    }))
    if (state.disabled) throw new Error('发送键保持 disabled，文本可能未进入输入框')
    return state
  })

  await step('clear-input', async () => {
    const input = page.getByTestId('composer-input')
    await input.fill('')
    return await input.inputValue()
  })

  await step('settings-open-close', async () => {
    await page.getByRole('button', { name: /打开设置/ }).first().click()
    const dialog = page.getByRole('dialog', { name: /设置/ })
    await dialog.waitFor({ state: 'visible', timeout: 20000 })
    const tabs = await page.locator('[data-testid^="settings-tab-"]').count()
    await page.getByRole('button', { name: /关闭设置/ }).first().click()
    await dialog.waitFor({ state: 'hidden', timeout: 20000 })
    return { tabs }
  })

  await step('message-anchors', async () => {
    const rows = await page.locator('[data-testid="message-row"]').count()
    const timelineRows = await page.locator('[data-testid="timeline-row"]').count()
    const sessionRows = await page.locator('[data-testid="session-row"]').count()
    const ids = await page.locator('[data-testid="message-row"]').evaluateAll(els =>
      els.slice(0, 10).map(el => el.getAttribute('data-message-id')),
    )
    return { rows, timelineRows, sessionRows, ids }
  })

  report.ok = report.steps.every(s => s.ok)
} catch (error) {
  report.failure = String(error?.message || error)
} finally {
  const shot = resolve(outDir, `smoke-${Date.now()}.png`)
  await page.screenshot({ path: shot, fullPage: false }).catch(() => {})
  report.screenshot = shot
  report.consoleErrors = [...new Set(report.consoleErrors)]
  report.elapsedMs = Date.now() - started
  await browser.close()
}

console.log(JSON.stringify(report, null, 2))
process.exitCode = report.ok ? 0 : 1
