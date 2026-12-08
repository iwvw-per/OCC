import { useEffect, useId, useRef } from 'react'

const BACK_CLOSE_STATE_KEY = '__occBackClose'

interface BackCloseEntry {
  id: string
  onClose: () => void
}

let stack: BackCloseEntry[] = []
let historyEntryActive = false
let ignoreNextPopState = false
let cleanupInProgress = false
let cleanupTimer: number | null = null
let cleanupSafetyTimer: number | null = null
let listenerAttached = false
let pushedHash: string | null = null
let activeOverlayHash: string | null = null
let pendingRestoreHash: string | null = null

function isBackCloseState(state: unknown): boolean {
  return !!state && typeof state === 'object' && BACK_CLOSE_STATE_KEY in state
}

function clearCleanupTimer() {
  if (cleanupTimer === null) return
  window.clearTimeout(cleanupTimer)
  cleanupTimer = null
}

function clearCleanupSafetyTimer() {
  if (cleanupSafetyTimer === null) return
  window.clearTimeout(cleanupSafetyTimer)
  cleanupSafetyTimer = null
}

/**
 * 路由通过 replaceState 改写当前 hash 时调用。
 * 若当前位于弹层/抽屉的守卫历史项上，记录最新 hash，确保回收守卫项或侧滑关闭弹层后
 * 底层历史项同步保持最新 hash，而不会回弹到打开弹层前的旧会话。
 */
export function notifyBackCloseHashReplaced(newHash: string) {
  if (historyEntryActive && isBackCloseState(window.history.state)) {
    activeOverlayHash = newHash
  }
}

/**
 * 弹层主动关闭、正在用 history.back() 回收守卫项期间返回 true，
 * 供路由层跳过这 1 tick 内的瞬态 hashchange（避免闪回旧会话）。
 */
export function isBackCloseCleanupInProgress(): boolean {
  return cleanupInProgress
}

function pushBackCloseState() {
  // 校验真实 history.state：若期间被外部导航顶掉，必须重新推入守卫项，
  // 否则 historyEntryActive 残留 true 会导致后续弹层失去返回拦截。
  if (historyEntryActive && isBackCloseState(window.history.state)) return
  const currentState = window.history.state
  const nextState = currentState && typeof currentState === 'object' ? { ...currentState } : {}
  const currentHash = window.location.hash
  window.history.pushState({ ...nextState, [BACK_CLOSE_STATE_KEY]: true }, '')
  historyEntryActive = true
  pushedHash = currentHash
  activeOverlayHash = currentHash
}

function restoreHashIfChanged(targetHash: string | null) {
  if (targetHash !== null && window.location.hash !== targetHash) {
    window.history.replaceState(window.history.state, '', targetHash)
  }
}

function closeTopEntry() {
  const entry = stack.at(-1)
  if (!entry) return

  const shouldKeepBackEntry = stack.length > 1
  entry.onClose()

  if (shouldKeepBackEntry) {
    window.setTimeout(() => {
      if (stack.length > 0) pushBackCloseState()
    }, 0)
  }
}

function handlePopState(event: PopStateEvent) {
  if (ignoreNextPopState) {
    ignoreNextPopState = false
    clearCleanupSafetyTimer()
    const restoreHash = pendingRestoreHash
    pendingRestoreHash = null
    pushedHash = null
    activeOverlayHash = null
    restoreHashIfChanged(restoreHash)
    cleanupInProgress = false
    return
  }

  if (isBackCloseState(event.state)) {
    historyEntryActive = stack.length > 0
    return
  }

  const restoreHash = activeOverlayHash !== null && activeOverlayHash !== pushedHash ? activeOverlayHash : null
  historyEntryActive = false
  pushedHash = null
  activeOverlayHash = null

  if (stack.length > 0) {
    // 用户在弹层打开期间切换过会话/主机再侧滑关闭弹层：
    // 浏览器退回到底层历史项后会把 URL 变回旧 hash，这里立刻恢复为最新 hash。
    restoreHashIfChanged(restoreHash)
    closeTopEntry()
  }
}

function ensurePopStateListener() {
  if (listenerAttached) return
  window.addEventListener('popstate', handlePopState)
  listenerAttached = true
}

function scheduleHistoryEntryCleanup() {
  clearCleanupTimer()
  cleanupTimer = window.setTimeout(() => {
    cleanupTimer = null
    if (stack.length > 0 || !historyEntryActive) return

    if (!isBackCloseState(window.history.state)) {
      // 守卫项已被外部导航顶掉：重置内部标志，防止后续弹层无法再推入守卫项
      historyEntryActive = false
      pushedHash = null
      activeOverlayHash = null
      return
    }

    const latestHash = activeOverlayHash ?? window.location.hash
    pendingRestoreHash = latestHash !== pushedHash ? latestHash : null
    cleanupInProgress = pendingRestoreHash !== null
    ignoreNextPopState = true
    historyEntryActive = false

    if (cleanupInProgress) {
      clearCleanupSafetyTimer()
      // 兜底：若宿主环境未触发 popstate，防止 cleanupInProgress 永久卡住
      cleanupSafetyTimer = window.setTimeout(() => {
        cleanupSafetyTimer = null
        cleanupInProgress = false
        ignoreNextPopState = false
        const restoreHash = pendingRestoreHash
        pendingRestoreHash = null
        pushedHash = null
        activeOverlayHash = null
        restoreHashIfChanged(restoreHash)
      }, 200)
    }

    window.history.back()
  }, 0)
}

/** 仅供单元测试重置模块级状态 */
export function resetBackCloseStateForTest() {
  clearCleanupTimer()
  clearCleanupSafetyTimer()
  stack = []
  historyEntryActive = false
  ignoreNextPopState = false
  cleanupInProgress = false
  pushedHash = null
  activeOverlayHash = null
  pendingRestoreHash = null
}

export function useBackClose(isOpen: boolean, onClose: () => void) {
  const id = useId()
  const onCloseRef = useRef(onClose)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!isOpen) return

    clearCleanupTimer()
    ensurePopStateListener()
    stack = stack.filter(entry => entry.id !== id)
    stack.push({ id, onClose: () => onCloseRef.current() })
    pushBackCloseState()

    return () => {
      stack = stack.filter(entry => entry.id !== id)
      if (stack.length === 0) scheduleHistoryEntryCleanup()
    }
  }, [id, isOpen])
}
