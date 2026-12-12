// ============================================
// sessionListIndexStore - 按服务器 + 目录分桶的会话列表索引
// ============================================
//
// 解决的问题：会话列表原先存在各组件本地 state 里，切服务器 / 切项目时
// 组件被卸载重建（FolderRecentList 的 section 挂在 key={project.id} 上），
// state 归零，于是「已加载完 → 切走 → 切回」会重新转圈、重新拉取。
//
// 本 store 把列表提到组件之外，按 `serverId + 目录 + 视图(active/archived)`
// 分桶长期维护，并吃 SSE 增量（session.created/updated/deleted），于是：
//   - 组件重挂时同步读到已有内容，首帧即有数据，不闪 loading
//   - 切回访问过的主机拿到的是**当前准确**的列表，而不是最长 30s 前的快照
//
// 排序由 store 负责（不在读取侧做），固定「最新对话置顶」：
//   - 排序依据是用户最后一条消息的锚点时间（见 sessionActivityStore），
//     不是会话的 time.updated —— 后者会被 assistant 流式输出持续刷新，
//     多个会话并行运行时交替变化，按它排序会让列表来回跳。
//   - 整桶替换 / 新会话：按锚点排序插入
//   - 已有会话的字段更新：位置不动，避免流式期间列表重排。
//
// 不负责的事：
//   - 网络请求（由 hook 成功时 replace 进来）
//   - 搜索（搜索结果瞬态、高基数，不入索引，见 isIndexableQuery）

import type { ApiSession } from '../api/types'
import { normalizeForComparison } from '../utils/directoryUtils'
import { stripSessionListDetails } from '../api/sanitize'
import { isEphemeralSession } from '../utils/ephemeralSessions'
import { sessionActivityStore, sortSessionsByAnchor, insertSessionByAnchor } from './sessionActivityStore'

/** 视图分桶：活跃（不含归档）/ 归档 */
export type SessionListView = 'active' | 'archived'

/**
 * 单个桶的键。
 *
 * 目录用 normalizeForComparison（正斜杠 + 去尾斜杠 + 小写）而不是原始字符串：
 * 服务端事件里的 directory 与本地项目路径可能斜杠方向 / 大小写 / 尾部斜杠不同，
 * 用原串做键会算出两个桶，事件增量就落不进列表正在用的那个桶。
 *
 * `directory === undefined` 表示「该服务器的全局列表」（SessionContext 用）。
 *
 * `scope` 区分「同一 server + 目录、但分页语义不同」的多个消费方：
 * 侧栏每个项目按 5 条分页，SessionContext 的上下条导航按 30 条。
 * 二者若共用一个桶，会互相覆盖对方的 loadedLimit。
 */
export interface SessionListBucketKey {
  serverId: string
  directory: string | undefined
  view: SessionListView
  /** 消费方标识；缺省 ''（当作同一默认分页作用域） */
  scope?: string
}

interface Bucket {
  key: SessionListBucketKey
  /** 已按偏好排序的会话。就地更新时保持位置不变。 */
  items: ApiSession[]
  /**
   * 已「完整加载」的条数上限（分页）。
   *
   * 用户点「展开更多」会把 limit 增大，这个值随之上调；重挂时按它切片，
   * 否则展开过 20 条、切走切回会缩回 5 条。
   */
  loadedLimit: number
  /** 是否还有更多（服务端返回条数超过 limit） */
  hasMore: boolean
  /** 最近一次成功拉取的时间；用于 TTL 短路（避免刚拉过又拉） */
  fetchedAt: number
  /** 内容版本：任何变化都递增。快照缓存与重渲染的依据。 */
  contentRevision: number
  /**
   * 成员版本：仅当桶内「有哪些会话」变化时递增（整桶替换、新增、删除、
   * 归档迁移）。字段更新（标题等）不算。
   *
   * 用于处理「在途请求晚归」：请求发出时记下该版本，回来时若已变，
   * 说明期间成员增删过，直接覆盖会丢掉期间新增的会话，因此丢弃这次响应。
   */
  membershipRevision: number
  /**
   * 桶内会话的「墓碑」：被删掉的 sessionId。
   *
   * 事件删除与在途请求响应可能交错，墓碑保证已删项不会因晚归的响应复活；
   * 后续一次成功写入（整桶替换）会清空它。
   */
  tombstones: Set<string>
  /**
   * D15：该桶是否已成功拉取过。
   *
   * 此前用 `loadedLimit === 0` 判断「未加载」，但「已加载且确实为空」（如归档面板
   * 当前无归档会话）也会得到 0，导致此后所有 SSE 增量被 continue 丢弃，列表不再
   * 实时更新。用独立的 loaded 标志区分「从未加载」与「已加载但为空」。
   */
  loaded: boolean
  /** 最近一次访问时间，用于淘汰 */
  touchedAt: number
}

export interface WriteOptions {
  /** 该次写入对应的 limit，用于记录已加载条数 */
  limit: number
  /** 服务端是否还有更多（响应条数 > limit） */
  hasMore: boolean
  /**
   * 期望的成员版本。仅当桶当前成员版本等于它时才应用。
   * 用于在途请求晚归时判断期间成员是否发生了增删。
   */
  expectedMembershipRevision?: number
}

const MAX_BUCKETS = 200
const MAX_SESSIONS_PER_BUCKET = 500
const EMPTY_SESSIONS: ApiSession[] = []
/** 侧栏标题本地持久化键（只存前 5 条精简标题元数据，用于冷启动 0ms 首帧上屏） */
const SIDEBAR_PERSIST_KEY = 'occ:sidebar-session-titles:v1'
const MAX_PERSISTED_BUCKETS = 40
const MAX_PERSISTED_ITEMS_PER_BUCKET = 5
const PERSIST_DEBOUNCE_MS = 800

interface PersistedSessionTitle {
  id: string
  title?: string
  directory?: string
  time?: { created?: number; updated?: number; idle?: number }
}

interface PersistedSidebarBucket {
  serverId: string
  directory: string
  hasMore: boolean
  touchedAt: number
  items: PersistedSessionTitle[]
}

export interface SeedOptions {
  limit: number
  hasMore: boolean
  /**
   * true = 来自该目录自身的完整拉取（如按目录预拉取 / 兜底拉取），可直接视为新鲜；
   * false（默认）= 来自全量截断或本地持久化，仅用于 0ms 首帧展示，fetchedAt 记为 1 以便
   * useSessions 展开时后台静默校验最新列表与精确 hasMore。
   */
  fresh?: boolean
}

function bucketId(key: SessionListBucketKey): string {
  return `${key.serverId}\u0000${normalizeForComparison(key.directory)}\u0000${key.view}\u0000${key.scope ?? ''}`
}

/** 搜索结果是瞬态高基数查询，不进索引 */
export function isIndexableQuery(query: { search?: string }): boolean {
  return !query.search
}

class SessionListIndexStore {
  private buckets = new Map<string, Bucket>()
  private subscribers = new Set<() => void>()
  /** 快照缓存：满足 useSyncExternalStore 对稳定引用的要求 */
  private snapshotCache = new Map<string, { revision: number; value: ApiSession[] }>()
  private persistTimer: ReturnType<typeof setTimeout> | null = null

  constructor() {
    this.hydrateFromStorage()
    // 用户消息锚点变化时重排相关会话所在的桶（这是唯一会改变已有项顺序的时机）。
    // 锚点单调递增，只在用户发送/加载时抬高，流式 assistant 输出不会触发。
    sessionActivityStore.subscribe(change => {
      const rawId = change.sessionId
      if (!rawId) return
      let changed = false
      for (const bucket of this.buckets.values()) {
        if (bucket.items.length === 0) continue
        if (!bucket.items.some(item => item.id === rawId)) continue
        bucket.items = sortSessionsByAnchor(bucket.items)
        bucket.contentRevision++
        changed = true
      }
      if (changed) this.emit()
    })
  }

  subscribe = (fn: () => void): (() => void) => {
    this.subscribers.add(fn)
    return () => {
      this.subscribers.delete(fn)
    }
  }

  private emit() {
    // 刻意**不**整体清空快照缓存:缓存项自带 contentRevision 校验,内容没变的桶
    // 应继续返回同一个数组引用。若这里 clear(),任何一次 emit 都会让所有订阅者
    // (含顶层 SessionContext 的导航桶)拿到新引用而重渲染;展开 N 个文件夹时
    // 每个回包 emit 一次 → 顶层 provider value 变化 → 侧栏 23 个 section 全部
    // 重渲染,形成 O(N²)。实测去掉后「展开全部」冷路径 script 从 ~2800ms 降到 ~1300ms。
    for (const fn of this.subscribers) fn()
  }

  /**
   * 单个桶的内容版本(任何影响该桶渲染的变化都递增)。
   *
   * 供 `useSyncExternalStore` 做**细粒度**快照:订阅仍是全局的(emit 会通知所有
   * 订阅者),但 React 会用这个返回值做前后比较 —— 值没变就跳过重渲染。
   *
   * 为什么必须这样:侧栏每个项目文件夹各有一个 `useSessions`。展开 N 个文件夹会
   * 发起 N 个「按目录」请求,每个回包 emit 一次;若快照取全局 version,则每次
   * emit 都会让 N 个 section 全部重渲染一次 → O(N²)。实测「展开全部」冷路径
   * script 2845ms,热路径(桶已缓存)仅 620ms。
   */
  getRevision(key: SessionListBucketKey): number {
    return this.buckets.get(bucketId(key))?.contentRevision ?? 0
  }

  private getOrCreate(key: SessionListBucketKey): Bucket {
    const id = bucketId(key)
    let bucket = this.buckets.get(id)
    if (!bucket) {
      bucket = {
        key,
        items: [],
        loadedLimit: 0,
        hasMore: false,
        fetchedAt: 0,
        contentRevision: 0,
        membershipRevision: 0,
        tombstones: new Set(),
        loaded: false,
        touchedAt: Date.now(),
      }
      this.buckets.set(id, bucket)
      this.pruneIfNeeded()
    }
    return bucket
  }

  /**
   * 快照：该桶当前排好序的会话数组。引用稳定，内容变才换新引用。
   * 供 useSyncExternalStore 使用。
   */
  getSnapshot = (key: SessionListBucketKey): ApiSession[] => {
    const id = bucketId(key)
    const bucket = this.buckets.get(id)
    if (!bucket) return EMPTY_SESSIONS

    const cached = this.snapshotCache.get(id)
    if (cached && cached.revision === bucket.contentRevision) return cached.value

    const value = bucket.items.slice()
    this.snapshotCache.set(id, { revision: bucket.contentRevision, value })
    return value
  }

  /** 读取桶内容（已裁剪、已排序）。未命中返回 undefined。 */
  get(key: SessionListBucketKey): ApiSession[] | undefined {
    const bucket = this.buckets.get(bucketId(key))
    if (!bucket) return undefined
    bucket.touchedAt = Date.now()
    return bucket.items.slice()
  }

  /** 该桶是否已有内容（用于决定重挂首帧要不要显示 loading） */
  has(key: SessionListBucketKey): boolean {
    const bucket = this.buckets.get(bucketId(key))
    return !!bucket && bucket.loadedLimit > 0
  }

  /** 该桶已加载到的条数上限（分页保留用） */
  getLoadedLimit(key: SessionListBucketKey): number {
    return this.buckets.get(bucketId(key))?.loadedLimit ?? 0
  }

  getHasMore(key: SessionListBucketKey): boolean {
    return this.buckets.get(bucketId(key))?.hasMore ?? false
  }

  /** 最近一次成功拉取的时间戳；0 表示从未拉过 */
  getFetchedAt(key: SessionListBucketKey): number {
    return this.buckets.get(bucketId(key))?.fetchedAt ?? 0
  }

  /**
   * 标记桶内容过期：**保留现有条目**（重开时首帧仍能立即上屏），
   * 但把 fetchedAt 归零，让读取侧下一次挂载判定为陈旧并静默重拉。
   *
   * 与 replace(bucket, []) 的区别：后者会清空列表，用户会看到闪一下空白。
   * 这里只让「新鲜度」失效，不清内容。
   */
  invalidate(key: SessionListBucketKey): void {
    const bucket = this.buckets.get(bucketId(key))
    if (!bucket || !bucket.loaded || bucket.fetchedAt === 0) return
    bucket.fetchedAt = 0
    bucket.touchedAt = Date.now()
    // 读取侧用 getRevision 做细粒度快照,失效也要让它变化,否则挂载时的
    // 「陈旧则静默重拉」effect 不会被触发。
    bucket.contentRevision++
    this.emit()
  }

  /**
   * 让某台服务器的「归档视图」桶全部过期。
   *
   * 归档动作只把会话从活跃桶摘掉，归档桶若此前已加载过就会一直是旧快照
   * （30s TTL 内甚至完全不重拉），表现为「归档后必须刷新页面才能在已归档
   * 面板看到」。归档态一变就让归档桶失效，下次打开面板静默重拉即可。
   *
   * 按 serverId + view 匹配而不是构造精确 key：归档桶可能由不同 scope 的
   * 消费方创建，逐个覆盖才不会漏。
   */
  invalidateArchivedView(serverId: string): void {
    let changed = false
    const now = Date.now()
    for (const bucket of this.buckets.values()) {
      if (bucket.key.serverId !== serverId) continue
      if (bucket.key.view !== 'archived') continue
      if (!bucket.loaded || bucket.fetchedAt === 0) continue
      bucket.fetchedAt = 0
      // 与 invalidate() 保持一致:细粒度快照按 contentRevision 判断变化,失效也应递增,
      // 否则已挂载的订阅者不会重新读取(旧实现靠 emit 清空全局快照缓存才「意外」生效)。
      bucket.contentRevision++
      bucket.touchedAt = now
      changed = true
    }
    if (changed) this.emit()
  }

  /** 当前桶成员版本（发请求前取，回包时校验） */
  getMembershipRevision(key: SessionListBucketKey): number {
    return this.buckets.get(bucketId(key))?.membershipRevision ?? 0
  }

  /**
   * 整桶替换（网络请求成功后调用）。
   *
   * 保留墓碑：期间被事件删掉的会话不写回。写完清空墓碑——这份响应已经
   * 是服务端的最新全量，删除的信息已经包含在内。
   */
  replace(key: SessionListBucketKey, sessions: ApiSession[], options: WriteOptions): void {
    const bucket = this.getOrCreate(key)
    if (
      options.expectedMembershipRevision !== undefined &&
      bucket.membershipRevision !== options.expectedMembershipRevision
    ) {
      // 期间有增删/归档迁移，直接覆盖会丢掉这些变化，丢弃这次响应
      return
    }

    const stripped = sessions
      .filter(session => !bucket.tombstones.has(session.id))
      .map(stripSessionListDetails)

    bucket.items = sortSessionsByAnchor(stripped)
    bucket.loadedLimit = options.limit
    bucket.hasMore = options.hasMore
    bucket.fetchedAt = Date.now()
    // D15：标记已加载。空列表也算「已加载但为空」，此后仍接受 SSE 增量。
    bucket.loaded = true
    bucket.tombstones.clear()
    bucket.contentRevision++
    bucket.membershipRevision++
    bucket.touchedAt = Date.now()
    this.pruneBucketSize(bucket)
    if (key.scope === 'sidebar' && key.view === 'active' && key.directory) {
      this.schedulePersist()
    }
    this.emit()
  }

  /**
   * 预填未加载桶的初始会话列表（来自全局 200 条预热、悬停预拉取或本地持久化）。
   *
   * 安全边界：
   * - 若桶已存在权威新鲜数据（`loaded && fetchedAt > 1`）则跳过，绝不拿截断数据覆盖权威页；
   * - 不递增 `membershipRevision`，避免正在飞行的权威 `replace()` 回包因版本不一致被误丢；
   * - `fresh !== true` 时 `fetchedAt` 记为 `1`（陈旧种子），让 `useSessions` 首帧零等待展示标题，
   *   并在后台静默补一次精确校验。
   */
  seed(key: SessionListBucketKey, sessions: ApiSession[], options: SeedOptions): void {
    const existing = this.buckets.get(bucketId(key))
    if (existing && existing.loaded && existing.fetchedAt > 1) return

    const tombstones = existing?.tombstones
    const stripped = sessions
      .filter(session => !isEphemeralSession(session.id) && !tombstones?.has(session.id))
      .map(stripSessionListDetails)

    // 非权威空种子直接跳过（避免被全局 200 条窗口截断的目录建出空桶或清掉已有标题）
    if (stripped.length === 0 && !options.fresh) return

    const bucket = this.getOrCreate(key)

    if (!options.fresh && bucket.items.length > 0) {
      // 非权威种子（如全局 200 条截断窗口）遇到已有陈旧条目（如 localStorage 水合）时做按 id 合并，
      // 绝不拿截断子集覆盖已有标题或把 hasMore 降为 false。
      const mergedById = new Map<string, ApiSession>()
      for (const item of bucket.items) mergedById.set(item.id, item)
      for (const item of stripped) {
        const prev = mergedById.get(item.id)
        const prevTime = prev?.time?.updated ?? prev?.time?.created ?? 0
        const nextTime = item.time?.updated ?? item.time?.created ?? 0
        if (!prev || nextTime >= prevTime) {
          mergedById.set(item.id, item)
        }
      }
      bucket.items = sortSessionsByAnchor([...mergedById.values()])
      bucket.loadedLimit = Math.max(bucket.loadedLimit, options.limit)
      bucket.hasMore = bucket.hasMore || options.hasMore
    } else {
      bucket.items = sortSessionsByAnchor(stripped)
      bucket.loadedLimit = Math.max(options.limit, stripped.length > 0 ? Math.min(stripped.length, options.limit) : options.limit)
      bucket.hasMore = options.hasMore
    }
    bucket.fetchedAt = options.fresh ? Date.now() : 1
    bucket.loaded = true
    bucket.contentRevision++
    bucket.touchedAt = Date.now()
    this.pruneBucketSize(bucket)
    if (key.scope === 'sidebar' && key.view === 'active' && key.directory && bucket.items.length > 0) {
      this.schedulePersist()
    }
    this.emit()
  }

  /**
   * 增量插入 / 更新单个会话（本地新建等已知归属的场景）。
   * 只作用于「已加载过」的桶：未加载过说明这个目录还没被打开，
   * 凭单条记录建桶不如等真正打开时拉全量准确。
   */
  upsert(key: SessionListBucketKey, session: ApiSession): void {
    const bucket = this.buckets.get(bucketId(key))
    // D15：用 loaded 判定「是否已加载过」，而非 loadedLimit>0（空桶也应是已加载）
    if (!bucket || !bucket.loaded) return
    if (bucket.tombstones.has(session.id)) return
    if (this.writeIntoBucket(bucket, session)) this.emit()
  }

  /**
   * 跨该服务器所有桶对指定会话做字段补丁（重命名等只带部分字段的增量事件）。
   * 只改已存在条目的字段，不新增成员、不动位置。
   *
   * 返回是否命中并更新了至少一个桶；返回 false 表示该会话当前不在任何
   * 已加载的桶里（调用方应改用「补拉完整元数据写索引」的方式落地）。
   */
  patchAll(serverId: string, sessionId: string, patch: Partial<ApiSession>): boolean {
    let changed = false
    for (const bucket of this.buckets.values()) {
      if (bucket.key.serverId !== serverId) continue
      const index = bucket.items.findIndex(session => session.id === sessionId)
      if (index === -1) continue
      const previous = bucket.items[index]
      bucket.items[index] = {
        ...previous,
        ...patch,
        // time 需要深合并：patch 一般只带 {archived}，浅合并会顶掉 idle/viewed
        ...(patch.time ? { time: { ...previous.time, ...patch.time } } : {}),
      }
      bucket.contentRevision++
      bucket.touchedAt = Date.now()
      changed = true
    }
    if (changed) this.emit()
    return changed
  }

  /**
   * 本地字段补丁（重命名等乐观更新）。只改已有条目的字段，不动位置。
   * 返回是否命中并更新。
   */
  patch(key: SessionListBucketKey, sessionId: string, patch: Partial<ApiSession>): boolean {
    const bucket = this.buckets.get(bucketId(key))
    if (!bucket) return false
    const index = bucket.items.findIndex(session => session.id === sessionId)
    if (index === -1) return false
    bucket.items[index] = { ...bucket.items[index], ...patch }
    bucket.contentRevision++
    bucket.touchedAt = Date.now()
    this.emit()
    return true
  }

  /** 从指定桶移除（删除事件 / 归档迁移的源桶） */
  remove(key: SessionListBucketKey, sessionId: string): void {
    const bucket = this.buckets.get(bucketId(key))
    if (!bucket) return
    const index = bucket.items.findIndex(session => session.id === sessionId)
    const removed = index !== -1
    if (removed) bucket.items.splice(index, 1)
    // 无论是否在桶里都记墓碑：晚归的在途响应可能把它带回来
    bucket.tombstones.add(sessionId)
    bucket.touchedAt = Date.now()
    if (removed) {
      bucket.contentRevision++
      bucket.membershipRevision++
      this.emit()
    }
  }

  /**
   * 删除事件：该服务器下所有桶都移除该会话（含归档桶）。
   * 每个桶都记墓碑，挡住晚归的在途响应。
   */
  applyDeleted(serverId: string, sessionId: string): void {
    let changed = false
    for (const bucket of this.buckets.values()) {
      if (bucket.key.serverId !== serverId) continue
      bucket.tombstones.add(sessionId)
      const index = bucket.items.findIndex(session => session.id === sessionId)
      if (index !== -1) {
        bucket.items.splice(index, 1)
        bucket.contentRevision++
        bucket.membershipRevision++
        bucket.touchedAt = Date.now()
        changed = true
      }
    }
    if (changed) this.emit()
  }

  /**
   * 创建 / 更新事件：按会话的 directory 与归档态路由到对应桶。
   *
   * 子会话（有 parentID）不进列表：列表按 roots 拉，子会话归 childSessionStore。
   *
   * 内部临时会话（AI 重命名等）一律不进列表：若事件先于创建方登记到达、
   * 已被插进桶里，这里把它摘掉（含墓碑，挡住晚归的在途响应）。
   */
  applySessionChanged(serverId: string, session: ApiSession): void {
    if (isEphemeralSession(session.id)) {
      let changed = false
      for (const bucket of this.buckets.values()) {
        if (bucket.key.serverId !== serverId) continue
        bucket.tombstones.add(session.id)
        const index = bucket.items.findIndex(item => item.id === session.id)
        if (index !== -1) {
          bucket.items.splice(index, 1)
          bucket.contentRevision++
          bucket.membershipRevision++
          bucket.touchedAt = Date.now()
          changed = true
        }
      }
      if (changed) this.emit()
      return
    }
    if (session.parentID) return

    let dir = normalizeForComparison(session.directory)
    /**
     * 事件缺目录时不能直接按 '' 处理。
     *
     * 下面按桶目录过滤用的是「桶目录非空就必须与事件目录相等」，所以事件目录
     * 一旦是 ''，所有按目录分桶的侧栏桶都会被跳过 —— 这条增量被整条丢弃。
     * 而 `session.metadata.updated`（归档写在这里）/`session.moved` 的 payload
     * 都可能不带 location，事件级 location 也可能缺失。
     *
     * 实测后果：归档、恢复、改名这类「只带变更字段」的事件在侧栏不生效，
     * 要等下一次整桶重拉（或刷新页面）才同步。
     *
     * 兜底顺序：事件目录 → 该会话已在某个桶里的目录。
     */
    if (!dir) {
      for (const bucket of this.buckets.values()) {
        if (bucket.key.serverId !== serverId) continue
        const existing = bucket.items.find(item => item.id === session.id)
        if (!existing?.directory) continue
        dir = normalizeForComparison(existing.directory)
        if (dir) break
      }
    }
    const archived = Boolean(session.time?.archived)
    const view: SessionListView = archived ? 'archived' : 'active'
    let changed = false

    /**
     * 该会话在任意桶里的已知版本。
     *
     * 归档迁移会把条目从一个视图的桶摘掉、写进另一个视图的桶。新桶里原本没有
     * 这条记录，`writeIntoBucket` 无从合并 —— 残缺 payload（只有 metadata、
     * 没有 directory/title）就会把新条目的这些字段写成空值。所以先在旧桶里
     * 找到它，作为迁移时的合并基线。
     */
    let known: ApiSession | undefined
    for (const bucket of this.buckets.values()) {
      if (bucket.key.serverId !== serverId) continue
      const existing = bucket.items.find(item => item.id === session.id)
      if (existing) {
        known = existing
        break
      }
    }
    const incoming: ApiSession = known
      ? ({
          ...known,
          ...session,
          id: session.id,
          time: { ...known.time, ...(session.time ?? {}) },
          directory: session.directory || known.directory,
        } as ApiSession)
      : session

    for (const bucket of this.buckets.values()) {
      if (bucket.key.serverId !== serverId) continue

      // 全局桶（directory 为空）对所有目录生效；按目录的桶要求目录一致
      const bucketDir = normalizeForComparison(bucket.key.directory)
      if (bucketDir !== '' && bucketDir !== dir) continue

      const shouldBePresent = bucket.key.view === view
      if (!shouldBePresent) {
        // 归档态变了：从另一个视图的桶里摘掉。
        // D3：同时记墓碑，挡住此前针对该桶发出的、晚归的分页响应（响应里仍带着
        // 旧视图的这条会话）。没有墓碑时它会被 replace 写回，归档会话在活跃列表复活。
        bucket.tombstones.add(session.id)
        const index = bucket.items.findIndex(item => item.id === session.id)
        if (index !== -1) {
          bucket.items.splice(index, 1)
          bucket.contentRevision++
          bucket.membershipRevision++
          bucket.touchedAt = Date.now()
          changed = true
        }
        continue
      }

      // 会话确实属于该视图：清除此前可能残留的墓碑（例如取消归档 / 归档后恢复），
      // 否则晚归响应或后续写入会被墓碑挡掉，会话无法回到列表。
      bucket.tombstones.delete(session.id)
      // D15：用 loaded 判定「已加载过」；空桶也应接受增量
      if (!bucket.loaded) continue
      if (this.writeIntoBucket(bucket, incoming)) changed = true
    }

    if (changed) this.emit()
  }

  /** 更新分页上限（loadMore 后由列表记录） */
  setLoadedLimit(key: SessionListBucketKey, limit: number, hasMore: boolean): void {
    const bucket = this.buckets.get(bucketId(key))
    if (!bucket) return
    if (bucket.loadedLimit === limit && bucket.hasMore === hasMore) return
    bucket.loadedLimit = limit
    bucket.hasMore = hasMore
    // 渲染会按 loadedLimit 切片,版本要跟着变(否则细粒度订阅的组件不会重渲)
    bucket.contentRevision++
    bucket.touchedAt = Date.now()
    this.emit()
  }

  /** 服务器被移除时清理其所有桶，避免僵尸数据长期占内存 */
  dropServer(serverId: string): void {
    let changed = false
    for (const [id, bucket] of [...this.buckets.entries()]) {
      if (bucket.key.serverId === serverId) {
        this.buckets.delete(id)
        this.snapshotCache.delete(id)
        changed = true
      }
    }
    if (changed) {
      this.schedulePersist()
      this.emit()
    }
  }

  /** 单测用：清空全部 */
  reset(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    this.buckets.clear()
    this.snapshotCache.clear()
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(SIDEBAR_PERSIST_KEY)
    } catch {
      // ignore storage errors in restricted environments
    }
    this.emit()
  }

  /** 从 localStorage 同步水合侧栏标题快照（冷启动 0ms 首帧上屏） */
  hydrateFromStorage(): void {
    try {
      if (typeof localStorage === 'undefined') return
      const raw = localStorage.getItem(SIDEBAR_PERSIST_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) return

      for (const entry of parsed as PersistedSidebarBucket[]) {
        if (!entry || typeof entry.serverId !== 'string' || typeof entry.directory !== 'string') continue
        if (!Array.isArray(entry.items) || entry.items.length === 0) continue
        const key: SessionListBucketKey = {
          serverId: entry.serverId,
          directory: entry.directory,
          view: 'active',
          scope: 'sidebar',
        }
        if (this.buckets.has(bucketId(key))) continue
        const items: ApiSession[] = entry.items
          .filter(item => item && typeof item.id === 'string' && !isEphemeralSession(item.id))
          .slice(0, MAX_PERSISTED_ITEMS_PER_BUCKET)
          .map(
            item =>
              ({
                id: item.id,
                title: item.title ?? '',
                directory: item.directory ?? entry.directory,
                time: {
                  created: item.time?.created ?? 0,
                  updated: item.time?.updated ?? item.time?.created ?? 0,
                  ...(item.time?.idle !== undefined ? { idle: item.time.idle } : {}),
                },
              }) as ApiSession,
          )
        if (items.length === 0) continue
        const bucket = this.getOrCreate(key)
        bucket.items = sortSessionsByAnchor(items)
        bucket.loadedLimit = MAX_PERSISTED_ITEMS_PER_BUCKET
        bucket.hasMore = Boolean(entry.hasMore)
        // fetchedAt = 1：标记为陈旧种子，首帧零等待展示标题，挂载后后台静默刷新最新列表
        bucket.fetchedAt = 1
        bucket.loaded = true
        bucket.contentRevision = 1
        bucket.touchedAt = typeof entry.touchedAt === 'number' ? entry.touchedAt : Date.now()
      }
    } catch {
      // 存储损坏或不可用时静默忽略，回退正常网络拉取
    }
  }

  private schedulePersist(): void {
    if (typeof localStorage === 'undefined') return
    if (this.persistTimer) clearTimeout(this.persistTimer)
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.persistSidebarBuckets()
    }, PERSIST_DEBOUNCE_MS)
  }

  private persistSidebarBuckets(): void {
    try {
      if (typeof localStorage === 'undefined') return
      const sidebarBuckets = [...this.buckets.values()]
        .filter(b => b.key.scope === 'sidebar' && b.key.view === 'active' && b.key.directory && b.items.length > 0)
        .sort((a, b) => b.touchedAt - a.touchedAt)
        .slice(0, MAX_PERSISTED_BUCKETS)

      const payload: PersistedSidebarBucket[] = sidebarBuckets.map(b => ({
        serverId: b.key.serverId,
        directory: b.key.directory!,
        hasMore: b.hasMore,
        touchedAt: b.touchedAt,
        items: b.items.slice(0, MAX_PERSISTED_ITEMS_PER_BUCKET).map(s => ({
          id: s.id,
          title: s.title,
          directory: s.directory,
          time: {
            created: s.time?.created,
            updated: s.time?.updated,
            ...(s.time?.idle !== undefined ? { idle: s.time.idle } : {}),
          },
        })),
      }))
      localStorage.setItem(SIDEBAR_PERSIST_KEY, JSON.stringify(payload))
    } catch {
      // 隐私模式或配额满时静默忽略
    }
  }

  /**
   * 把一个会话写进桶（去重 + 版本语义）。返回内容是否真的变了。
   * 已存在则就地替换（位置不变）；否则按锚点插入到正确位置。
   */
  private writeIntoBucket(bucket: Bucket, session: ApiSession): boolean {
    if (isEphemeralSession(session.id)) return false
    const stripped = stripSessionListDetails(session)
    const index = bucket.items.findIndex(item => item.id === session.id)

    if (index === -1) {
      bucket.items = insertSessionByAnchor(bucket.items, stripped)
      bucket.membershipRevision++
    } else {
      /**
       * 增量事件常常是**残缺对象**（只带变更字段）：
       *   - `session.metadata.updated`：只有 metadata
       *   - `session.moved`：只有 location / projectID
       *   - 缺 location 的 `session.created`
       * 直接整条替换会把这些字段冲成 undefined/''，于是：
       *   - `time.archived` 被清掉 → 归档的会话留在活跃列表 / 恢复的不回来；
       *   - `directory` 变空 → 之后所有按目录路由的事件都落不进这个桶
       *     （标题永久不更新，直到整桶重拉）。
       *
       * 因此按字段合并：只覆盖事件里真的带了的字段。
       */
      const merged: ApiSession = {
        ...bucket.items[index],
        ...stripped,
        id: stripped.id,
        // time 是嵌套对象，需要深合并，否则 {archived} 会顶掉 created/updated/idle
        time: { ...bucket.items[index].time, ...(stripped.time ?? {}) } as ApiSession['time'],
        // 目录只在事件确实给出时才改，避免残缺 payload 把它清空
        directory: stripped.directory || bucket.items[index].directory,
      }
      if (isSameSessionSummary(bucket.items[index], merged)) return false
      // 就地替换：位置不动
      bucket.items[index] = merged
    }

    bucket.contentRevision++
    bucket.touchedAt = Date.now()
    this.pruneBucketSize(bucket)
    return true
  }

  private pruneBucketSize(bucket: Bucket): void {
    if (bucket.items.length <= MAX_SESSIONS_PER_BUCKET) return
    // 超出上限时丢末尾（按偏好排序后末尾是最不需要的）
    bucket.items = bucket.items.slice(0, MAX_SESSIONS_PER_BUCKET)
  }

  private pruneIfNeeded(): void {
    if (this.buckets.size <= MAX_BUCKETS) return
    // 按 touchedAt 淘汰最久未使用的桶
    const entries = [...this.buckets.entries()].sort((a, b) => a[1].touchedAt - b[1].touchedAt)
    const excess = this.buckets.size - MAX_BUCKETS
    for (let i = 0; i < excess; i++) {
      this.buckets.delete(entries[i][0])
      this.snapshotCache.delete(entries[i][0])
    }
  }
}

/** 轻量比较：只比较列表渲染会读的字段，避免无谓的 emit 与重渲染 */
function isSameSessionSummary(a: ApiSession, b: ApiSession): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.directory === b.directory &&
    a.time?.updated === b.time?.updated &&
    a.time?.archived === b.time?.archived &&
    a.parentID === b.parentID
  )
}

export const sessionListIndexStore = new SessionListIndexStore()

export type { SessionListIndexStore }
