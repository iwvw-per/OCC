import { useEffect, useSyncExternalStore } from 'react'
import { textSelectionStore } from '../store/textSelectionStore'

export function useTextSelection() {
  const state = useSyncExternalStore(textSelectionStore.subscribe, textSelectionStore.getSnapshot)
  useEffect(() => textSelectionStore.attach(), [])
  return state
}
