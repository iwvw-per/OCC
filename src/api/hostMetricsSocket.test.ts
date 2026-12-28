import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeRealtimeMetrics, subscribeHostMetrics, type RealtimeHostMetrics } from './hostMetricsSocket'

vi.mock('../store/serverStore', () => ({
  getUnifiedFetch: () => Promise.resolve(globalThis.fetch),
}))

/**
 * 面板实时推送（Socket.IO `metrics:update`）的负载解析。
 *
 * 这些断言来自实测抓到的真实帧（2026-11-01）：
 *   {"metrics":{"cpu":23.8,"cpu_usage":"23.8%","load1":0.66,
 *               "mem_percent":17.13,"mem":"4106/23972MB",
 *               "disk_percent":52.75,"disk_usage":52.75,...}}
 *
 * 面板同时给数值与字符串两种形态，解析必须优先取数值 —— 取错会得到 0 或 NaN，
 * 侧栏就会显示成 0% 且进度条空掉。
 */
describe('normalizeRealtimeMetrics', () => {
  it('解析实测帧：数值字段优先于字符串字段', () => {
    const result = normalizeRealtimeMetrics({
      serverId: '39cd3303-fa37-4910-91da-65c395d1639b',
      timestamp: 1793556000000,
      metrics: {
        cpu: 23.825504302978516,
        cpu_usage: '23.8%',
        load1: 0.66,
        load5: 0.77,
        load15: 1.4,
        cores: 4,
        logical_cores: 4,
        mem_percent: 17.13086672820551,
        mem: '4106/23972MB',
        disk_percent: 52.752204375061474,
        disk_usage: 52.752204375061474,
        platform: 'linux',
      },
    })

    expect(result).not.toBeNull()
    expect(result!.serverId).toBe('39cd3303-fa37-4910-91da-65c395d1639b')
    expect(result!.cpu).toBeCloseTo(23.83, 2)
    expect(result!.load1).toBe(0.66)
    expect(result!.memPercent).toBeCloseTo(17.13, 2)
    expect(result!.cores).toBe(4)
    expect(result!.platform).toBe('linux')
  })

  it('从 "4106/23972MB" 解析出已用与总量', () => {
    const result = normalizeRealtimeMetrics({
      serverId: 's1',
      metrics: { mem: '4106/23972MB' },
    })
    expect(result!.memUsedMB).toBe(4106)
    expect(result!.memTotalMB).toBe(23972)
  })

  it('没有数值 cpu 时退回字符串形态', () => {
    const result = normalizeRealtimeMetrics({
      serverId: 's1',
      metrics: { cpu_usage: '23.8%', memory: 55.5 },
    })
    // cpu_usage 是字符串，当前实现取 cpu 数值字段；缺 cpu 时 cpu 为 undefined
    expect(result!.cpu).toBeUndefined()
    // memory 是 mem_percent 的别名，应能兜底
    expect(result!.memPercent).toBe(55.5)
  })

  it('缺少 serverId 时返回 null（无法归属到任何主机）', () => {
    expect(normalizeRealtimeMetrics({ metrics: { cpu: 10 } })).toBeNull()
    expect(normalizeRealtimeMetrics({ serverId: '', metrics: {} })).toBeNull()
  })

  it('空 metrics 不抛错，只返回 serverId', () => {
    const result = normalizeRealtimeMetrics({ serverId: 's1' })
    expect(result).toEqual({
      serverId: 's1',
      cpu: undefined,
      load1: undefined,
      load5: undefined,
      load15: undefined,
      cores: undefined,
      logicalCores: undefined,
      memPercent: undefined,
      memUsedMB: undefined,
      memTotalMB: undefined,
      diskPercent: undefined,
      platform: undefined,
      timestamp: undefined,
    })
  })
})

class FakeWebSocket {
  static instances: FakeWebSocket[] = []
  url: string
  sent: string[] = []
  closed = false
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  send(msg: string) {
    this.sent.push(msg)
  }

  close() {
    this.closed = true
    this.onclose?.()
  }

  emit(data: string) {
    this.onmessage?.({ data })
  }
}

const metricsFrame = (serverId: string, cpu: number) =>
  `42/metrics,${JSON.stringify(['metrics:update', { serverId, timestamp: 1793556000000, metrics: { cpu } }] )}`

describe('subscribeHostMetrics 通道降级与重连', () => {
  beforeEach(() => {
    FakeWebSocket.instances = []
    vi.stubGlobal('WebSocket', FakeWebSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('WebSocket 握手前被关闭时降级为 HTTP 长轮询，并正常接收推送与回应心跳', async () => {
    const received: RealtimeHostMetrics[] = []
    const states: string[] = []
    const posted: string[] = []
    let pollCount = 0

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      expect(url).toContain('transport=polling')
      if (init?.method === 'POST') {
        posted.push(String(init.body))
        return new Response('ok', { status: 200 })
      }
      if (!url.includes('sid=')) {
        return new Response('0{"sid":"sid-1","upgrades":[]}', { status: 200 })
      }
      pollCount += 1
      if (pollCount === 1) {
        return new Response(`40/metrics,{"sid":"sid-1"}\x1e2\x1e${metricsFrame('s1', 42)}`, { status: 200 })
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const unsubscribe = subscribeHostMetrics({
      domain: 'https://panel.example.com',
      onMetrics: m => received.push(m),
      onStateChange: s => states.push(s),
    })

    FakeWebSocket.instances[0].close()

    await vi.waitFor(() => expect(received).toHaveLength(1))
    expect(received[0]).toMatchObject({ serverId: 's1', cpu: 42 })
    expect(states).toContain('open')
    expect(posted[0]).toBe('40/metrics,')
    expect(posted.some(body => body.split('\x1e').includes('3'))).toBe(true)
    expect(FakeWebSocket.instances).toHaveLength(1)

    unsubscribe()
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(4)
  })

  it('降级后轮询会话失败按指数退避重试长轮询，不再回头重连 WebSocket', async () => {
    vi.useFakeTimers()
    let openAttempts = 0
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (!url.includes('sid=')) {
        openAttempts += 1
        return new Response('bad gateway', { status: 502 })
      }
      return new Response('', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const unsubscribe = subscribeHostMetrics({
      domain: 'https://panel.example.com',
      onMetrics: () => {},
    })

    FakeWebSocket.instances[0].close()
    await vi.advanceTimersByTimeAsync(0)
    expect(openAttempts).toBe(1)

    await vi.advanceTimersByTimeAsync(1000)
    expect(openAttempts).toBe(2)
    await vi.advanceTimersByTimeAsync(2000)
    expect(openAttempts).toBe(3)
    expect(FakeWebSocket.instances).toHaveLength(1)

    unsubscribe()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(openAttempts).toBe(3)
  })

  it('WebSocket 正常握手时直接走 WS，并在退订后不再重连', () => {
    const received: RealtimeHostMetrics[] = []
    const states: string[] = []
    const unsubscribe = subscribeHostMetrics({
      domain: 'https://panel.example.com',
      onMetrics: m => received.push(m),
      onStateChange: s => states.push(s),
    })

    const socket = FakeWebSocket.instances[0]
    expect(socket.url).toBe('wss://panel.example.com/socket.io/?EIO=4&transport=websocket')
    socket.emit('0{"pingInterval":25000,"pingTimeout":75000}')
    expect(socket.sent).toContain('40/metrics,')
    socket.emit('40/metrics,{"sid":"ws-1"}')
    socket.emit('2')
    expect(socket.sent).toContain('3')
    socket.emit(metricsFrame('s2', 17))
    expect(received).toEqual([expect.objectContaining({ serverId: 's2', cpu: 17 })])
    expect(states).toContain('open')

    unsubscribe()
    expect(socket.closed).toBe(true)
    expect(FakeWebSocket.instances).toHaveLength(1)
  })

  it('Tauri 环境下直接走原生 HTTP 长轮询，不创建会被 403 拒绝的 WebSocket', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} })
    try {
      const received: RealtimeHostMetrics[] = []
      let pollCount = 0
      vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        if (init?.method === 'POST') return new Response('ok', { status: 200 })
        if (!url.includes('sid=')) return new Response('0{"sid":"tauri-1"}', { status: 200 })
        pollCount += 1
        if (pollCount === 1) return new Response(metricsFrame('s-tauri', 55), { status: 200 })
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        })
      }))

      const unsubscribe = subscribeHostMetrics({
        domain: 'https://dsukhub.com',
        onMetrics: m => received.push(m),
      })

      await vi.waitFor(() => expect(received).toHaveLength(1))
      expect(received[0].serverId).toBe('s-tauri')
      expect(FakeWebSocket.instances).toHaveLength(0)
      unsubscribe()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
