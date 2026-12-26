import { captureActiveTextSelection, type TextSelectionSnapshot } from '../utils/textSelection'

export interface TextSelectionState {
  text: string
  hasSelection: boolean
  editable: boolean
  readOnly: boolean
  isTerminal: boolean
  insideChatPane: boolean
}

const EMPTY_STATE: TextSelectionState = {
  text: '',
  hasSelection: false,
  editable: false,
  readOnly: false,
  isTerminal: false,
  insideChatPane: false,
}

type Listener = () => void

function sameState(a: TextSelectionState, b: TextSelectionState): boolean {
  return (
    a.text === b.text &&
    a.hasSelection === b.hasSelection &&
    a.editable === b.editable &&
    a.readOnly === b.readOnly &&
    a.isTerminal === b.isTerminal &&
    a.insideChatPane === b.insideChatPane
  )
}

class TextSelectionStore {
  private state: TextSelectionState = EMPTY_STATE
  private listeners = new Set<Listener>()
  private detachFns: Array<() => void> = []
  private refCount = 0
  private frameId: number | null = null

  getSnapshot = (): TextSelectionState => this.state

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  attach(): () => void {
    this.refCount++
    if (this.refCount === 1) this.start()
    let released = false
    return () => {
      if (released) return
      released = true
      this.refCount--
      if (this.refCount === 0) this.stop()
    }
  }

  refresh(): void {
    this.updateFromSnapshot(captureActiveTextSelection())
  }

  private updateFromSnapshot(snapshot: TextSelectionSnapshot): void {
    const next: TextSelectionState = {
      text: snapshot.text,
      hasSelection: snapshot.hasSelection,
      editable: snapshot.editable,
      readOnly: snapshot.readOnly,
      isTerminal: snapshot.isTerminal,
      insideChatPane: snapshot.insideChatPane,
    }
    if (sameState(this.state, next)) return
    this.state = next
    this.listeners.forEach(listener => listener())
  }

  private scheduleRefresh = (): void => {
    if (this.frameId !== null) return
    this.frameId = requestAnimationFrame(() => {
      this.frameId = null
      this.refresh()
    })
  }

  private start(): void {
    document.addEventListener('selectionchange', this.scheduleRefresh)
    document.addEventListener('mouseup', this.scheduleRefresh, true)
    document.addEventListener('keyup', this.scheduleRefresh, true)
    document.addEventListener('input', this.scheduleRefresh, true)
    this.detachFns = [
      () => document.removeEventListener('selectionchange', this.scheduleRefresh),
      () => document.removeEventListener('mouseup', this.scheduleRefresh, true),
      () => document.removeEventListener('keyup', this.scheduleRefresh, true),
      () => document.removeEventListener('input', this.scheduleRefresh, true),
    ]
    this.refresh()
  }

  private stop(): void {
    if (this.frameId !== null) {
      cancelAnimationFrame(this.frameId)
      this.frameId = null
    }
    this.detachFns.forEach(detach => detach())
    this.detachFns = []
    if (this.state !== EMPTY_STATE) {
      this.state = EMPTY_STATE
      this.listeners.forEach(listener => listener())
    }
  }
}

export const textSelectionStore = new TextSelectionStore()
