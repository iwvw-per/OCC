// ============================================
// mcode config.yaml 运行时配置读写（bridge 本地兜底）
// ============================================
//
// mcode app-server 0.9.4 未暴露 subagent.maxConcurrentPerSession /
// contextManagement.compactionTriggerAt 的 HTTP 路由；这两个值在 mcode 进程内
// 每次准入/压缩判断时动态读取，且 getConfig() 按文件签名热加载，所以 bridge
// 直接原子修改 config.yaml 即可生效，无需重启 app-server。
//
// 这里只做两件事：
//   - 解析这两项的当前值；
//   - 在保留注释与其它字段的前提下原地更新/插入/删除这两项。

import os from 'node:os'
import path from 'node:path'

export const SUBAGENT_DEFAULT_MAX_CONCURRENT = 4

const FIELD_SPECS = {
  subagentMaxConcurrentPerSession: {
    section: 'subagent',
    key: 'maxConcurrentPerSession',
    normalize: normalizeSubagentLimit,
    format: value => String(value),
  },
  compactionTriggerAt: {
    section: 'contextManagement',
    key: 'compactionTriggerAt',
    normalize: normalizeCompactionTrigger,
    format: value => String(value),
  },
}

function normalizeSubagentLimit(value) {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'string' ? Number(value.trim()) : value
  if (typeof num !== 'number' || !Number.isSafeInteger(num) || num <= 0) {
    throw new Error('subagent.maxConcurrentPerSession must be a positive integer')
  }
  return num
}

function normalizeCompactionTrigger(value) {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'string' ? Number(value.trim()) : value
  if (typeof num !== 'number' || !Number.isFinite(num) || num <= 0) {
    throw new Error('contextManagement.compactionTriggerAt must be a ratio in (0, 1] or an integer above 1')
  }
  if (num <= 1) return num
  if (!Number.isSafeInteger(num) || num <= 1) {
    throw new Error('contextManagement.compactionTriggerAt must be a ratio in (0, 1] or an integer above 1')
  }
  return num
}

/** 解析 mcode 数据目录与 config.yaml 路径，规则对齐 @mavis/config。 */
export function resolveMcodeConfigPath(options = {}) {
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const explicitDataDir = String(options.dataDir ?? env.MINIMAX_DATA_DIR ?? env.MAVIS_DATA_DIR ?? '').trim()
  if (explicitDataDir) return path.join(explicitDataDir, 'config.yaml')
  const profile = String(options.profile ?? env.MINIMAX_PROFILE ?? env.PROFILE ?? '').trim()
  const base = profile ? `.minimax-${profile}` : '.minimax'
  return path.join(homeDir, base, 'config.yaml')
}

function stripComment(raw) {
  let quote = ''
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (quote) {
      if (ch === quote && raw[i - 1] !== '\\') quote = ''
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '#' && (i === 0 || /\s/.test(raw[i - 1]))) return raw.slice(0, i)
  }
  return raw
}

function parseScalar(raw) {
  const trimmed = stripComment(raw).trim()
  if (!trimmed) return undefined
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1)
  }
  const num = Number(trimmed)
  return Number.isFinite(num) ? num : trimmed
}

function isTopLevelKey(line, key) {
  return new RegExp(`^${key}\\s*:\\s*(?:#.*)?$`).test(line)
}

function sectionRange(lines, section) {
  const start = lines.findIndex(line => isTopLevelKey(line, section))
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    if (!/^\s/.test(line)) {
      end = i
      break
    }
  }
  return { start, end }
}

function findEntry(lines, spec) {
  const range = sectionRange(lines, spec.section)
  if (!range) return null
  for (let i = range.start + 1; i < range.end; i += 1) {
    const match = new RegExp(`^(\\s+)${spec.key}\\s*:\\s*(.*)$`).exec(lines[i])
    if (match) return { range, index: i, indent: match[1], value: parseScalar(match[2]) }
  }
  return { range, index: -1, indent: '', value: undefined }
}

/** 读取两项运行时配置；缺省时保持 null（表示用 mcode 内置默认）。 */
export function readMcodeRuntimeConfigYaml(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const result = {
    subagentMaxConcurrentPerSession: null,
    compactionTriggerAt: null,
  }
  for (const [field, spec] of Object.entries(FIELD_SPECS)) {
    const entry = findEntry(lines, spec)
    if (entry && entry.value !== undefined && entry.value !== '') {
      try {
        result[field] = spec.normalize(entry.value)
      } catch {
        // 无效值在读取时按未设置处理，等待用户纠正
      }
    }
  }
  return result
}

/**
 * 在保留注释与其它字段的前提下更新 config.yaml 文本。
 * patch 中未出现的字段保持不变；显式 null 会删除对应键。
 */
export function patchMcodeRuntimeConfigYaml(text, patch) {
  const original = String(text ?? '')
  const eol = original.includes('\r\n') ? '\r\n' : '\n'
  const lines = original.length > 0 ? original.split(/\r?\n/) : []
  // 文件末尾通常带换行：split 会留下空尾行，写回时保持该形态。
  let dirty = false

  for (const [field, spec] of Object.entries(FIELD_SPECS)) {
    if (!Object.prototype.hasOwnProperty.call(patch, field)) continue
    const value = spec.normalize(patch[field])
    const entry = findEntry(lines, spec)
    if (value === null) {
      if (entry && entry.index >= 0) {
        lines.splice(entry.index, 1)
        dirty = true
      }
      continue
    }
    const rendered = `${spec.key}: ${spec.format(value)}`
    if (entry && entry.index >= 0) {
      const next = `${entry.indent}${rendered}`
      if (lines[entry.index] !== next) {
        lines[entry.index] = next
        dirty = true
      }
      continue
    }
    if (entry && entry.range) {
      const indent = '  '
      let insertAt = entry.range.end
      while (insertAt > entry.range.start + 1 && !lines[insertAt - 1]?.trim()) insertAt -= 1
      lines.splice(insertAt, 0, `${indent}${rendered}`)
      dirty = true
      continue
    }
    // 整个 section 缺失：追加到末尾（避免紧贴文件末尾空行导致多出空行）
    let insertAt = lines.length
    while (insertAt > 0 && lines[insertAt - 1] === '' && insertAt === lines.length) insertAt -= 1
    const block = [`${spec.section}:`, `  ${rendered}`]
    if (insertAt > 0 && lines[insertAt - 1]?.trim()) block.unshift('')
    lines.splice(insertAt, 0, ...block)
    dirty = true
  }

  if (!dirty) return { text: original, changed: false }
  let next = lines.join(eol)
  if (original.length > 0 && /\r?\n$/.test(original) && !next.endsWith(eol)) next += eol
  if (original.length === 0) next += eol
  return { text: next, changed: true }
}

export function resolveEffectiveSubagentLimit(values) {
  const value = values?.subagentMaxConcurrentPerSession
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : SUBAGENT_DEFAULT_MAX_CONCURRENT
}
