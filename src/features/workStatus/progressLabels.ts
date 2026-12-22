import type { ProgressState } from './taskTreeProgress'

export const PART_LABEL_KEY: Record<ProgressState, string> = {
  done: 'workStatus.timeline.status.done',
  active: 'workStatus.timeline.status.active',
  blocked: 'workStatus.timeline.status.blocked',
  pending: 'workStatus.timeline.status.pending',
}
