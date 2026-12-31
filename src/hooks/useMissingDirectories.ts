// ============================================
// useExistingDirectories — 已保存项目目录的存在性
// ============================================
//
// 项目目录被迁移/删除后，savedDirectories 里的旧路径仍然保留（这是用户
// 主动保存的列表，不该在磁盘变动时被悄悄删掉）。但侧栏若继续展示一个
// 已经不存在的目录，用户会困惑「迁移后旧项目怎么还在」。
//
// 这里按目录探测存在性，侧栏据此隐藏失效目录（只隐藏，不动存储）：
// 目录重新出现时自动恢复显示，误判也不会造成数据丢失。
// 探测失败（网络抖动、服务器不支持）一律视为存在，避免误隐藏。

import { useCallback, useEffect, useMemo, useState } from 'react'
import { probeDirectory } from '../api'
import { normalizeToForwardSlash } from '../utils'

const EMPTY_MISSING: Set<string> = new Set()

const CACHE_TTL_MS = 60_000

/** 目录 → { exists: true=存在 / false=确认不存在 / null=探测失败 } */
const existenceCache = new Map<string, { exists: boolean | null; checkedAt: number }>()

function cacheKey(serverId: string, directory: string): string {
  return `${serverId}::${normalizeToForwardSlash(directory).toLowerCase()}`
}

function readCached(serverId: string, directory: string): boolean | null | undefined {
  const entry = existenceCache.get(cacheKey(serverId, directory))
  if (!entry) return undefined
  if (Date.now() - entry.checkedAt > CACHE_TTL_MS) return undefined
  return entry.exists
}

/**
 * 返回「确认不存在」的目录集合（规范化后的路径）。
 *
 * 只把明确探测到不存在的目录放进集合：未探测、探测中、探测失败都不在集合里，
 * 调用方据此过滤侧栏项目行即可。
 */
export function useMissingDirectories(directories: string[], serverId?: string): Set<string> {
  const [state, setState] = useState<{ serverId?: string; missing: Set<string> }>({
    serverId,
    missing: new Set(),
  })
  // 主机切换后旧主机的 missing 结果必须立刻丢弃：路径在不同主机上含义不同，
  // 不能拿 A 的「不存在」去隐藏 B 的项目行，也不能继续显示 A 的旧结论。
  const missing = state.serverId === serverId ? state.missing : EMPTY_MISSING
  const setMissing = useCallback(
    (updater: (prev: Set<string>) => Set<string>) => {
      setState(prev => {
        const base = prev.serverId === serverId ? prev.missing : EMPTY_MISSING
        const next = updater(base)
        return next === base ? prev : { serverId, missing: next }
      })
    },
    [serverId],
  )

  const normalized = useMemo(() => {
    const set = new Set<string>()
    for (const directory of directories) {
      const value = normalizeToForwardSlash(directory)
      if (value) set.add(value)
    }
    return Array.from(set).sort()
  }, [directories])
  const key = normalized.join('\u0001')

  useEffect(() => {
    if (!serverId || normalized.length === 0) {
      setMissing(prev => (prev.size === 0 ? prev : new Set()))
      return
    }

    let cancelled = false
    const targets = normalized.filter(directory => readCached(serverId, directory) === undefined)

    // 全部命中缓存：直接用缓存结论，不再发请求。
    const applyFromCache = () => {
      const next = new Set<string>()
      for (const directory of normalized) {
        if (readCached(serverId, directory) === false) next.add(directory)
      }
      return next
    }

    if (targets.length === 0) {
      const next = applyFromCache()
      setMissing(prev => (sameSet(prev, next) ? prev : next))
      return
    }

    void Promise.all(
      targets.map(async directory => {
        const result = await probeDirectory(directory, serverId)
        // 探测失败（unknown）不写缓存：下次进入页面应重试，而不是沿用「未知」
        if (result === 'unknown') return
        existenceCache.set(cacheKey(serverId, directory), {
          exists: result === 'exists',
          checkedAt: Date.now(),
        })
      }),
    ).then(() => {
      if (cancelled) return
      // 只更新本轮探测过的目录：没探测的（含 unknown）保持上一轮结论，
      // 不能因为「缓存里没有」就把它从 missing 集合里抹掉。
      setMissing(prev => {
        const next = new Set(prev)
        let changed = false
        for (const directory of targets) {
          const cached = readCached(serverId, directory)
          if (cached === undefined) continue
          if (cached === false) {
            if (!next.has(directory)) {
              next.add(directory)
              changed = true
            }
          } else if (next.delete(directory)) {
            changed = true
          }
        }
        return changed ? next : prev
      })
    })

    return () => {
      cancelled = true
    }
    // key 覆盖 normalized 的内容变化；serverId 变化需重探。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, serverId, setMissing])

  return missing
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false
  for (const value of a) {
    if (!b.has(value)) return false
  }
  return true
}

/** 测试用：清空存在性缓存。 */
export function clearDirectoryExistenceCache(): void {
  existenceCache.clear()
}
