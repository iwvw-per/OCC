import type { ProgressState } from './taskTreeProgress'

export const PART_TONE: Record<ProgressState, string> = {
  done: 'bg-success-100',
  active: 'bg-info-100',
  blocked: 'bg-danger-100',
  pending: 'bg-fill-200',
}

export const PROGRESS_FILL_CLASS = 'timeline-progress-fill'