import '@testing-library/jest-dom/vitest'
import '../i18n'

// Node 25+ 访问 globalThis.localStorage getter 会触发 ExperimentalWarning；
// 在纯 node 测试环境下（typeof window === 'undefined'）直接注入内存实现，避免触发警告。
const needsFallbackStorage =
  typeof window === 'undefined' ||
  typeof globalThis.localStorage === 'undefined' ||
  typeof globalThis.localStorage.getItem !== 'function'

if (needsFallbackStorage) {
  const storageBuckets = new WeakMap<object, Map<string, string>>()

  const getBucket = (target: object): Map<string, string> => {
    let bucket = storageBuckets.get(target)
    if (!bucket) {
      bucket = new Map<string, string>()
      storageBuckets.set(target, bucket)
    }
    return bucket
  }

  const createFallbackStorage = (): Storage => {
    const bucket = new Map<string, string>()
    return {
      getItem: (key: string) => bucket.get(String(key)) ?? null,
      setItem: (key: string, value: string) => {
        bucket.set(String(key), String(value))
      },
      removeItem: (key: string) => {
        bucket.delete(String(key))
      },
      clear: () => {
        bucket.clear()
      },
      // 供「枚举全部键」的代码使用（备份导出、偏好同步等）；
      // 真实 localStorage 会把这些键作为属性暴露，缺失时那些功能无法被测试覆盖。
      key: (index: number) => Array.from(bucket.keys())[index] ?? null,
      get length() {
        return bucket.size
      },
    }
  }

  let fallbackStorage: Storage
  const canPatchStoragePrototype =
    typeof Storage !== 'undefined' &&
    Boolean(Storage.prototype) &&
    Object.getOwnPropertyDescriptor(Storage.prototype, 'length')?.configurable !== false

  if (canPatchStoragePrototype) {
    Object.defineProperties(Storage.prototype, {
      getItem: {
        configurable: true,
        writable: true,
        value(this: Storage, key: string) {
          return getBucket(this).get(String(key)) ?? null
        },
      },
      setItem: {
        configurable: true,
        writable: true,
        value(this: Storage, key: string, value: string) {
          getBucket(this).set(String(key), String(value))
        },
      },
      removeItem: {
        configurable: true,
        writable: true,
        value(this: Storage, key: string) {
          getBucket(this).delete(String(key))
        },
      },
      clear: {
        configurable: true,
        writable: true,
        value(this: Storage) {
          getBucket(this).clear()
        },
      },
      // 供「枚举全部键」的代码使用（备份导出、偏好同步等）；
      // 真实 localStorage 会把这些键作为属性暴露，缺失时那些功能无法被测试覆盖。
      key: {
        configurable: true,
        writable: true,
        value(this: Storage, index: number) {
          return Array.from(getBucket(this).keys())[index] ?? null
        },
      },
      length: {
        configurable: true,
        get(this: Storage) {
          return getBucket(this).size
        },
      },
    })
    fallbackStorage = Object.create(Storage.prototype) as Storage
  } else {
    fallbackStorage = createFallbackStorage()
  }

  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: fallbackStorage,
  })

  // Node 22 的纯 node 测试环境没有内置 sessionStorage，统一补齐独立内存实现。
  if (typeof window === 'undefined' || typeof globalThis.sessionStorage === 'undefined') {
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: createFallbackStorage(),
    })
  }
}

if (typeof globalThis.ResizeObserver === 'undefined') {
  class ResizeObserverMock {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: ResizeObserverMock,
  })
}

if (typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.scrollIntoView !== 'function') {
  HTMLElement.prototype.scrollIntoView = () => {}
}

if (typeof Range !== 'undefined') {
  const emptyClientRects = () => ({
    length: 0,
    item: () => null,
    [Symbol.iterator]: function* () {},
  })

  const emptyRect = () => ({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    toJSON: () => ({}),
  })

  if (typeof Range.prototype.getClientRects !== 'function') {
    Range.prototype.getClientRects = emptyClientRects as Range['getClientRects']
  }

  if (typeof Range.prototype.getBoundingClientRect !== 'function') {
    Range.prototype.getBoundingClientRect = emptyRect as Range['getBoundingClientRect']
  }
}

if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  })
}

// jsdom 不实现 IntersectionObserver：默认「进入视口」，让依赖可见性节流的组件
// （如按需挂载的 diff/代码块）在测试里照常渲染。需要精确控制可见性的用例
// 自行 stub 这个全局。
if (typeof globalThis.IntersectionObserver === 'undefined') {
  class IntersectionObserverMock {
    readonly root: Element | Document | null = null
    readonly rootMargin = ''
    readonly thresholds: ReadonlyArray<number> = []
    private readonly callback: IntersectionObserverCallback
    constructor(callback: IntersectionObserverCallback) {
      this.callback = callback
    }
    observe(target: Element) {
      this.callback(
        [{ isIntersecting: true, target, intersectionRatio: 1 } as unknown as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      )
    }
    unobserve() {}
    disconnect() {}
    takeRecords(): IntersectionObserverEntry[] {
      return []
    }
  }

  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true,
    writable: true,
    value: IntersectionObserverMock,
  })
}
