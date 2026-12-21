import { spawnSync } from 'node:child_process'
import { availableParallelism, constants, setPriority } from 'node:os'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const env = { ...process.env }

if (!env.CI) {
  try {
    setPriority(constants.priority.PRIORITY_BELOW_NORMAL)
  } catch {
    // 某些受限环境不支持调整进程优先级，忽略即可
  }

  if (!env.RAYON_NUM_THREADS) {
    env.RAYON_NUM_THREADS = String(Math.max(2, Math.min(4, Math.floor(availableParallelism() / 4))))
  }
}

const isWin = process.platform === 'win32'
const steps = [
  ['npm', ['run', 'typecheck']],
  ['npm', ['run', 'lint']],
  ['npm', ['run', 'test:run']],
  // 插件有自己的 vitest 配置与用例;不跑这一步,插件改坏了要到运行时
  // 才发现——宿主会静默跳过整个插件,表现为 RPC 一律 400。
  ['node', [resolve(rootDir, 'node_modules/vitest/vitest.mjs'), 'run'], resolve(rootDir, 'plugins/timeline')],
  // 真正 import 一次插件模块:一个多余的括号就能让宿主放弃加载。
  ['node', [resolve(rootDir, 'scripts/install-timeline-plugin.mjs'), '--check']],
  // step 1 已完成 tsc -b，此处直接运行 vite build 避免重复类型检查
  ['npx', ['vite', 'build']],
]

for (const [cmd, args, cwd] of steps) {
  const result = spawnSync(cmd, args, {
    stdio: 'inherit',
    env,
    shell: isWin,
    ...(cwd ? { cwd } : {}),
  })
  if (result.error) {
    console.error(result.error)
    process.exit(1)
  }
  if ((result.status ?? 1) !== 0) {
    process.exit(result.status ?? 1)
  }
}
