// ============================================
// mcode-timeline-hook 状态文件工具（纯 ESM）
// ============================================
//
// PostToolUse 是高频轻量路径，不能加载 TS 核心；这里只用 node 内置模块，
// 供 hook 的 UserPromptSubmit / PostToolUse 共用：
//   1. writeJsonAtomic：临时文件 + rename 重试（Windows 并发/杀软下 rename 常见
//      EPERM/EBUSY），失败时一定清理临时文件，不再留下 .tmp 垃圾；
//   2. withFileLock / updateJsonFile：基于锁文件的跨进程串行化，锁住「读 → 改 → 写」
//      全过程，避免并发工具调用丢失 steps / lastSummary / promptInjected 更新；
//   3. cleanupStaleTempFiles：清理进程死亡或超时遗留的 .tmp。

import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

const DEFAULT_RENAME_RETRIES = 5
const DEFAULT_RENAME_DELAY_MS = 25
const DEFAULT_LOCK_TIMEOUT_MS = 2000
const DEFAULT_LOCK_STALE_MS = 10_000
const DEFAULT_TMP_MAX_AGE_MS = 5 * 60_000

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'EEXIST'])

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** 进程是否仍存活：EPERM 表示存在但无权限发信号，按存活处理。 */
export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  if (pid === process.pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

export function tempFilePath(filePath, pid = process.pid) {
  return `${filePath}.${pid}.${randomUUID()}.tmp`
}

/** 原子写 JSON；rename 冲突时重试，最终失败也会删除临时文件。 */
export async function writeJsonAtomic(filePath, value, options = {}) {
  const retries = options.retries ?? DEFAULT_RENAME_RETRIES
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RENAME_DELAY_MS
  const renameImpl = options.renameImpl ?? rename
  const unlinkImpl = options.unlinkImpl ?? unlink
  const content = `${JSON.stringify(value, null, 2)}\n`
  await mkdir(path.dirname(filePath), { recursive: true })
  const tmp = tempFilePath(filePath, options.pid ?? process.pid)
  try {
    await writeFile(tmp, content, { encoding: 'utf8', mode: 0o600 })
  } catch (error) {
    await unlinkImpl(tmp).catch(() => {})
    throw error
  }
  let lastError
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      await renameImpl(tmp, filePath)
      return
    } catch (error) {
      lastError = error
      if (!RETRYABLE_RENAME_CODES.has(error?.code)) break
      if (attempt < retries) await sleep(retryDelayMs * (attempt + 1))
    }
  }
  await unlinkImpl(tmp).catch(() => {})
  throw lastError
}

async function readLockOwner(lockPath) {
  try {
    const text = await readFile(lockPath, 'utf8')
    const parsed = JSON.parse(text)
    return { pid: Number(parsed?.pid), at: Number(parsed?.at) }
  } catch {
    return null
  }
}

async function isLockStale(lockPath, staleMs) {
  try {
    const info = await stat(lockPath)
    if (Date.now() - info.mtimeMs > staleMs) return true
  } catch {
    return false
  }
  const owner = await readLockOwner(lockPath)
  if (owner && Number.isInteger(owner.pid) && owner.pid > 0 && !isPidAlive(owner.pid)) return true
  return false
}

/**
 * 跨进程锁：锁文件用 open('wx') 原子创建。
 *
 * 死进程/超时遗留的锁先 rename 到唯一名字抢占再删除，避免多个等待者同时
 * unlink 时误删新持有者刚创建的锁（ABA）。
 */
export async function withFileLock(targetPath, run, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS
  const staleMs = options.staleMs ?? DEFAULT_LOCK_STALE_MS
  const lockPath = `${targetPath}.lock`
  const deadline = Date.now() + timeoutMs
  await mkdir(path.dirname(lockPath), { recursive: true })

  let acquired = false
  while (!acquired) {
    let handle
    try {
      handle = await open(lockPath, 'wx', 0o600)
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      if (await isLockStale(lockPath, staleMs)) {
        const stalePath = `${lockPath}.stale.${process.pid}.${randomUUID()}`
        try {
          await rename(lockPath, stalePath)
          await unlink(stalePath).catch(() => {})
        } catch {
          // 别的等待者已经抢走/释放了这把旧锁，直接重试获取
        }
        continue
      }
      if (Date.now() >= deadline) {
        const lockError = new Error(`timed out acquiring lock: ${path.basename(lockPath)}`)
        lockError.code = 'ELOCKTIMEOUT'
        throw lockError
      }
      await sleep(10 + Math.floor(Math.random() * 20))
      continue
    }
    try {
      await handle.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }))
      await handle.close()
      acquired = true
    } catch (error) {
      await handle.close().catch(() => {})
      await unlink(lockPath).catch(() => {})
      throw error
    }
  }

  try {
    return await run()
  } finally {
    await unlink(lockPath).catch(() => {})
  }
}

export async function readJsonFile(filePath, fallback = {}) {
  try {
    const text = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback
  } catch {
    return fallback
  }
}

/** 加锁的「读 → 改 → 原子写」，mutate 返回下一份状态。 */
export async function updateJsonFile(filePath, fallback, mutate, options = {}) {
  return withFileLock(
    filePath,
    async () => {
      const current = await readJsonFile(filePath, { ...fallback })
      const next = await mutate(current)
      await writeJsonAtomic(filePath, next, options)
      return next
    },
    options,
  )
}

/**
 * 清理残留 .tmp：进程已消失的立即清；仍存活的按文件年龄兜底
 * （正常写入的临时文件只存活毫秒级，超过 maxAgeMs 一定不是活跃写入）。
 */
export async function cleanupStaleTempFiles(directory, options = {}) {
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_TMP_MAX_AGE_MS
  const now = options.now ?? Date.now()
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return 0
  }
  let removed = 0
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.tmp')) continue
    const filePath = path.join(directory, entry.name)
    const match = /\.(\d+)\.[A-Za-z0-9-]+\.tmp$/.exec(entry.name)
    const pid = match ? Number(match[1]) : NaN
    let ageMs = 0
    try {
      const info = await stat(filePath)
      ageMs = now - info.mtimeMs
    } catch {
      continue
    }
    const stale = ageMs > maxAgeMs || (Number.isInteger(pid) && pid > 0 && !isPidAlive(pid))
    if (!stale) continue
    try {
      await unlink(filePath)
      removed += 1
    } catch {
      // 另一个清理者/写入者已处理该文件
    }
  }
  return removed
}
