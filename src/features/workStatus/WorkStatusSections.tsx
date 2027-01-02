// ============================================
// WorkStatus sections — 各板块实现
// ============================================
//
// 每个板块在无内容时返回 null，面板因此向顶部收拢，而不是为空气留位置。
//
// 数据全部复用既有 store / hook：不新增轮询，MCP 与 Skills 走一次性懒加载。

import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { NativeTooltip, Spinner, Switch } from '../../components/ui'
import {
  CheckIcon,
  ChevronRightIcon,
  CircleIcon,
  ClockIcon,
  DatabaseIcon,
  FoldersIcon,
  GitBranchIcon,
  TodoListIcon,
  PinIcon,
  McpIcon,
  BlocksIcon,
  UsageIcon,
  BotIcon,
  TerminalIcon,
} from '../../components/Icons'
import { getDirectoryName } from '../../utils/directoryUtils'
import { formatCost, formatDuration, formatNumber as formatTokens } from '../../utils/formatUtils'
import { sessionKeyToSessionId } from '../../utils/sessionKey'
import { useMessages } from '../../store/messageStoreHooks'
import { useTodos } from '../../store/todoStore'
import { useChildSessions, type ChildSessionInfo } from '../../store/childSessionStore'
import { pinnedMessagesStore, usePinnedMessages } from '../../store/pinnedMessagesStore'
import { useSessionStatsFor } from '../../hooks/useSessionStatsFor'
import { useSessionTurnStats } from '../../hooks/useSessionTurnStats'
import { useVcsInfo } from '../../hooks/useVcsInfo'
import { getMcpStatus, connectMcpServer, disconnectMcpServer } from '../../api/mcp'
import { getHarnessId } from '../../api/harness/registry'
import { getMcodeMemoryStatus } from '../../api/mcodeAdmin'
import {
  getSessionActivity,
  getSessionPeekContext,
  listSessionInputSummaries,
  listSessionSources,
} from '../../api/session'
import { getPluginStatus, invalidatePluginStatus } from '../../api/plugin'
import {
  WorkStatusCollapsibleSection,
  WorkStatusExpandableList,
  WorkStatusMeter,
  WorkStatusRow,
  WorkStatusRowAction,
  WorkStatusRows,
  WorkStatusSection,
  WorkStatusValue,
  WORK_STATUS_SCROLL_ROWS,
} from './WorkStatusPrimitives'
import { collectBackgroundJobs, excludeRegisteredSubagentJobs, type BackgroundJob } from './backgroundJobs'
import { summarizeTaskProgress, type TaskProgress } from './taskProgress'
import { BackgroundJobDialog } from './BackgroundJobDialog'
import { SubagentDialog } from './SubagentDialog'
import { useSessionNavigation } from '../../contexts/SessionNavigationContext'
import { useLiveBackgroundJobs } from '../../store/backgroundJobStore'
import { layoutStore } from '../../store/layoutStore'
import { useReconcileRunningShells } from '../../hooks/useReconcileRunningShells'
import { useReconcileBackgroundJobs } from '../../hooks/useReconcileBackgroundJobs'
import type { MCPStatus } from '../../types/api/mcp'
import type { PluginStatus } from '../../types/api/plugin'
import type { TodoItem } from '../../types/api/event'

export interface WorkStatusSectionContext {
  sessionId: string | null
  directory?: string
  serverId?: string
  contextLimit: number
  onScrollToMessage: (messageId: string) => void
  /** 面板上的「压缩」按钮:在后台触发压缩命令,不打断当前正在生成的轮次(缺省时不渲染该按钮) */
  onCompact?: () => void
}

// ─── 会话：上下文占用 + 成本 ──────────────────

export const WorkStatusSessionSection = memo(function WorkStatusSessionSection({
  sessionId,
  contextLimit,
  onCompact,
}: WorkStatusSectionContext) {
  const { t } = useTranslation('chat')
  /**
   * 不兜底默认窗口：实测某模型真实窗口 1000000，旧的 200000 兜底会让
   * 百分比虚高 5 倍。窗口未知时 `contextPercent` 为 null，这里显示「—」。
   */
  const stats = useSessionStatsFor(sessionId, contextLimit > 0 ? contextLimit : 0)
  // contextUsed 为 null 表示服务端还没给出实测值 —— 显示「—」，不做字符估算
  const hasUsage = stats.contextUsed != null && stats.contextUsed > 0
  const percent = hasUsage ? stats.contextPercent : null
  const cost = stats.totalCost > 0 ? stats.totalCost : null

  const rounded = percent === null ? null : Math.round(percent)
  const compactButton = onCompact ? (
    <WorkStatusRowAction onClick={onCompact} ariaLabel={t('workStatus.context.compactAriaLabel')}>
      {t('workStatus.context.compact')}
    </WorkStatusRowAction>
  ) : null
  const meterColor =
    rounded === null
      ? 'hsl(var(--success-100))'
      : rounded >= 90
        ? 'hsl(var(--danger-100))'
        : rounded >= 70
          ? 'hsl(var(--warning-100))'
          : 'hsl(var(--success-100))'

  // 标题常驻：新会话 / 空白窗口还没有 token 用量，但「会话」这一段仍要可辨识，
  // 否则刚开面板会像缺了一块。用量行与进度条则只在有数据时出现。
  return (
    <WorkStatusSection title={t('workStatus.section.session')} icon={<DatabaseIcon size={13} />}>
      {hasUsage ? (
        <>
          <WorkStatusRow
            label={
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <span className="truncate">{t('workStatus.context.label')}</span>
                <span className="inline-flex h-4 shrink-0 items-center rounded-md bg-tint-strong px-1.5 text-ui-xs font-mono leading-none tabular-nums text-text-300">
                  {percent === null ? '\u2014' : `${Math.min(percent, 999).toFixed(1)}%`}
                </span>
                {cost !== null ? (
                  <span className="shrink-0 text-ui-xs font-mono tabular-nums text-text-400">
                    {formatCost(cost)}
                  </span>
                ) : null}
              </span>
            }
            value={compactButton}
          />
          <WorkStatusMeter percent={percent ?? 0} color={meterColor} />
        </>
      ) : (
        <WorkStatusRow
          label={
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <span className="truncate">{t('workStatus.context.label')}</span>
              <span className="inline-flex h-4 shrink-0 items-center rounded-md bg-tint-strong px-1.5 text-ui-xs font-mono leading-none tabular-nums text-text-400">
                {contextLimit > 0 ? `\u2014 / ${formatTokens(contextLimit)}` : '\u2014'}
              </span>
            </span>
          }
          value={compactButton}
        />
      )}
    </WorkStatusSection>
  )
})

// ─── 项目：名称 + 分支 ────────────────────────

export const WorkStatusProjectSection = memo(function WorkStatusProjectSection({
  directory,
  serverId,
}: WorkStatusSectionContext) {
  const { t } = useTranslation('chat')
  const { vcsInfo, isLoading } = useVcsInfo(directory, serverId)
  const projectLabel = directory ? getDirectoryName(directory) : null
  const branch = vcsInfo?.branch?.trim() || null
  // 非 git 仓库时 vcsInfo 已返回（branch 为 null），此时不再是「加载中」。
  // 只有首次、尚无任何结果时才显示转圈，避免轮询期间一直闪。
  const showLoading = isLoading && vcsInfo === null

  const handleOpenWorktree = useCallback(() => {
    layoutStore.addWorktreeTab('right')
  }, [])

  if (!projectLabel && !branch && !showLoading) return null

  return (
    <WorkStatusSection title={t('workStatus.section.project')} icon={<FoldersIcon size={13} />} summary={projectLabel}>
      {branch || showLoading ? (
        <WorkStatusRow
          icon={<GitBranchIcon size={13} />}
          className={branch ? 'group/branch' : undefined}
          onClick={branch ? handleOpenWorktree : undefined}
          ariaLabel={branch ? t('workStatus.project.openWorktrees') : undefined}
          label={
            branch ? (
              <NativeTooltip>
                <span className="font-mono" title={t('workStatus.project.openWorktrees')}>
                  {branch}
                </span>
              </NativeTooltip>
            ) : (
              <Spinner size="xs" tone="muted" />
            )
          }
          value={
            branch ? (
              <ChevronRightIcon
                size={12}
                className="text-text-400 opacity-0 transition-opacity duration-150 group-hover/branch:opacity-100 group-focus-visible/branch:opacity-100"
              />
            ) : undefined
          }
        />
      ) : null}
    </WorkStatusSection>
  )
})

// ─── 轮次统计 ─────────────────────────────────

export const WorkStatusTurnStatsSection = memo(function WorkStatusTurnStatsSection({
  sessionId,
}: WorkStatusSectionContext) {
  const { t } = useTranslation('chat')
  const stats = useSessionTurnStats(sessionId)
  if (stats.turns === 0 && stats.steps === 0) return null

  return (
    <WorkStatusCollapsibleSection
      title={t('workStatus.section.turnStats')}
      icon={<UsageIcon size={13} />}
      id="turnStats"
      summary={t('workStatus.turnStats.summary', { turns: stats.turns, steps: stats.steps })}
    >
      <WorkStatusRows>
        <WorkStatusRow
          label={t('workStatus.turnStats.modelTime')}
          value={stats.modelMs > 0 ? formatDuration(stats.modelMs) : '—'}
        />
        <WorkStatusRow
          label={t('workStatus.turnStats.toolTime')}
          value={stats.toolMs > 0 ? formatDuration(stats.toolMs) : '—'}
        />
        <WorkStatusRow
          label={t('workStatus.turnStats.ttft')}
          value={stats.ttftMs !== null ? formatDuration(stats.ttftMs) : '—'}
        />
        <WorkStatusRow
          label={t('workStatus.turnStats.tps')}
          value={stats.tokensPerSec !== null ? `${stats.tokensPerSec.toFixed(1)} tok/s` : '—'}
        />
        <WorkStatusRow
          label={t('workStatus.turnStats.cacheHit')}
          value={stats.cacheHitPercent !== null ? `${Math.round(stats.cacheHitPercent)}%` : '—'}
        />
      </WorkStatusRows>
    </WorkStatusCollapsibleSection>
  )
})

// ─── 子代理 ───────────────────────────────────

export const WorkStatusSubagentsSection = memo(function WorkStatusSubagentsSection({
  sessionId,
  directory,
  serverId,
  onScrollToMessage,
}: WorkStatusSectionContext) {
  const { t } = useTranslation('chat')
  const children = useChildSessions(sessionId)
  /** 正在查看详情的子代理；null = 弹窗关闭 */
  const [detailChild, setDetailChild] = useState<ChildSessionInfo | null>(null)
  const { navigateToSession, openSessionInSplit } = useSessionNavigation()

  // 已完成（idle）折叠成一组：跑完的子代理会不断堆积，平铺会把进行中的挤下去。
  // error 留在进行中组：失败是需要被看见的，不藏进收起的组里。
  const { active, completed } = useMemo(() => {
    const active: ChildSessionInfo[] = []
    const completed: ChildSessionInfo[] = []
    for (const child of children) {
      if (child.status === 'idle') completed.push(child)
      else active.push(child)
    }
    // 执行时间线：进行中按开始时间正序，已完成按结束时间倒序（最近结束的在最上面）。
    active.sort((a, b) => a.createdAt - b.createdAt)
    completed.sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt))
    return { active, completed }
  }, [children])

  /**
   * 打开子会话。
   *
   * 必须在早退之前声明：`children.length === 0` 时组件返回 null，
   * 若把 hook 放在早退之后，有子代理和没有子代理的两次渲染 hook 数量不同，
   * React 会直接抛错（rules-of-hooks）。
   */
  const handleOpenSession = useCallback(
    (childId: string) => {
      // 优先分屏（保留当前会话在视野里）；分屏不可用时退回主区域跳转
      if (!openSessionInSplit?.(childId, directory)) navigateToSession(childId, directory)
    },
    [directory, navigateToSession, openSessionInSplit],
  )

  if (children.length === 0) return null

  const runningCount = active.filter(child => child.status === 'running').length

  /**
   * 弹窗里的子代理跟随最新状态刷新，而不是保留打开那一刻的快照 ——
   * 打开时还在跑的子代理会结束，状态要跟着变。
   */
  const activeDetail = detailChild ? (children.find(child => child.id === detailChild.id) ?? detailChild) : null

  const orderedChildren = [...active, ...completed]

  const renderRow = (child: ChildSessionInfo) => (
    <WorkStatusRow
      key={child.id}
      onClick={() => setDetailChild(child)}
      muted={child.status === 'idle'}
      ariaLabel={t('workStatus.subagent.openDetail', { title: child.title })}
      leading={
        child.status === 'running' ? (
          <Spinner size="xs" tone="accent" variant="ring" />
        ) : (
          <span
            aria-hidden="true"
            className={
              child.status === 'error'
                ? 'inline-block size-1.5 shrink-0 rounded-full bg-danger-100'
                : 'inline-block size-1.5 shrink-0 rounded-full bg-text-400/45'
            }
          />
        )
      }
      label={
        <NativeTooltip>
          <span className="min-w-0 truncate text-left" title={child.title}>
            {child.title}
          </span>
        </NativeTooltip>
      }
      value={
        child.status === 'running' ? (
          <WorkStatusValue tone="info">{t('workStatus.subagent.working')}</WorkStatusValue>
        ) : child.status === 'error' ? (
          <WorkStatusValue tone="error">{t('workStatus.subagent.failed')}</WorkStatusValue>
        ) : child.executionStatus === 'aborted' || child.executionStatus === 'interrupted' ? (
          <WorkStatusValue tone="muted">{t('workStatus.subagent.interrupted')}</WorkStatusValue>
        ) : (
          <WorkStatusValue tone="muted">{t('workStatus.subagent.done')}</WorkStatusValue>
        )
      }
    />
  )

  return (
    <>
      <WorkStatusCollapsibleSection
        title={t('workStatus.section.subagents')}
        icon={<BotIcon size={13} />}
        id="subagents"
        summary={runningCount > 0 ? `${runningCount}/${children.length}` : String(children.length)}
      >
        <WorkStatusExpandableList items={orderedChildren} renderItem={renderRow} minVisible={active.length} />
      </WorkStatusCollapsibleSection>

      <SubagentDialog
        child={activeDetail}
        directory={directory}
        serverId={serverId}
        onClose={() => setDetailChild(null)}
        onScrollToMessage={onScrollToMessage}
        onOpenSession={handleOpenSession}
      />
    </>
  )
})

// ─── 后台任务 ─────────────────────────────────

/**
 * 后台任务（shell / subagent）。
 *
 * v2 没有查询后台任务的 HTTP 端点，只能从消息流推导（见 backgroundJobs.ts）。
 * 这里刻意**不**直接用 `useMessages`：流式时 messages 每帧换新数组，而
 * `collectBackgroundJobs` 要遍历全部消息，长会话里会变成每帧 O(7000)。
 * 改为先按「消息条数 + 最后一条消息 id」做粗筛，只在条数变化或出现完成通知时重算。
 */
export const WorkStatusBackgroundJobsSection = memo(function WorkStatusBackgroundJobsSection({
  sessionId,
  directory,
  serverId,
  onScrollToMessage,
}: WorkStatusSectionContext) {
  const { t } = useTranslation('chat')
  const messages = useMessages(sessionId)
  const live = useLiveBackgroundJobs(sessionId)
  /** 正在查看详情的任务；null = 弹窗关闭 */
  const [detailJob, setDetailJob] = useState<BackgroundJob | null>(null)
  /**
   * 只在「任务集合可能变了」时重算。
   *
   * 流式时 messages 每帧换新数组，而 `collectBackgroundJobs` 要遍历全部消息
   * （长会话实测 7000 条）。用 `{条数, 最后一条 id, 实时表大小}` 作为缓存键：
   * 条数不变就说明没有新的工具调用、也没有新的完成通知。
   *
   * ⚠️ 实时表的大小不够：同一个任务从 running 变 completed 时大小不变，
   * 状态却变了。把「状态序列」也压进键里，状态变化才不会被缓存吞掉。
   */
  const liveSignature = useMemo(() => {
    if (live.size === 0) return ''
    const parts: string[] = []
    for (const [id, job] of live) parts.push(`${id}:${job.status}`)
    return parts.join(',')
  }, [live])
  const jobsKey = `${messages.length}:${messages[messages.length - 1]?.info.id ?? ''}:${liveSignature}`
  const allJobs = useMemo(
    () => collectBackgroundJobs(messages, live),
    // 只用粗筛键：messages 引用每帧都变，放进依赖等于每帧重算
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [jobsKey],
  )

  /**
   * 消息流能证明是后台任务的 id。
   *
   * 校正时必须用它做白名单：`shell.list` 分不出前后台，直接拿来建条目会把
   * 正在执行的前台命令也列进面板（实测 `sleep 12; ...` 会占满面板）。
   */
  const derivedJobIds = useMemo(() => new Set(allJobs.map(job => job.id)), [allJobs])
  useReconcileRunningShells(sessionId, directory, serverId, derivedJobIds)
  // 服务端 Job registry 是权威源(含五种 kind 与终态):优先用它校正,
  // 上面的 shell.list 校正保留给「旧服务端没有 /api/experimental/job」的降级路径。
  useReconcileBackgroundJobs(sessionId, serverId)

  /**
   * 子代理去重。
   *
   * 转到后台的子代理会同时进「子代理」板块(childSessionStore,按子会话 id)
   * 与这里(collectBackgroundJobs 的 kind='subagent')。它已有专门的板块,
   * 这里把「已注册为子会话」的后台子代理过滤掉,避免同一个会话在两处各列一行。
   *
   * 保留没有对应子会话记录的子代理:OMO 后台子代理可能先发事件、后注册,
   * 那种窗口里若一并过滤,任务会两个板块都不显示。
   */
  const childSessions = useChildSessions(sessionId)
  const backgroundSubagentIds = useMemo(
    () => new Set(childSessions.map(child => sessionKeyToSessionId(child.id))),
    [childSessions],
  )
  const jobs = useMemo(
    () => excludeRegisteredSubagentJobs(allJobs, backgroundSubagentIds),
    [allJobs, backgroundSubagentIds],
  )

  /**
   * 弹窗里的任务跟随 jobs 的最新状态刷新，而不是保留打开那一刻的快照 ——
   * 运行中的任务在弹窗开着时会结束，状态与输出都要跟着变。
   */
  const activeDetail = detailJob ? (jobs.find(job => job.id === detailJob.id) ?? detailJob) : null

  const closeDetail = useCallback(() => setDetailJob(null), [])

  const handleRowClick = useCallback((job: BackgroundJob) => {
    setDetailJob(job)
  }, [])

  const running = jobs.filter(job => job.status === 'running')

  // 工作状态卡片只展示当前仍在执行的后台任务，已完成/失败/取消的不再占位；
  // 详情弹窗独立渲染，任务结束后仍保持打开直到用户关闭。
  if (running.length === 0 && !activeDetail) return null

  const orderedJobs = running

  const renderRow = (job: BackgroundJob) => (
    <WorkStatusRow
      key={job.id}
      onClick={() => handleRowClick(job)}
      muted={job.status !== 'running' && job.status !== 'error'}
      ariaLabel={t('workStatus.backgroundJob.openDetail', { title: job.title })}
      leading={
        job.status === 'running' ? (
          <Spinner size="xs" tone="accent" variant="ring" />
        ) : (
          <span
            aria-hidden="true"
            className={
              job.status === 'error'
                ? 'inline-block size-1.5 shrink-0 rounded-full bg-danger-100'
                : 'inline-block size-1.5 shrink-0 rounded-full bg-text-400/45'
            }
          />
        )
      }
      label={
        <NativeTooltip>
          <span className="min-w-0 truncate text-left" title={job.title}>
            {job.title}
          </span>
        </NativeTooltip>
      }
      value={
        job.status === 'running' ? (
          <WorkStatusValue tone="info">{t('workStatus.backgroundJob.running')}</WorkStatusValue>
        ) : job.status === 'error' ? (
          <WorkStatusValue tone="error">{t('workStatus.backgroundJob.failed')}</WorkStatusValue>
        ) : job.status === 'cancelled' ? (
          <WorkStatusValue tone="muted">{t('workStatus.backgroundJob.cancelled')}</WorkStatusValue>
        ) : job.status === 'completed' ? (
          <WorkStatusValue tone="muted">{t('workStatus.backgroundJob.done')}</WorkStatusValue>
        ) : (
          <WorkStatusValue tone="muted">{t('workStatus.backgroundJob.unknown')}</WorkStatusValue>
        )
      }
    />
  )

  return (
    <>
      {running.length > 0 ? (
        <WorkStatusCollapsibleSection
          title={t('workStatus.section.backgroundJobs')}
          icon={<TerminalIcon size={13} />}
          id="backgroundJobs"
          summary={String(running.length)}
        >
          <WorkStatusExpandableList items={orderedJobs} renderItem={renderRow} minVisible={running.length} />
        </WorkStatusCollapsibleSection>
      ) : null}

      <BackgroundJobDialog
        job={activeDetail}
        directory={directory}
        serverId={serverId}
        sessionId={sessionId}
        onClose={closeDetail}
        onScrollToMessage={onScrollToMessage}
      />
    </>
  )
})

// ─── 任务 ─────────────────────────────────────

const STATUS_RANK: Record<string, number> = { in_progress: 0, pending: 1, completed: 2 }

function TodoStatusIcon({ status }: { status: string }) {
  if (status === 'in_progress') return <CircleIcon size={13} className="text-info-100" />
  if (status === 'completed') return <CheckIcon size={13} className="text-success-100" />
  return <ClockIcon size={13} className="text-text-500" />
}

export const WorkStatusTasksSection = memo(function WorkStatusTasksSection({ sessionId }: WorkStatusSectionContext) {
  const { t } = useTranslation('chat')
  const todos = useTodos(sessionId)
  const messages = useMessages(sessionId)

  // 进度头部依据：任务只有 content/status，时间只能取会话里第一次 todowrite
  // 的 part 级 time.start（adaptToolState 已把它映射到 state.time.start）。
  // 取第一条而非最后一条：已用时间应从任务列表建立那一刻算起。
  const startedAt = useMemo(() => {
    for (const message of messages) {
      if (message.info.role !== 'assistant') continue
      for (const part of message.content) {
        if (part.type !== 'tool') continue
        if (!part.tool?.toLowerCase().includes('todo')) continue
        const start = part.state?.time?.start
        if (typeof start === 'number' && start > 0) return start
      }
    }
    return undefined
  }, [messages])

  const progress = useTaskProgress(todos, startedAt)

  // 先做、再做待办、最后已完成：面板自上而下回答「现在在做什么」，
  // 已完成项永远不是答案。与输入框下拉不同，完成项保留——这是会话记录，不是待清队列。
  const visibleTodos = useMemo(
    () =>
      todos
        .map((todo, index) => ({ todo, index }))
        .filter(({ todo }) => todo.status !== 'cancelled')
        .sort((left, right) => {
          const rank = (STATUS_RANK[left.todo.status] ?? 1) - (STATUS_RANK[right.todo.status] ?? 1)
          return rank !== 0 ? rank : left.index - right.index
        })
        .map(({ todo }) => todo),
    [todos],
  )

  if (visibleTodos.length === 0) return null

  const activeTodo = visibleTodos.find(todo => todo.status === 'in_progress')

  const renderRow = (todo: (typeof visibleTodos)[number], key: string) => {
    const done = todo.status === 'completed'
    return (
      <WorkStatusRow
        key={key}
        leading={<TodoStatusIcon status={todo.status} />}
        muted={done}
        label={<span className={done ? 'line-through' : undefined}>{todo.content}</span>}
      />
    )
  }

  return (
    <WorkStatusCollapsibleSection
      title={t('workStatus.section.todos')}
      icon={<TodoListIcon size={14} />}
      id="tasks"
      summary={`${progress.done}/${progress.total}`}
      collapsedContent={
        activeTodo ? <WorkStatusRows>{renderRow(activeTodo, 'collapsed-active')}</WorkStatusRows> : null
      }
    >
      <WorkStatusRows>
        <TaskProgressHeader progress={progress} />
        {visibleTodos.map((todo, index) => renderRow(todo, `${todo.status}-${index}-${todo.content}`))}
      </WorkStatusRows>
    </WorkStatusCollapsibleSection>
  )
})

// ─── 任务进度头部 ─────────────────────────────

/**
 * 每 30 秒推进一次「当前时刻」，只在还有未完成任务时启用。
 *
 * 已用时间要跟着走，但 `Date.now()` 不能在渲染里调（渲染必须幂等），
 * 所以时刻放在 state 里由定时器推进；没有进行中任务时定时器不启动，
 * 全部完成后读数就停在最后一次，不再无谓重渲。
 */
function useTaskProgress(todos: TodoItem[], startedAt: number | undefined): TaskProgress {
  const [now, setNow] = useState(() => Date.now())
  const running = todos.some(todo => todo.status === 'in_progress' || todo.status === 'pending')

  useEffect(() => {
    if (!running) return undefined
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [running])

  return useMemo(() => summarizeTaskProgress({ todos, startedAt, now }), [todos, startedAt, now])
}

/**
 * 任务面板顶部的进度读数。
 *
 * 百分比是简单比例（已完成 / 总数，cancelled 不计）；剩余时间是估算，
 * 只在样本足够时出现，并明确标注「估算」，避免被当成准数。
 */
const TaskProgressHeader = memo(function TaskProgressHeader({ progress }: { progress: TaskProgress }) {
  const { t } = useTranslation('chat')
  if (progress.total === 0) return null

  const used = progress.usedMs !== null ? formatDuration(progress.usedMs) : null
  const eta = progress.etaMs !== null ? formatDuration(progress.etaMs) : null

  return (
    <div className="flex flex-col gap-1 px-1 pb-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-ui-caption tabular-nums text-text-300">
          {t('workStatus.todoProgress.doneCount', { done: progress.done, total: progress.total })}
        </span>
        <span className="text-ui-sm font-mono font-medium tabular-nums text-text-100">{progress.percent}%</span>
      </div>
      <WorkStatusMeter percent={progress.percent} color="hsl(var(--accent-main-100))" />
      {used || eta ? (
        <div className="flex items-center justify-between gap-2 text-ui-xs tabular-nums text-text-400">
          <span>{used ? t('workStatus.todoProgress.used', { duration: used }) : null}</span>
          {eta ? (
            <span title={t('workStatus.todoProgress.etaTitle')}>
              {t('workStatus.todoProgress.eta', { duration: eta })}
            </span>
          ) : null}
        </div>
      ) : null}
      {progress.current ? (
        <div className="flex items-center gap-1.5 text-ui-xs text-text-300">
          <span className="shrink-0 text-text-500">{t('workStatus.todoProgress.current')}</span>
          <span className="truncate">{progress.current}</span>
        </div>
      ) : null}
    </div>
  )
})

// ─── MCP ──────────────────────────────────────

export const WorkStatusMcpSection = memo(function WorkStatusMcpSection({
  sessionId,
  directory,
}: WorkStatusSectionContext) {
  const { t } = useTranslation('chat')
  const [status, setStatus] = useState<Record<string, MCPStatus> | null>(null)
  const [busyServer, setBusyServer] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setStatus(await getMcpStatus(directory))
    } catch {
      setStatus({})
    }
  }, [directory])

  useEffect(() => {
    /**
     * directory 首帧是空串、随后被会话元数据填上 —— 那会让这个 effect 跑两次，
     * 白白多发一轮 `/api/mcp` + `/api/debug/location`（实测首屏多 2 个往返）。
     *
     * 只有「已经打开会话但目录还没落定」时才等；真的没有会话（全局 scope）
     * 时 directory 一直是空串，必须照常加载，否则面板永远空白。
     */
    if (sessionId && !directory) return
    void load()
  }, [load, directory, sessionId])

  const servers = useMemo(
    () => Object.entries(status ?? {}).sort(([left], [right]) => left.localeCompare(right)),
    [status],
  )
  const connectedCount = servers.filter(([, entry]) => entry?.status === 'connected').length

  const handleToggle = useCallback(
    async (name: string, next: boolean) => {
      setBusyServer(name)
      try {
        if (next) await connectMcpServer(name, directory)
        else await disconnectMcpServer(name, directory)
        // 后端处理有延迟，稍等再拉一次状态
        await new Promise(resolve => setTimeout(resolve, 500))
        await load()
      } catch {
        // 失败时重读，让开关回到真实状态
        await load()
      } finally {
        setBusyServer(current => (current === name ? null : current))
      }
    },
    [directory, load],
  )

  if (servers.length === 0) return null

  return (
    <WorkStatusCollapsibleSection
      title={t('workStatus.section.mcp')}
      icon={<McpIcon size={13} />}
      id="mcp"
      summary={`${connectedCount}/${servers.length}`}
    >
      <WorkStatusRows>
        {servers.map(([name, entry]) => {
          const connected = entry?.status === 'connected'
          const busy = busyServer === name
          const needsAuth = entry?.status === 'needs_auth' || entry?.status === 'needs_client_registration'
          const failed = entry?.status === 'failed'
          return (
            <WorkStatusRow
              key={name}
              label={name}
              muted={!connected}
              value={
                <>
                  {needsAuth ? (
                    <WorkStatusRowAction tone="warning" disabled={busy} onClick={() => void load()}>
                      {t('workStatus.mcp.needsAuth')}
                    </WorkStatusRowAction>
                  ) : failed ? (
                    <WorkStatusRowAction tone="error" disabled={busy} onClick={() => void handleToggle(name, true)}>
                      {t('workStatus.mcp.failed')}
                    </WorkStatusRowAction>
                  ) : null}
                  {/* scale 不改变布局盒，用 origin-right + 定宽容器保证开关贴齐右边缘 */}
                  <span className="inline-flex w-[26px] shrink-0 items-center justify-end">
                    <Switch
                      checked={connected}
                      disabled={busy}
                      className="origin-right scale-[0.72]"
                      aria-label={t('workStatus.mcp.toggle', { name })}
                      onCheckedChange={checked => void handleToggle(name, checked)}
                    />
                  </span>
                </>
              }
            />
          )
        })}
      </WorkStatusRows>
    </WorkStatusCollapsibleSection>
  )
})

// ─── 插件 ─────────────────────────────────────

/**
 * 只展示**非内置**插件。
 *
 * 服务端会把内置插件一起列出来（本机实测 93 个里 90 个是 builtin，且全部
 * active），平铺会把面板撑满、把真正需要关注的信息挤到看不见。用户配置的
 * 插件（package / local / sdk）数量通常是个位数，才有逐条展示的价值。
 *
 * 失败优先排序：加载失败的插件是这一板块存在的理由，不能被正常项挤下去。
 */
export const WorkStatusPluginsSection = memo(function WorkStatusPluginsSection({
  sessionId,
  directory,
  serverId,
}: WorkStatusSectionContext) {
  const { t } = useTranslation('chat')
  const [plugins, setPlugins] = useState<PluginStatus[] | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(async () => {
    try {
      setPlugins(await getPluginStatus(directory, serverId))
    } catch {
      // 读取失败不把板块变成错误提示：插件状态是辅助信息，
      // 拉不到就当没有，避免面板出现一条无法处理的报错。
      setPlugins([])
    }
  }, [directory, serverId])

  /**
   * 手动刷新。
   *
   * 插件装/卸/重载会触发 `plugin.updated`（已在事件层映射，见 useGlobalEvents
   * 的 onPluginUpdated），通常界面会自行收敛；这里仍保留一个显式刷新入口，
   * 用于事件丢失或缓存异常时手动重读。
   */
  const handleRefresh = useCallback(async () => {
    setRefreshing(true)
    invalidatePluginStatus(directory, serverId)
    try {
      await load()
    } finally {
      setRefreshing(false)
    }
  }, [directory, serverId, load])

  useEffect(() => {
    // 与 MCP 板块同一套时序处理：directory 首帧为空、随后才由会话元数据填上，
    // 那时会重跑一次。已打开会话但目录未落定时先等，避免多发一轮请求。
    if (sessionId && !directory) return
    void load()
  }, [load, directory, sessionId])

  const custom = useMemo(() => (plugins ?? []).filter(plugin => plugin.source.type !== 'builtin'), [plugins])

  const sorted = useMemo(() => {
    const failed = custom.filter(plugin => plugin.state.status === 'failed')
    const active = custom.filter(plugin => plugin.state.status !== 'failed')
    return [...failed, ...active]
  }, [custom])

  if (sorted.length === 0) return null

  const failedCount = sorted.filter(plugin => plugin.state.status === 'failed').length

  return (
    <WorkStatusCollapsibleSection
      title={t('workStatus.section.plugins')}
      icon={<BlocksIcon size={13} />}
      id="plugins"
      summary={failedCount > 0 ? `${failedCount}/${sorted.length}` : String(sorted.length)}
      actionPlacement="beforeSummary"
      action={
        <WorkStatusRowAction
          tone="default"
          disabled={refreshing}
          onClick={() => void handleRefresh()}
          ariaLabel={t('workStatus.plugin.refresh')}
        >
          {refreshing ? t('workStatus.plugin.refreshing') : t('workStatus.plugin.refresh')}
        </WorkStatusRowAction>
      }
    >
      <WorkStatusRows className={WORK_STATUS_SCROLL_ROWS}>
        {sorted.map(plugin => {
          const failed = plugin.state.status === 'failed'
          // package 类型把版本放右侧；有更新可装时单独标出来
          const version = plugin.source.type === 'package' ? plugin.source.version : undefined
          const outdated = plugin.source.type === 'package' && plugin.source.outdated === true
          return (
            <WorkStatusRow
              key={plugin.id}
              muted={failed}
              label={
                <NativeTooltip>
                  <span className="min-w-0 truncate" title={pluginDetailTitle(plugin)}>
                    {plugin.id}
                  </span>
                </NativeTooltip>
              }
              value={
                failed ? (
                  <WorkStatusValue tone="error">{t('workStatus.plugin.failed')}</WorkStatusValue>
                ) : outdated ? (
                  <WorkStatusValue tone="warning">{t('workStatus.plugin.outdated')}</WorkStatusValue>
                ) : version ? (
                  <WorkStatusValue tone="muted">{version}</WorkStatusValue>
                ) : undefined
              }
            />
          )
        })}
      </WorkStatusRows>
    </WorkStatusCollapsibleSection>
  )
})

/** 行内悬停提示：失败给出 error/ref，正常则给出文件路径或包名 */
function pluginDetailTitle(plugin: PluginStatus): string {
  if (plugin.state.status === 'failed') {
    const ref = plugin.state.ref ? ` (${plugin.state.ref})` : ''
    return `${plugin.state.error || 'failed'}${ref}`
  }
  if (plugin.source.type === 'local') return plugin.source.path ?? plugin.id
  if (plugin.source.type === 'package') return plugin.source.target ?? plugin.id
  return plugin.id
}

// ─── 已固定的消息 ─────────────────────────────

const EMPTY_SUMMARIES: Array<Record<string, unknown>> = []

export const WorkStatusMcodeSessionSection = memo(function WorkStatusMcodeSessionSection({
  sessionId,
  serverId,
}: WorkStatusSectionContext) {
  const { t } = useTranslation('chat')
  const isMcode = getHarnessId(serverId) === 'mcode'
  const queryKey = `${serverId ?? ''}::${sessionId ?? ''}`
  const [loaded, setLoaded] = useState<{
    key: string
    peekContext: string
    summaries: Array<Record<string, unknown>>
    sourceCount: number
    sourcedTurnCount: number
    memoryState: string | null
  } | null>(null)
  const current = loaded && loaded.key === queryKey ? loaded : null
  const peekContext = current?.peekContext ?? ''
  const summaries = current?.summaries ?? EMPTY_SUMMARIES
  const sourceCount = current?.sourceCount ?? 0
  const sourcedTurnCount = current?.sourcedTurnCount ?? 0
  const memoryState = current?.memoryState ?? null

  useEffect(() => {
    if (!isMcode || !sessionId) return
    let cancelled = false
    void Promise.all([
      getSessionPeekContext(sessionId, serverId).catch(() => ({})),
      listSessionInputSummaries(sessionId, { limit: 5 }, serverId).catch(() => ({})),
      listSessionSources(sessionId, { limit: 5 }, serverId).catch(() => ({})),
      getMcodeMemoryStatus(sessionKeyToSessionId(sessionId), serverId).catch((err: unknown) => ({
        error: err instanceof Error ? err.message : 'error',
      })),
    ]).then(([peekRaw, inputRaw, sourcesRaw, memoryRaw]) => {
      if (cancelled) return
      const peek = peekRaw as Record<string, unknown>
      const input = inputRaw as Record<string, unknown>
      const sources = sourcesRaw as Record<string, unknown>
      const memory = memoryRaw as Record<string, unknown>
      setLoaded({
        key: queryKey,
        peekContext: typeof peek.context === 'string' ? peek.context : '',
        summaries: Array.isArray(input.summaries) ? (input.summaries as Array<Record<string, unknown>>) : [],
        sourceCount: typeof sources.source_count === 'number' ? sources.source_count : 0,
        sourcedTurnCount: typeof sources.sourced_turn_count === 'number' ? sources.sourced_turn_count : 0,
        memoryState: typeof memory.error === 'string' && memory.error ? 'unavailable' : 'ready',
      })
    })
    return () => {
      cancelled = true
    }
  }, [isMcode, queryKey, serverId, sessionId])

  if (!isMcode || !sessionId) return null
  if (!peekContext && summaries.length === 0 && sourceCount === 0 && !memoryState) return null

  return (
    <WorkStatusCollapsibleSection
      id="mcodeSession"
      title={t('workStatus.section.mcodeSession')}
      icon={<UsageIcon size={13} />}
      summary={
        sourceCount > 0
          ? t('workStatus.mcodeSession.summary', { turns: summaries.length, sources: sourceCount })
          : t('workStatus.mcodeSession.summaryTurns', { turns: summaries.length })
      }
    >
      <WorkStatusRows>
        {peekContext ? (
          <WorkStatusRow
            muted
            label={t('workStatus.mcodeSession.peekContext')}
            value={<WorkStatusValue>{peekContext.slice(0, 80)}</WorkStatusValue>}
          />
        ) : null}
        {memoryState ? (
          <WorkStatusRow
            label={t('workStatus.mcodeSession.memoryStatus')}
            value={<WorkStatusValue>{t(`workStatus.mcodeSession.memory_${memoryState}`)}</WorkStatusValue>}
          />
        ) : null}
        {sourcedTurnCount > 0 ? (
          <WorkStatusRow
            label={t('workStatus.mcodeSession.sourcedTurns')}
            value={<WorkStatusValue>{sourcedTurnCount}</WorkStatusValue>}
          />
        ) : null}
        {summaries.map((item, index) => {
          const userInput = typeof item.user_input === 'string' ? item.user_input : ''
          const assistantResponse =
            typeof item.assistant_response === 'string' ? item.assistant_response : ''
          const text = userInput || assistantResponse
          if (!text) return null
          return (
            <WorkStatusRow
              key={`${index}-${userInput.slice(0, 12)}`}
              muted
              label={text.length > 60 ? `${text.slice(0, 60)}…` : text}
            />
          )
        })}
      </WorkStatusRows>
    </WorkStatusCollapsibleSection>
  )
})


// ─── 会话活动（mcode 原生 activity） ───────────

export const WorkStatusActivitySection = memo(function WorkStatusActivitySection({
  sessionId,
  serverId,
}: WorkStatusSectionContext) {
  const { t } = useTranslation('chat')
  const isMcode = getHarnessId(serverId) === 'mcode'
  const [activity, setActivity] = useState<Awaited<ReturnType<typeof getSessionActivity>>>(null)

  useEffect(() => {
    if (!isMcode || !sessionId) return
    let cancelled = false
    const load = () => {
      void getSessionActivity(sessionId, serverId)
        .then(next => {
          if (!cancelled) setActivity(next)
        })
        .catch(() => {
          if (!cancelled) setActivity(null)
        })
    }
    load()
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      load()
    }, 5000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [isMcode, sessionId, serverId])

  if (!isMcode || !sessionId || !activity) return null
  if (activity.state === 0 && activity.items.length === 0) return null

  const visibleItems = activity.items.slice(0, 5)
  const hiddenCount = activity.items.length - visibleItems.length
  const stateLabel = t(`workStatus.mcodeActivity.state_${activity.stateLabel}`)
  const summary =
    activity.items.length > 0 ? `${stateLabel} · ${activity.items.length}` : stateLabel

  return (
    <WorkStatusCollapsibleSection
      id="mcodeActivity"
      title={t('workStatus.section.mcodeActivity')}
      icon={<ClockIcon size={13} />}
      summary={summary}
    >
      <WorkStatusRows>
        <WorkStatusRow
          label={t('workStatus.mcodeActivity.state')}
          value={<WorkStatusValue tone={activity.state === 2 ? 'warning' : activity.state === 1 ? 'info' : 'muted'}>{stateLabel}</WorkStatusValue>}
        />
        {visibleItems.map((item, index) => {
          const kindLabel = t(`workStatus.mcodeActivity.kind_${item.kindLabel}`, {
            defaultValue: item.kindLabel,
          })
          const detail = item.detail?.trim() || item.status?.trim() || item.refID || ''
          const label = detail ? `${kindLabel} · ${detail}` : kindLabel
          return (
            <WorkStatusRow
              key={`${item.kind}-${item.refID ?? item.sessionID ?? index}`}
              muted
              label={<span className="min-w-0 truncate" title={label}>{label}</span>}
              value={item.status ? <WorkStatusValue tone="muted">{item.status}</WorkStatusValue> : undefined}
            />
          )
        })}
        {hiddenCount > 0 ? (
          <WorkStatusRow
            muted
            label={t('workStatus.mcodeActivity.more', { count: hiddenCount })}
          />
        ) : null}
      </WorkStatusRows>
    </WorkStatusCollapsibleSection>
  )
})

export const WorkStatusPinnedSection = memo(function WorkStatusPinnedSection({
  sessionId,
  onScrollToMessage,
}: WorkStatusSectionContext) {
  const { t } = useTranslation('chat')
  const pinned = usePinnedMessages(sessionId)

  if (pinned.length === 0) return null

  return (
    <WorkStatusCollapsibleSection
      title={t('workStatus.section.pinnedMessages')}
      icon={<PinIcon size={14} />}
      id="pinnedMessages"
      summary={String(pinned.length)}
    >
      {pinned.map(entry => (
        <WorkStatusRow
          key={entry.messageId}
          leading={
            <button
              type="button"
              aria-label={t('workStatus.pinned.unpin')}
              onClick={event => {
                event.stopPropagation()
                if (sessionId) pinnedMessagesStore.unpin(sessionId, entry.messageId)
              }}
              className="shrink-0 rounded p-0.5 text-accent-main-100 transition-opacity hover:opacity-70"
            >
              <PinIcon size={13} />
            </button>
          }
          muted
          label={entry.excerpt || t('workStatus.pinned.unavailable')}
          onClick={() => onScrollToMessage(entry.messageId)}
          ariaLabel={t('workStatus.pinned.reveal')}
        />
      ))}
    </WorkStatusCollapsibleSection>
  )
})
