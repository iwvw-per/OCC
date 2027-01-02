import { spawn } from 'node:child_process'
import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const env = { ...process.env }
const argv = process.argv.slice(2)

if (argv.includes('--help') || argv.includes('-h')) {
  console.log(`Usage: npm run validate:changed [-- --base <ref>]

只校验本次变更相关的代码：
  1. 增量 typecheck + ESLint 缓存检查
  2. 仅运行与变更文件相关的 Vitest 用例（vitest related）
  3. 插件文件有变更时运行插件测试与加载检查
  4. 生产构建检查

--base <ref>  比较基准，默认 HEAD（当前未提交变更）。可传 origin/main 比较整条分支。
若变更涉及全局配置（vitest/vite/tsconfig/package/setup），会自动回退到全量单测。`)
  process.exit(0)
}

function getBaseArg() {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--base') return argv[i + 1]
    if (arg.startsWith('--base=')) return arg.slice('--base='.length)
  }
  return 'HEAD'
}

const base = getBaseArg()
const isWin = process.platform === 'win32'
const vitestBin = resolve(rootDir, 'node_modules/vitest/vitest.mjs')
const timelineDir = resolve(rootDir, 'plugins/timeline')

function formatDuration(ms) {
  return ms >= 10_000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`
}

function git(args) {
  return execFileSync('git', args, { cwd: rootDir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function readChangedFiles() {
  const tracked = git(['diff', '--name-only', '--diff-filter=ACMR', '-z', base])
    .split('\0')
    .map(file => file.trim())
    .filter(Boolean)
  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z'])
    .split('\0')
    .map(file => file.trim())
    .filter(Boolean)
  return [...new Set([...tracked, ...untracked])].map(file => file.replace(/\\/g, '/'))
}

function runStep(command, { capture = false, cwd = rootDir } = {}) {
  const [cmd, args] = command
  return new Promise((resolvePromise, rejectPromise) => {
    const startedAt = Date.now()
    const useShell = cmd === 'npm' && isWin
    const child = spawn(cmd, args, {
      cwd,
      env,
      shell: useShell,
      windowsHide: true,
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    })
    let stdout = ''
    let stderr = ''
    if (capture) {
      child.stdout?.on('data', chunk => {
        stdout += chunk
      })
      child.stderr?.on('data', chunk => {
        stderr += chunk
      })
    }
    child.on('error', rejectPromise)
    child.on('close', code => {
      resolvePromise({ code: code ?? 1, stdout, stderr, ms: Date.now() - startedAt })
    })
  })
}

function printCaptured(result) {
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
}

function isCodeFile(file) {
  return /\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(file)
}

function isStyleFile(file) {
  return /\.(?:css|scss|sass|less)$/.test(file)
}

const GLOBAL_CONFIG_FILES = new Set([
  'package.json',
  'package-lock.json',
  'vite.config.ts',
  'vitest.config.ts',
  'tsconfig.json',
  'tsconfig.app.json',
  'tsconfig.node.json',
  'eslint.config.js',
  'src/test/setup.ts',
])

let changedFiles
try {
  changedFiles = readChangedFiles()
} catch (error) {
  console.error(`无法读取 git 变更（base=${base}）：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}

if (changedFiles.length === 0) {
  console.log(`没有检测到变更文件（base=${base}），跳过校验。`)
  process.exit(0)
}

const codeFiles = changedFiles.filter(isCodeFile)
const styleFiles = changedFiles.filter(isStyleFile)
const pluginFiles = codeFiles.filter(file => file.startsWith('plugins/timeline/'))
const appOrScriptFiles = codeFiles.filter(file => !file.startsWith('plugins/timeline/'))
const globalConfigChanged = changedFiles.filter(file => GLOBAL_CONFIG_FILES.has(file))

if (codeFiles.length === 0 && styleFiles.length === 0 && globalConfigChanged.length === 0) {
  console.log('变更仅涉及文档/非代码文件，跳过 typecheck、lint 与单测。')
  process.exit(0)
}

console.log(`变更文件（base=${base}）：${changedFiles.length} 个`)
if (globalConfigChanged.length > 0) {
  console.log(`检测到全局配置变更：${globalConfigChanged.join(', ')}，单测将回退为全量执行。`)
}

const totalStartedAt = Date.now()

// typecheck 与 lint 均为单核任务，并行执行降低等待；缓存已由 package scripts 提供。
const checkResults = await Promise.all([
  runStep(['npm', ['run', 'typecheck']], { capture: true }).then(result => ({ name: 'typecheck', result })),
  runStep(['npm', ['run', 'lint']], { capture: true }).then(result => ({ name: 'lint', result })),
])
for (const { name, result } of checkResults) {
  printCaptured(result)
  console.log(`✓ ${name} (${formatDuration(result.ms)})`)
}
const failedCheck = checkResults.find(({ result }) => result.code !== 0)
if (failedCheck) process.exit(failedCheck.result.code)

if (pluginFiles.length > 0) {
  const pluginTest = await runStep([process.execPath, [vitestBin, 'run']], { cwd: timelineDir })
  console.log(`✓ plugin tests (${formatDuration(pluginTest.ms)})`)
  if (pluginTest.code !== 0) process.exit(pluginTest.code)
  const pluginCheck = await runStep([
    process.execPath,
    [resolve(rootDir, 'scripts/install-timeline-plugin.mjs'), '--check'],
  ])
  console.log(`✓ plugin check (${formatDuration(pluginCheck.ms)})`)
  if (pluginCheck.code !== 0) process.exit(pluginCheck.code)
}

if (globalConfigChanged.length > 0) {
  const fullTest = await runStep(['npm', ['run', 'test:run']])
  console.log(`✓ full tests fallback (${formatDuration(fullTest.ms)})`)
  if (fullTest.code !== 0) process.exit(fullTest.code)
} else if (appOrScriptFiles.length > 0) {
  // related 会沿静态导入图找到引用这些文件的测试；测试文件自身也可作为 filter。
  const relatedTest = await runStep([
    process.execPath,
    [vitestBin, 'related', '--run', '--passWithNoTests', ...appOrScriptFiles],
  ])
  console.log(`✓ related tests (${formatDuration(relatedTest.ms)})`)
  if (relatedTest.code !== 0) process.exit(relatedTest.code)
} else if (styleFiles.length > 0) {
  console.log('变更仅涉及样式文件，跳过单测但继续执行构建。')
} else {
  console.log('变更仅涉及插件文件，跳过应用单测。')
}

const buildResult = await runStep(['node', [resolve(rootDir, 'node_modules/vite/bin/vite.js'), 'build']], {
  capture: true,
})
printCaptured(buildResult)
console.log(`✓ vite build (${formatDuration(buildResult.ms)})`)
if (buildResult.code !== 0) process.exit(buildResult.code)

console.log(`✓ validate:changed passed in ${formatDuration(Date.now() - totalStartedAt)}`)
