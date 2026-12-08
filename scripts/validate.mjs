import { spawnSync } from 'node:child_process'
import { availableParallelism, constants, setPriority } from 'node:os'
import process from 'node:process'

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
  // step 1 已完成 tsc -b，此处直接运行 vite build 避免重复类型检查
  ['npx', ['vite', 'build']],
]

for (const [cmd, args] of steps) {
  const result = spawnSync(cmd, args, {
    stdio: 'inherit',
    env,
    shell: isWin,
  })
  if (result.error) {
    console.error(result.error)
    process.exit(1)
  }
  if ((result.status ?? 1) !== 0) {
    process.exit(result.status ?? 1)
  }
}
