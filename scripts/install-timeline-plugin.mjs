#!/usr/bin/env node

/**
 * install-timeline-plugin.mjs - 把仓库内的 timeline 插件安装到 OpenCode
 *
 * 用法：
 *   node scripts/install-timeline-plugin.mjs                 # 装到本机默认目录
 *   node scripts/install-timeline-plugin.mjs --check         # 只校验能否加载，不写入
 *   node scripts/install-timeline-plugin.mjs --home <dir>    # 指定 OpenCode 配置目录
 *   node scripts/install-timeline-plugin.mjs --dry-run       # 只报告将要做什么
 *
 * 为什么需要它：
 *   插件此前只活在 ~/.config/opencode/plugins/timeline 这一份，改坏了没有
 *   备份、换机器也没有来源。放进仓库后这个脚本负责把它推送到目标机器的
 *   OpenCode 配置目录，并在写入后立即验证模块能否被加载——插件一旦有语法
 *   错误，宿主会静默跳过，表现为 RPC 一律 400 rpc.unavailable，很难从界面
 *   看出根因。
 *
 * 退出码：0 成功；1 校验失败；2 参数或环境问题。
 */

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')
const source = resolve(root, 'plugins/timeline')

const args = process.argv.slice(2)
const has = flag => args.includes(flag)
const valueOf = flag => {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}

if (has('--help') || has('-h')) {
  console.log(
    [
      'Usage: node scripts/install-timeline-plugin.mjs [options]',
      '',
      '  --home <dir>   OpenCode 配置目录（默认 ~/.config/opencode）',
      '  --check        只校验源码能否加载，不写入目标目录',
      '  --dry-run      只打印将要执行的动作',
    ].join('\n'),
  )
  process.exit(0)
}

if (!existsSync(source)) {
  console.error('[timeline-plugin] 源码目录不存在:', source)
  process.exit(2)
}

const home = resolve(valueOf('--home') ?? join(homedir(), '.config', 'opencode'))
const target = join(home, 'plugins', 'timeline')
const dryRun = has('--dry-run')
const checkOnly = has('--check')

/** 需要随插件一起发布的文件：源码与清单，测试与本地依赖不外发。 */
function shipment() {
  return readdirSync(source)
    .filter(name => name !== 'node_modules' && !name.endsWith('.test.ts'))
    .filter(name => statSync(join(source, name)).isFile())
}

/**
 * 校验插件模块能被加载。
 *
 * 只做静态检查不够：一个多余的括号就能让宿主静默跳过整个插件。
 * 这里真正 import 一次，拿到 default 导出的 id 才算通过。
 */
function verifyLoad(dir) {
  const entry = join(dir, 'index.ts')
  if (!existsSync(entry)) return { ok: false, message: '缺少 index.ts' }
  // Windows 上绝对路径必须转成 file:// URL 才能被 ESM 加载。
  const url = pathToFileURL(entry).href
  try {
    const out = execFileSync(
      process.execPath,
      [
        '--experimental-strip-types',
        '--no-warnings',
        '-e',
        `import(${JSON.stringify(url)}).then(m => { if (!m.default?.id) { console.error('NO_ID'); process.exit(3) } console.log('ID:' + m.default.id) }).catch(e => { console.error('ERR:' + e.message); process.exit(4) })`,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 },
    )
    const id = out.match(/ID:(\S+)/)?.[1]
    return id ? { ok: true, id } : { ok: false, message: out.trim() || '未返回插件 id' }
  } catch (error) {
    const stderr = String(error.stderr ?? error.message ?? '').trim()
    return { ok: false, message: stderr.split('\n').slice(0, 4).join(' ') || '加载失败' }
  }
}

const files = shipment()
console.log(`[timeline-plugin] 源: ${source}`)
console.log(`[timeline-plugin] 目标: ${target}`)
console.log(`[timeline-plugin] 文件: ${files.length} 个`)

const local = verifyLoad(source)
if (!local.ok) {
  console.error('[timeline-plugin] 源码加载失败，未写入任何文件:', local.message)
  process.exit(1)
}
console.log(`[timeline-plugin] 源码校验通过: ${local.id}`)

if (checkOnly) {
  console.log('[timeline-plugin] --check 模式，未写入')
  process.exit(0)
}

if (dryRun) {
  console.log('[timeline-plugin] --dry-run：将执行')
  console.log(`  - 清空并重建 ${target}`)
  for (const name of files) console.log(`  - 复制 ${name}`)
  process.exit(0)
}

try {
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  for (const name of files) {
    cpSync(join(source, name), join(target, name))
  }
} catch (error) {
  console.error('[timeline-plugin] 写入失败:', String(error))
  process.exit(2)
}

const installed = verifyLoad(target)
if (!installed.ok) {
  console.error('[timeline-plugin] 安装后加载失败:', installed.message)
  process.exit(1)
}

console.log(`[timeline-plugin] 已安装并通过校验: ${installed.id}`)
console.log('[timeline-plugin] 需要重启 OpenCode 服务才能生效：')
console.log('  Windows: 关闭并重新启动 opencode serve')
console.log('  Linux:   systemctl --user restart <opencode-service>')
