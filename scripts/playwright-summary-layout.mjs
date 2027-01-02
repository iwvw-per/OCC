import { chromium } from 'playwright'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const outDir = resolve(scriptDir, '..', '.playwright-cli', 'summary-layout')
const baseUrl = process.argv[2] || process.env.SUMMARY_LAYOUT_URL || 'http://127.0.0.1:5173/scripts/fixtures/summary-layout-harness.html'

mkdirSync(outDir, { recursive: true })

const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 900, height: 420 }, deviceScaleFactor: 2 })

const waitForServer = async () => {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await page.goto(baseUrl, { waitUntil: 'load', timeout: 10000 })
      if (response && response.ok()) return
    } catch {
      // dev server still starting
    }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error(`dev server not reachable: ${baseUrl}`)
}

let report
try {
  await waitForServer()
  await page.waitForSelector('[data-harness-row]', { timeout: 20000 })
  await page.waitForTimeout(300)

  report = await page.evaluate(() => {
    const centerY = rect => rect.top + rect.height / 2
    return [...document.querySelectorAll('[data-harness-row]')].map(row => {
      const rowRect = row.getBoundingClientRect()
      const rowCenter = centerY(rowRect)
      const items = []
      const push = (el, kind) => {
        const rect = el.getBoundingClientRect()
        items.push({
          kind,
          text: (el.textContent || '').trim(),
          left: rect.left,
          right: rect.right,
          width: rect.width,
          height: rect.height,
          centerY: centerY(rect),
          centerOffset: Number((centerY(rect) - rowCenter).toFixed(2)),
        })
      }
      for (const el of row.querySelectorAll('[data-summary-icon]')) {
        const svg = el.querySelector('svg')
        const rect = (svg || el).getBoundingClientRect()
        items.push({
          kind: 'icon',
          text: (el.textContent || '').trim(),
          left: rect.left,
          right: rect.right,
          width: rect.width,
          height: rect.height,
          centerY: centerY(rect),
          centerOffset: Number((centerY(rect) - rowCenter).toFixed(2)),
        })
      }
      for (const el of row.querySelectorAll('[data-summary-label]')) push(el, 'label')
      for (const el of row.querySelectorAll('[data-rolling-number]')) {
        if (el.closest('[data-harness-diff]')) continue
        const rect = el.getBoundingClientRect()
        items.push({
          kind: 'number',
          text: (el.textContent || '').trim(),
          left: rect.left,
          right: rect.right,
          width: rect.width,
          height: rect.height,
          centerY: centerY(rect),
          centerOffset: Number((centerY(rect) - rowCenter).toFixed(2)),
        })
      }
      const diff = row.querySelector('[data-harness-diff]')
      if (diff) {
        for (const el of diff.querySelectorAll(':scope > span')) {
          const rect = el.getBoundingClientRect()
          items.push({
            kind: 'diff',
            text: (el.textContent || '').trim(),
            left: rect.left,
            right: rect.right,
            width: rect.width,
            height: rect.height,
            centerY: centerY(rect),
            centerOffset: Number((centerY(rect) - rowCenter).toFixed(2)),
          })
        }
      }
      items.sort((a, b) => a.left - b.left)
      // 数字现在内联在 label 文本流里，与 label 的包围盒重叠是正常的；
      // 间距只按结构项（icon/label/diff）计算，数字仅参与垂直居中的量测。
      const layoutItems = items.filter(item => item.kind !== 'number')
      const gaps = []
      for (let i = 1; i < layoutItems.length; i += 1) {
        const prev = layoutItems[i - 1]
        const next = layoutItems[i]
        gaps.push({ from: prev.kind, to: next.kind, gap: Number((next.left - prev.right).toFixed(2)) })
      }
      return {
        id: row.getAttribute('data-harness-row'),
        rowCenter: Number(rowCenter.toFixed(2)),
        maxCenterOffset: Number(Math.max(...items.map(item => Math.abs(item.centerOffset))).toFixed(2)),
        minGap: gaps.length ? Math.min(...gaps.map(g => g.gap)) : null,
        items,
        gaps,
      }
    })
  })

  const failures = []
  for (const row of report) {
    if (row.maxCenterOffset > 1) failures.push(`${row.id}: center offset ${row.maxCenterOffset}px > 1px`)
    if (row.minGap == null || row.minGap <= 0) failures.push(`${row.id}: overlapping items (min gap ${row.minGap})`)
    for (const item of row.items) {
      if (item.kind === 'icon' && (Math.abs(item.width - 14) > 0.5 || Math.abs(item.height - 14) > 0.5)) {
        failures.push(`${row.id}: icon size ${item.width}x${item.height} != 14x14`)
      }
    }
  }
  report.failures = failures

  const shot = resolve(outDir, 'summary-layout.png')
  await page.screenshot({ path: shot, fullPage: true })
  report.screenshot = shot
  report.ok = failures.length === 0

  console.log(JSON.stringify(report, null, 2))
  if (!report.ok) process.exitCode = 1
} finally {
  await browser.close()
}
