import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  cleanupStaleTempFiles,
  tempFilePath,
  updateJsonFile,
  writeJsonAtomic,
} from './mcode-hook-state.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

let dir
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'mcode-hook-state-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function listNames(directory) {
  return (await readdir(directory)).sort()
}

function runNode(args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: options.cwd ?? ROOT, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => (stdout += chunk))
    child.stderr.on('data', chunk => (stderr += chunk))
    child.on('error', reject)
    child.on('close', code => resolve({ code, stdout, stderr }))
    if (options.stdin !== undefined) child.stdin.end(options.stdin)
    else child.stdin.end()
  })
}

function runHook(event, sessionID, dataDir, extra = {}) {
  const payload = JSON.stringify({ hook_event_name: event, session_id: sessionID, ...extra })
  return runNode([path.join(ROOT, 'scripts/mcode-timeline-hook.mjs'), '--data-dir', dataDir, '--event', event], {
    stdin: payload,
  })
}

describe('writeJsonAtomic', () => {
  it('writes JSON without leaving temp files', async () => {
    const file = path.join(dir, 'state.json')
    await writeJsonAtomic(file, { steps: 2 })
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ steps: 2 })
    expect(await listNames(dir)).toEqual(['state.json'])
  })

  it('retries transient rename conflicts and succeeds', async () => {
    const file = path.join(dir, 'state.json')
    const realRename = (await import('node:fs/promises')).rename
    let calls = 0
    const renameImpl = async (from, to) => {
      calls += 1
      if (calls < 3) {
        const error = new Error('busy')
        error.code = 'EPERM'
        throw error
      }
      return realRename(from, to)
    }
    await writeJsonAtomic(file, { ok: true }, { renameImpl, retryDelayMs: 1 })
    expect(calls).toBe(3)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ ok: true })
    expect(await listNames(dir)).toEqual(['state.json'])
  })

  it('removes the temp file when rename keeps failing', async () => {
    const file = path.join(dir, 'state.json')
    const renameImpl = async () => {
      const error = new Error('busy')
      error.code = 'EPERM'
      throw error
    }
    await expect(writeJsonAtomic(file, { ok: true }, { renameImpl, retryDelayMs: 1, retries: 2 })).rejects.toThrow('busy')
    expect(await listNames(dir)).toEqual([])
  })
})

describe('cleanupStaleTempFiles', () => {
  it('removes dead-pid and old temp files, keeps live recent ones', async () => {
    const dead = tempFilePath(path.join(dir, 's.json'), 2147483647)
    await writeFile(dead, '{}')
    const fresh = tempFilePath(path.join(dir, 's.json'), process.pid)
    await writeFile(fresh, '{}')
    const oldAlive = tempFilePath(path.join(dir, 's.json'), process.pid)
    await writeFile(oldAlive, '{}')
    const old = new Date(Date.now() - 10 * 60_000)
    await utimes(oldAlive, old, old)
    await writeFile(path.join(dir, 's.json'), '{}')

    const removed = await cleanupStaleTempFiles(dir, { maxAgeMs: 60_000 })
    expect(removed).toBe(2)
    const names = await listNames(dir)
    expect(names).toContain('s.json')
    expect(names).toContain(path.basename(fresh))
    expect(names).not.toContain(path.basename(dead))
    expect(names).not.toContain(path.basename(oldAlive))
  })
})

describe('updateJsonFile', () => {
  it('serializes concurrent in-process read-modify-write', async () => {
    const file = path.join(dir, 'state.json')
    await Promise.all(
      Array.from({ length: 12 }, () =>
        updateJsonFile(file, { steps: 0 }, state => ({ ...state, steps: (state.steps ?? 0) + 1 }), {
          retryDelayMs: 1,
        }),
      ),
    )
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ steps: 12 })
    expect(await listNames(dir)).toEqual(['state.json'])
  })

  it('recovers a stale lock owned by a dead process', async () => {
    const file = path.join(dir, 'state.json')
    await writeFile(`${file}.lock`, JSON.stringify({ pid: 2147483647, at: Date.now() }))
    const next = await updateJsonFile(file, { count: 0 }, state => ({ count: (state.count ?? 0) + 1 }), {
      timeoutMs: 500,
      retryDelayMs: 1,
    })
    expect(next).toEqual({ count: 1 })
    expect(await listNames(dir)).toEqual(['state.json'])
  })

  it('times out instead of writing when a live process holds the lock', async () => {
    const file = path.join(dir, 'state.json')
    await writeFile(`${file}.lock`, JSON.stringify({ pid: process.pid, at: Date.now() }))
    await expect(
      updateJsonFile(file, { count: 0 }, state => ({ count: (state.count ?? 0) + 1 }), {
        timeoutMs: 120,
        staleMs: 60_000,
      }),
    ).rejects.toMatchObject({ code: 'ELOCKTIMEOUT' })
    // 锁文件属于「仍在运行的进程」，不能被误删，也不能写出半成品状态
    expect(await listNames(dir)).toEqual(['state.json.lock'])
  })

  it('serializes read-modify-write across OS processes', async () => {
    const helperUrl = pathToFileURL(path.join(ROOT, 'scripts', 'mcode-hook-state.mjs')).href
    const childScript = path.join(dir, 'child.mjs')
    await writeFile(
      childScript,
      `import { updateJsonFile } from ${JSON.stringify(helperUrl)}
const target = process.argv[2]
for (let i = 0; i < 3; i += 1) {
  await updateJsonFile(target, { count: 0 }, state => ({ count: (state.count ?? 0) + 1 }), { retryDelayMs: 1 })
}
`,
    )
    const target = path.join(dir, 'shared.json')
    const results = await Promise.all(
      Array.from({ length: 4 }, () => runNode([childScript, target])),
    )
    for (const result of results) {
      expect(result.code, result.stderr).toBe(0)
    }
    expect(JSON.parse(await readFile(target, 'utf8'))).toEqual({ count: 12 })
    expect((await listNames(dir)).filter(name => name.endsWith('.tmp') || name.endsWith('.lock'))).toEqual([])
  })
})

describe('mcode-timeline-hook end to end', () => {
  it('writes prompt/summary state without leftover temp files', async () => {
    const dataDir = path.join(dir, 'data')
    const result = await runHook('UserPromptSubmit', 'mvs_hook_test', dataDir)
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout).toContain('## Task planning with Timeline')
    expect(result.stdout).toContain('[timeline] current mcode session_id: mvs_hook_test')

    const state = JSON.parse(await readFile(path.join(dataDir, 'timeline', 'state', 'mvs_hook_test.json'), 'utf8'))
    expect(state.promptInjected.startsWith('## Task planning with Timeline')).toBe(true)
    expect(state.steps).toBe(0)
    expect(state.lastSummary).toBe('')
    const names = await listNames(path.join(dataDir, 'timeline', 'state'))
    expect(names).toEqual(['mvs_hook_test.json'])
  })

  it('does not lose step increments under concurrent PostToolUse hooks', async () => {
    const dataDir = path.join(dir, 'data')
    await writeFile(path.join(dataDir, 'timeline', 'config.json'), JSON.stringify({ reminderIterations: 100 }), {
      flag: 'w',
    }).catch(async () => {
      const { mkdir } = await import('node:fs/promises')
      await mkdir(path.join(dataDir, 'timeline'), { recursive: true })
      await writeFile(path.join(dataDir, 'timeline', 'config.json'), JSON.stringify({ reminderIterations: 100 }))
    })

    const runs = await Promise.all(
      Array.from({ length: 8 }, () => runHook('PostToolUse', 'mvs_hook_test', dataDir, { tool_name: 'bash' })),
    )
    for (const result of runs) {
      expect(result.code, result.stderr).toBe(0)
    }
    const state = JSON.parse(await readFile(path.join(dataDir, 'timeline', 'state', 'mvs_hook_test.json'), 'utf8'))
    expect(state.steps).toBe(8)
    expect(await listNames(path.join(dataDir, 'timeline', 'state'))).toEqual(['mvs_hook_test.json'])
  })
})
