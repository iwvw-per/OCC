import { isSameDirectory } from './directoryUtils'

export interface WorktreeRemovalPlanInput {
  directory: string
  rootDirectory: string | null | undefined
  currentDirectory: string | null | undefined
  changedCount: number | undefined
  forceConfirmed: boolean
}

export interface WorktreeRemovalPlan {
  isRoot: boolean
  dirty: boolean
  dirtyCount: number | null
  needsForceConfirm: boolean
  canRemove: boolean
  navigateBackToRoot: boolean
}

export function evaluateWorktreeRemoval(input: WorktreeRemovalPlanInput): WorktreeRemovalPlan {
  const isRoot = !!input.rootDirectory && isSameDirectory(input.directory, input.rootDirectory)
  const dirtyCount = input.changedCount !== undefined && input.changedCount >= 0 ? input.changedCount : null
  const dirty = dirtyCount !== null && dirtyCount > 0
  const needsForceConfirm = dirty || dirtyCount === null
  const canRemove = !isRoot && (!needsForceConfirm || input.forceConfirmed)
  const navigateBackToRoot =
    !!input.rootDirectory &&
    !!input.currentDirectory &&
    isSameDirectory(input.currentDirectory, input.directory) &&
    !isSameDirectory(input.currentDirectory, input.rootDirectory)

  return {
    isRoot,
    dirty,
    dirtyCount,
    needsForceConfirm,
    canRemove,
    navigateBackToRoot,
  }
}
