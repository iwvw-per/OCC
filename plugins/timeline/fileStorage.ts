// ============================================
// timeline 文件存储（mcode 宿主用）
// ============================================
//
// mcode 没有 OpenCode 的 `ctx.storage`，因此用 mcode dataDir 下的文件承载
// 同一套存储键：
//   `timeline/config`            -> `${root}/config.json`
//   `timeline/session:<id>`      -> `${root}/sessions/<encoded>.json`
//
// 写入使用「临时文件 + rename」保证原子性；每会话串行锁由 `withSessionLock`
// 在进程内提供（与 OpenCode 插件同口径）。bridge / MCP 工具 / hooks 属于不同
// 进程时各自持有锁，跨进程并发由原子替换兜底（最后写入者胜出，不会写出半个文件）。

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { CONFIG_STORAGE_KEY, KEY_PREFIX } from './storage.ts'
import type { StorageLike } from './storage.ts'

const SESSIONS_DIR = 'sessions'
const MISC_DIR = 'misc'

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
      const file = fileFor(root, key)
      await mkdir(path.dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
      await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      await rename(tmp, file)
    },
    async remove(key: string): Promise<void> {
      const file = fileFor(root, key)
      await rm(file, { force: true })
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
