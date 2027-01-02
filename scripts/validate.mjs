import { spawn } from 'node:child_process'
import { availableParallelism, constants, setPriority } from 'node:os'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const env = { ...process.env }
const cliArgs = new Set(process.argv.slice(2))
const showHelp = cliArgs.has('--help') || cliArgs.has('-h')

if (showHelp) {
  console.log(`Usage: npm run validate [-- --serial] [-- --low-resource]

  --serial        按顺序执行所有步骤（峰值资源更低）
  --low-resource  串行执行并把 Vitest 本地 worker 降到 2（日常改代码时推荐）`)
  process.exit(0)
}

const lowResource = cliArgs.has('--low-resource') || env.OCC_VALIDATE_LOW_RESOURCE === '1'
const serial = cliArgs.has('--serial') || lowResource || env.OCC_VALIDATE_SERIAL === '1'

if (!env.CI) {
  try {
    setPriority(constants.priority.PRIORITY_BELOW_NORMAL)
  } catch {
    // 某些受限环境不支持调整进程优先级，忽略即可
  }

  if (!env.RAYON_NUM_THREADS) {
    env.RAYON_NUM_THREADS = String(Math.max(2, Math.min(4, Math.floor(availableParallelism() / 4))))
  }
  if (lowResource && !env.VITEST_MAX_WORKERS) {
    env.VITEST_MAX_WORKERS = '2'
  }
}

const isWin = process.platform === 'win32'
const vitestBin = resolve(rootDir, 'node_modules/vitest/vitest.mjs')
const timelineDir = resolve(rootDir, 'plugins/timeline')

function formatDuration(ms) {
  return ms >= 10_000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`
}

function runStep([cmd, args, cwd], { capture = false } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const startedAt = Date.now()
    const child = spawn(cmd, args, {
      cwd: cwd ?? rootDir,
      env,
      shell: isWin,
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

const initialSteps = [
  {
    name: 'typecheck',
    command: ['npm', ['run', 'typecheck']],
  },
  {
    name: 'lint',
    command: ['npm', ['run', 'lint']],
  },
  {
    // 插件有自己的 vitest 配置与用例;不跑这一步,插件改坏了要到运行时
    // 才发现——宿主会静默跳过整个插件,表现为 RPC 一律 400。
    name: 'plugin tests',
    command: ['node', [vitestBin, 'run'], timelineDir],
  },
  {
    // 真正 import 一次插件模块:一个多余的括号就能让宿主放弃加载。
    name: 'plugin check',
    command: ['node', [resolve(rootDir, 'scripts/install-timeline-plugin.mjs'), '--check']],
  },
]

const totalStartedAt = Date.now()

if (serial) {
  for (const step of initialSteps) {
    const result = await runStep(step.command)
    console.log(`✓ ${step.name} (${formatDuration(result.ms)})`)
    if (result.code !== 0) process.exit(result.code)
  }
} else {
  // 类型检查与 ESLint 都是单核任务，并行跑可把冷启动约 160s 压到约 100s；
  // Vitest 仍放在后面单独跑，避免 4 个 jsdom worker 再叠加额外峰值。
  const results = await Promise.all(
    initialSteps.map(async step => ({ step, result: await runStep(step.command, { capture: true }) })),
  )
  for (const { step, result } of results) {
    printCaptured(result)
    console.log(`✓ ${step.name} (${formatDuration(result.ms)})`)
  }
  const failed = results.find(({ result }) => result.code !== 0)
  if (failed) process.exit(failed.result.code)
}

const testResult = await runStep(['npm', ['run', 'test:run']])
console.log(`✓ unit/dom tests (${formatDuration(testResult.ms)})`)
if (testResult.code !== 0) process.exit(testResult.code)

// typecheck 已在前面完成，此处直接运行 vite build 避免重复类型检查
const buildResult = await runStep(['npx', ['vite', 'build']])
console.log(`✓ vite build (${formatDuration(buildResult.ms)})`)
if (buildResult.code !== 0) process.exit(buildResult.code)

console.log(`✓ validate passed in ${formatDuration(Date.now() - totalStartedAt)}`)
