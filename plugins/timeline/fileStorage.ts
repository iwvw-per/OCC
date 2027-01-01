// ============================================
// timeline 文件存储（mcode 宿主用）
// ============================================
//
// mcode 没有 OpenCode 的 `ctx.storage`，因此用 mcode dataDir 下的文件承载
// 同一套存储键：
//   `timeline/config`            -> `${root}/config.json`
//   `timeline/session:<id>`      -> `${root}/sessions/<encoded>.json`
//
// 写入使用「临时文件 + rename 重试」保证原子性；失败时清理临时文件，并定期
// 清理死进程/超龄残留 .tmp。每会话串行锁由 `withSessionLock` 在进程内提供；
// bridge / MCP / hooks 分属不同进程时仍以原子替换兜底（最后写入者胜出）。

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { CONFIG_STORAGE_KEY, KEY_PREFIX } from './storage.ts'
import type { StorageLike } from './storage.ts'

const SESSIONS_DIR = 'sessions'
const MISC_DIR = 'misc'
const RENAME_RETRIES = 5
const RENAME_DELAY_MS = 25
const TMP_MAX_AGE_MS = 10 * 60_000
const CLEANUP_INTERVAL_MS = 60_000
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'EEXIST'])

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  if (pid === process.pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: string } | null)?.code === 'EPERM'
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
  let lastError: unknown
  for (let attempt = 0; attempt <= RENAME_RETRIES; attempt += 1) {
    try {
      await rename(tmp, file)
      return
    } catch (error) {
      lastError = error
      const code = (error as { code?: string } | null)?.code ?? ''
      if (!RETRYABLE_RENAME_CODES.has(code)) break
      if (attempt < RENAME_RETRIES) await sleep(RENAME_DELAY_MS * (attempt + 1))
    }
  }
  await rm(tmp, { force: true }).catch(() => {})
  throw lastError
}

/** 清理目录（含子目录）中进程已死或超过 maxAge 的残留临时文件。 */
export async function cleanupStaleTimelineTemps(root: string, maxAgeMs = TMP_MAX_AGE_MS): Promise<number> {
  const now = Date.now()
  let removed = 0
  const visit = async (directory: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        await visit(full)
        continue
      }
      if (!entry.name.endsWith('.tmp')) continue
      const match = /\.(\d+)\.[A-Za-z0-9-]+\.tmp$/.exec(entry.name)
      const pid = match ? Number(match[1]) : NaN
      let ageMs = 0
      try {
        ageMs = now - (await stat(full)).mtimeMs
      } catch {
        continue
      }
      if (ageMs <= maxAgeMs && !(Number.isInteger(pid) && pid > 0 && !pidAlive(pid))) continue
      try {
        await rm(full, { force: true })
        removed += 1
      } catch {
        // 已被其它清理者处理
      }
    }
  }
  await visit(root)
  return removed
}

/** 把存储键映射到文件名；会话 ID 经 encodeURIComponent 防路径穿越。 */
function fileFor(root: string, key: string): string {
  if (key === CONFIG_STORAGE_KEY) return path.join(root, 'config.json')
  if (key.startsWith(KEY_PREFIX)) {
    const sessionID = key.slice(KEY_PREFIX.length)
    return path.join(root, SESSIONS_DIR, `${encodeURIComponent(sessionID)}.json`)
  }
  return path.join(root, MISC_DIR, `${encodeURIComponent(key)}.json`)
}

export function createFileStorage(root: string): StorageLike {
  let lastCleanupAt = 0
  const maybeCleanup = (): void => {
    const now = Date.now()
    if (now - lastCleanupAt < CLEANUP_INTERVAL_MS) return
    lastCleanupAt = now
    void cleanupStaleTimelineTemps(root).catch(() => 0)
  }
  return {
    async get(key: string): Promise<unknown> {
      const file = fileFor(root, key)
      try {
        const text = await readFile(file, 'utf8')
        return JSON.parse(text) as unknown
      } catch (error) {
        if (error && typeof error === 'object' && (error as { code?: string }).code === 'ENOENT') {
          return undefined
        }
        throw error
      }
    },
    async set(key: string, value: unknown): Promise<void> {
      maybeCleanup()
      await writeJsonAtomic(fileFor(root, key), value)
    },
    async remove(key: string): Promise<void> {
      await rm(fileFor(root, key), { force: true })
    },
  }
}

export function timelineRoot(dataDir: string): string {
  return path.join(dataDir, 'timeline')
}

/** 每个 Instance 保留一份 storage，避免重复构造。 */
const cache = new Map<string, StorageLike>()

export function fileStorageForDataDir(dataDir: string): StorageLike {
  const root = timelineRoot(dataDir)
  let storage = cache.get(root)
  if (!storage) {
    storage = createFileStorage(root)
    cache.set(root, storage)
  }
  return storage
}
