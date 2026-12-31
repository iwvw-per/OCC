// ============================================
// timeline 共享核心入口
// ============================================
//
// 把纯逻辑与存储格式集中在这里导出，供两类宿主共用：
//   - OpenCode 插件宿主：`plugins/timeline/index.ts`（经 `ctx.storage`）
//   - mcode 宿主：`scripts/mcode-bridge.mjs` / MCP 工具 / Hooks（经文件存储）
//
// 宿主只负责适配（存储实现、通知通道、工具注册），校验 / 进度 / 提示词 /
// 视图归一化必须来自同一份代码，避免双端算法漂移。

export type {
  Annotation,
  AnnotationControl,
  AnnotationTarget,
  IntervalReport,
  Measure,
  Mode,
  Priority,
  ProgressPart,
  ProgressParts,
  SessionTimeline,
  Status,
  Task,
  TaskPatch,
  TaskRevision,
  TimelineView,
  Tree,
} from './types.ts'
export { LIMITS, MODES, PRIORITIES, STATUSES, isMode, isPriority, isStatus } from './types.ts'

export { TreeError, createTree, leafTasks, patchTasks, priorityLabel, recordHistory, unfinishedTopLevel } from './tree.ts'

export {
  PROGRESS_STATES,
  countLeaves,
  emptyProgressParts,
  enforceLimits,
  formatPercent,
  measureAll,
  measureTree,
} from './progress.ts'
export type { ProgressState } from './progress.ts'

export {
  CONFIG_KEY,
  CONFIG_LIMITS,
  DEFAULT_CONFIG,
  LANGUAGES,
  PROGRESS_PRECISIONS,
  formatPeriod,
  normalizeConfig,
  validateConfig,
  validatePeriods,
} from './config.ts'
export type { Language, ProgressPrecision, TimelineConfig } from './config.ts'

export { PLANNING_PROMPT, REMINDER_TEMPLATE, renderContextSummary, renderReminder } from './prompts.ts'

export {
  CONFIG_STORAGE_KEY,
  KEY_PREFIX,
  findTree,
  normalizeTimeline,
  readConfig,
  readTimeline,
  removeTimeline,
  storageKey,
  withSessionLock,
  writeConfig,
  writeTimeline,
} from './storage.ts'
export type { StorageLike } from './storage.ts'

export { listTrees, patchTree, selectTree, startTree } from './tools.ts'
export type { TimelineRepository, ToolResult } from './tools.ts'

export {
  annotate,
  completeTask,
  readView,
  replyAnnotation,
  requestControl,
  saveReport,
  setPriority,
  toView,
} from './writes.ts'
export type { WriteResult } from './writes.ts'
