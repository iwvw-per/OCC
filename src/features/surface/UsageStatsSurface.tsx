// ============================================
// UsageStatsSurface — 主机用量统计(承载页)
// ============================================
//
// 对接 OpenCode v2 的 GET /api/experimental/session/stats:
//   - 服务端按时间范围聚合**整台主机**的所有会话(会话数、提问数、步数、
//     token、花费、工具可靠性、活跃天数与连续天数、按天活动量、按模型用量);
//   - 数据按主机隔离,不同主机的统计互不相干;
//   - 该端点此前在 OCC 里完全没有被使用,前端只能看到「当前会话」的用量,
//     看不到跨会话的历史分布。
//
// 设计取舍:
//   - 区间选择(今天/7 天/30 天/全部)只是改 from/to 后重拉,不做客户端切片,
//     因为服务端已经按毫秒范围聚合好了;
//   - 项目过滤走服务端 `project` 参数(传项目 ID 而不是目录),避免把整台
//     主机的数据拉回来再在客户端剪枝;
//   - 工具明细按需拉 tools=detail:逐工具列表只在展开卡片后才请求,默认
//     summary 只带回总数,减少首屏负载;
//   - activity 按所选时区分组,所以把浏览器本地时区一并传给服务端,否则
//     UTC 会把「昨晚的活」算到今天。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Chip, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Spinner } from '../../components/ui'
import { AlertCircleIcon, ClockIcon, RetryIcon, StatsIcon, UsageIcon } from '../../components/Icons'
import { cn } from '../../utils/cn'
import { formatCost, formatNumber } from '../../utils/formatUtils'
import { getProjects, type ApiProject } from '../../api'
import {
  getUsageStats,
  isUsageStatsUnsupported,
  localTimezone,
  type UsageStatsInfo,
  type UsageStatsToolUsage,
} from '../../api/usageStats'
import {
  buildHeatmap,
  HEATMAP_LEVEL_CLASS,
  pastYearWindow,
  RANGE_KEYS,
  rangeToWindow,
  sumSteps,
  toolSuccessRate,
  totalTokens,
  type HeatmapCell,
  type HeatmapModel,
  type RangeKey,
} from './usageStatsModel'

/** 所有项目(不按项目过滤)的哨兵值。Radix Select 不接受空字符串作为 value。 */
const ALL_PROJECTS = '__all__'

interface StatCardProps {
  label: string
  value: string
  hint?: string
  icon?: React.ReactNode
}

function StatCard({ label, value, hint, icon }: StatCardProps) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border border-card-border bg-card/85 px-3.5 py-3 shadow-raised">
      <div className="flex items-center gap-1.5 text-ui-xs font-medium text-text-400">
        {icon ? <span className="inline-flex size-3.5 shrink-0 items-center justify-center">{icon}</span> : null}
        <span className="truncate">{label}</span>
      </div>
      <span className="truncate font-mono text-ui-lg font-semibold tabular-nums text-text-100">{value}</span>
      {hint ? <span className="truncate text-ui-xs text-text-400">{hint}</span> : null}
    </div>
  )
}

/**
 * 按天活动热图（GitHub 贡献图风格）。
 *
 * 版式对齐 GitHub 贡献图：
 *   - 网格固定「过去一年」，不跟区间选择器走：热图的价值是一眼扫完一年的密度，
 *     切到「今天」只剩一列就退化成方块；上方的数字卡片才随区间变化。
 *   - 行 = 周一…周日，列 = 一周，格子 14px（比 GitHub 的 11px 大一档，
 *     承载页是宽屏布局，放大后更容易逐格看清且有分量）。
 *   - 顶部按月份变化打标签（12 月 / 1 月 …），左侧只标周一 / 周三 / 周五。
 */
function ActivityHeatmap({
  model,
  heading,
  emptyLabel,
  titleFor,
  weekdayLabels,
  lessLabel,
  moreLabel,
}: {
  model: HeatmapModel
  /** 左上角的标题，如「过去一年贡献 N 次」或「过去一年 Token 用量」 */
  heading: React.ReactNode
  emptyLabel: string
  titleFor: (cell: HeatmapCell) => string
  weekdayLabels: string[]
  lessLabel: string
  moreLabel: string
}) {
  if (model.weeks.length === 0) {
    return <p className="py-6 text-center text-ui-caption text-text-400">{emptyLabel}</p>
  }

  // 同一个月只标第一列，避免 12 个标签挤在 53 列上互相压字
  const monthLabels = model.weeks.map((week, index) => {
    const month = week.weekStart.slice(0, 7)
    const prevMonth = index > 0 ? model.weeks[index - 1].weekStart.slice(0, 7) : null
    return month !== prevMonth ? Number(week.weekStart.slice(5, 7)) : null
  })

  // 7 行格子 + 6 道 3px 间距 = 116px；左侧沿用同一步进，标签才能与行对齐
  const ROW_STEP = 'h-[14px]'
  const GUTTER = 'pt-[22px]'

  return (
    <div className="flex flex-col gap-2.5">
      <div className="text-ui-caption font-medium text-text-200">{heading}</div>

      <div className="overflow-x-auto custom-scrollbar">
        {/* pr-7：最后一个月标签（如「12月」）比单列格子宽，留出溢出空间以免被滚动容器裁掉 */}
        <div className="inline-flex gap-2 pr-7 pb-1">
          {/* 周几标签列：只标周一 / 周三 / 周五（index 0/2/4） */}
          <div className={cn('flex shrink-0 flex-col gap-[3px]', GUTTER)}>
            {weekdayLabels.map((label, index) => (
              <span key={`${label}-${index}`} className={cn(ROW_STEP, 'w-7 text-ui-xs leading-[14px] text-text-400')}>
                {index <= 4 && index % 2 === 0 ? label : ''}
              </span>
            ))}
          </div>

          <div className="flex flex-col gap-1.5">
            {/* 月份行：标签左对齐到自己那一列 */}
            <div className="flex gap-[3px]">
              {monthLabels.map((month, index) => (
                <span
                  key={model.weeks[index].weekStart}
                  className="w-[14px] shrink-0 whitespace-nowrap text-ui-xs leading-[14px] text-text-300"
                >
                  {month ? `${month}月` : ''}
                </span>
              ))}
            </div>

            <div className="flex gap-[3px]">
              {model.weeks.map(week => (
                <div key={week.weekStart} className="flex flex-col gap-[3px]">
                  {week.cells.map(cell => (
                    <div
                      key={cell.date}
                      title={titleFor(cell)}
                      data-date={cell.date}
                      data-steps={cell.steps}
                      className={cn(
                        'size-[14px] shrink-0 rounded-[3px] transition-[filter,background-color] duration-150',
                        cell.outside ? 'bg-transparent' : HEATMAP_LEVEL_CLASS[cell.level],
                        // 悬停用亮度而非 ring：仓库样式护栏禁止 hover:ring-*，
                        // 亮度对四级色阶都能给出可辨的反馈，也不改几何尺寸。
                        !cell.outside && cell.steps > 0 ? 'hover:brightness-125' : '',
                      )}
                    />
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* 图例：少 ← 五级 → 多，与网格同一格子尺寸 */}
      <div className="flex items-center justify-end gap-1 text-ui-xs text-text-400">
        <span className="mr-1">{lessLabel}</span>
        {([0, 1, 2, 3, 4] as const).map(level => (
          <span key={level} className={cn('size-[14px] rounded-[3px]', HEATMAP_LEVEL_CLASS[level])} />
        ))}
        <span className="ml-1">{moreLabel}</span>
      </div>
    </div>
  )
}

function ModelRow({ item, maxSteps }: { item: UsageStatsInfo['models'][number]; maxSteps: number }) {
  const ratio = maxSteps > 0 ? item.steps / maxSteps : 0
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate text-ui-caption text-text-200" title={`${item.model.providerID}/${item.model.id}`}>
          <span className="text-text-400">{item.model.providerID}/</span>
          {item.model.id}
        </span>
        <span className="shrink-0 font-mono text-ui-xs tabular-nums text-text-400">
          {formatNumber(item.steps)} 步 · {formatCost(item.cost)}
        </span>
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-text-100/[0.11]">
        <div
          className="h-full rounded-full bg-accent-main-100/70 transition-[width] duration-300"
          style={{ width: `${Math.max(2, Math.round(ratio * 100))}%` }}
        />
      </div>
    </div>
  )
}

function ToolRow({ item }: { item: UsageStatsToolUsage }) {
  const rate = toolSuccessRate(item)
  const tone = rate === null ? 'neutral' : rate >= 0.98 ? 'success' : rate >= 0.9 ? 'warning' : 'danger'
  return (
    <tr className="border-b border-edge-muted/60 last:border-b-0">
      <td className="py-1.5 pr-2 font-mono text-ui-xs text-text-200">{item.name}</td>
      <td className="py-1.5 pr-2 text-right font-mono text-ui-xs tabular-nums text-text-300">{formatNumber(item.calls)}</td>
      <td className="py-1.5 pr-2 text-right">
        <Chip tone={tone} size="xs">
          {rate === null ? '—' : `${(rate * 100).toFixed(rate >= 0.999 ? 0 : 1)}%`}
        </Chip>
      </td>
      <td className="py-1.5 text-right font-mono text-ui-xs tabular-nums text-text-400">
        {item.durationP50 != null ? `${Math.round(item.durationP50)}ms` : '—'}
      </td>
    </tr>
  )
}

export function UsageStatsSurface({ serverId }: { serverId: string }) {
  const { t } = useTranslation(['settings', 'common'])
  const [range, setRange] = useState<RangeKey>('7d')
  const [projectId, setProjectId] = useState<string>(ALL_PROJECTS)
  const [info, setInfo] = useState<UsageStatsInfo | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [unsupported, setUnsupported] = useState(false)
  const [detailTools, setDetailTools] = useState<UsageStatsToolUsage[] | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [projects, setProjects] = useState<ApiProject[]>([])

  /**
   * 热图数据独立于区间选择器。
   *
   * 热图固定展示「过去一年」：区间切到「今天」时，热图若跟着只返 1 列，
   * 就退化成一个方块，失去扫一年密度的意义。独立请求也能让切换区间时
   * 热图不闪烁重绘。
   */
  const [heatmapInfo, setHeatmapInfo] = useState<UsageStatsInfo | null>(null)

  // 请求代次:区间/项目/主机连续切换时,只认最后一次的结果,避免旧响应覆盖新数据
  const requestIdRef = useRef(0)
  const heatmapRequestIdRef = useRef(0)

  const timezone = useMemo(() => localTimezone(), [])

  const load = useCallback(async () => {
    const requestId = ++requestIdRef.current
    setLoading(true)
    setError(null)
    setUnsupported(false)
    try {
      const window = rangeToWindow(range)
      const next = await getUsageStats(
        {
          from: window.from,
          to: window.to,
          project: projectId === ALL_PROJECTS ? undefined : projectId,
          timezone,
          tools: 'summary',
        },
        serverId,
      )
      if (requestId !== requestIdRef.current) return
      setInfo(next)
    } catch (e) {
      if (requestId !== requestIdRef.current) return
      if (isUsageStatsUnsupported(e)) setUnsupported(true)
      else setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (requestId === requestIdRef.current) setLoading(false)
    }
  }, [range, projectId, serverId, timezone])

  useEffect(() => {
    void load()
  }, [load])

  // 热图：固定拉过去一年（tools=none 减少负载，只要 activity），随主机/项目变化重拉
  const loadHeatmap = useCallback(async () => {
    const requestId = ++heatmapRequestIdRef.current
    try {
      const window = pastYearWindow()
      const next = await getUsageStats(
        {
          from: window.from,
          to: window.to,
          project: projectId === ALL_PROJECTS ? undefined : projectId,
          timezone,
          tools: 'none',
        },
        serverId,
      )
      if (requestId !== heatmapRequestIdRef.current) return
      setHeatmapInfo(next)
    } catch {
      // 热图失败不打断页面：上方数字卡片已经报告过同一台主机的错误
      if (requestId === heatmapRequestIdRef.current) setHeatmapInfo(null)
    }
  }, [projectId, serverId, timezone])

  useEffect(() => {
    void loadHeatmap()
  }, [loadHeatmap])

  // 项目列表用于过滤下拉。失败不提示:没有项目名也不影响看整机统计。
  useEffect(() => {
    let cancelled = false
    void getProjects(undefined, serverId)
      .then(list => {
        if (!cancelled) setProjects(list)
      })
      .catch(() => {
        if (!cancelled) setProjects([])
      })
    return () => {
      cancelled = true
    }
  }, [serverId])

  // 切换区间/项目后,已展开的工具明细属于旧区间,必须清空重新拉
  useEffect(() => {
    setDetailTools(null)
    setDetailError(null)
  }, [range, projectId, serverId])

  const loadToolDetail = async () => {
    setDetailLoading(true)
    setDetailError(null)
    try {
      const window = rangeToWindow(range)
      const detail = await getUsageStats(
        {
          from: window.from,
          to: window.to,
          project: projectId === ALL_PROJECTS ? undefined : projectId,
          timezone,
          tools: 'detail',
        },
        serverId,
      )
      setDetailTools(detail.tools.mode === 'detail' ? detail.tools.usage : [])
    } catch (e) {
      setDetailError(e instanceof Error ? e.message : String(e))
    } finally {
      setDetailLoading(false)
    }
  }

  const rangeLabel = (key: RangeKey) => t(`settings:surface.usage.range.${key}`)

  const maxModelSteps = info ? info.models.reduce((acc, item) => Math.max(acc, item.steps), 0) : 0
  const successRate = info && info.tools.mode !== 'none' ? toolSuccessRate(info.tools.totals) : null

  // 热图固定过去一年：spanDays 强制铺满 52~53 周，起点不从数据首日开始
  const heatmap = useMemo(
    () =>
      buildHeatmap(heatmapInfo?.activity ?? [], {
        requestTo: heatmapInfo?.range.to,
        spanDays: 365,
      }),
    [heatmapInfo],
  )
  const heatmapTotal = useMemo(() => sumSteps(heatmapInfo?.activity ?? []), [heatmapInfo])
  const heatmapHeading = t('settings:surface.usage.heatmapHeading', { count: heatmapTotal })
  const weekdayLabels = useMemo(() => {
    const parts = t('settings:surface.usage.weekdays').split(',')
    // 缺翻译时 t() 会把 key 原样返回；此时按 7 个空标签渲染，保持网格行高对齐
    return parts.length === 7 ? parts : ['', '', '', '', '', '', '']
  }, [t])

  return (
    <div className="h-full overflow-y-auto custom-scrollbar">
      <div className="flex w-full flex-col gap-3.5 p-4 md:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 text-ui-xs leading-relaxed text-text-400">
            {t('settings:surface.usage.hint')}
          </p>
          <div className="flex items-center gap-1.5">
            <Select value={range} onValueChange={value => setRange(value as RangeKey)}>
              <SelectTrigger className="h-7 w-[124px] px-2.5 text-ui-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {RANGE_KEYS.map(key => (
                  <SelectItem key={key} value={key}>
                    {rangeLabel(key)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={projectId} onValueChange={setProjectId}>
              <SelectTrigger className="h-7 w-[168px] max-w-[38vw] px-2.5 text-ui-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value={ALL_PROJECTS}>{t('settings:surface.usage.allProjects')}</SelectItem>
                {projects.map(project => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.name || project.worktree}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button variant="ghost" size="md" onClick={() => void load()} disabled={loading}>
              {loading ? <Spinner size="xs" /> : <RetryIcon size={13} />}
              <span>{t('common:refresh')}</span>
            </Button>
          </div>
        </div>

        {unsupported ? (
          <div className="flex items-start gap-2 rounded-xl border border-warning-100/25 bg-warning-bg/60 px-3.5 py-3 text-ui-caption text-text-200">
            <AlertCircleIcon size={14} className="mt-0.5 shrink-0 text-warning-100" />
            <span>{t('settings:surface.usage.unsupported')}</span>
          </div>
        ) : error ? (
          <div className="flex items-start gap-2 rounded-xl border border-danger-100/25 bg-danger-bg/60 px-3.5 py-3 text-ui-caption text-text-200">
            <AlertCircleIcon size={14} className="mt-0.5 shrink-0 text-danger-100" />
            <span className="min-w-0 flex-1 break-words">{error}</span>
          </div>
        ) : null}

        {!info && loading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-ui-caption text-text-400">
            <Spinner size="sm" />
            <span>{t('common:loading')}</span>
          </div>
        ) : null}

        {info ? (
          <>
            {/* 概览:会话 / 提问 / 步数 / token / 花费 */}
            <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-5">
              <StatCard label={t('settings:surface.usage.statSessions')} value={formatNumber(info.sessions)} hint={t('settings:surface.usage.statSubagents', { count: info.subagents })} />
              <StatCard label={t('settings:surface.usage.statPrompts')} value={formatNumber(info.prompts)} />
              <StatCard label={t('settings:surface.usage.statSteps')} value={formatNumber(info.steps)} />
              <StatCard label={t('settings:surface.usage.statTokens')} value={formatNumber(totalTokens(info))} hint={t('settings:surface.usage.statCacheRead', { value: formatNumber(info.tokens.cache?.read ?? 0) })} />
              <StatCard
                label={t('settings:surface.usage.statCost')}
                value={formatCost(info.cost)}
                hint={t('settings:surface.usage.statActiveDays', { count: info.activeDays })}
                icon={<UsageIcon size={13} />}
              />
            </div>

            {/* 连续活跃 + 区间 */}
            <div className="flex flex-wrap items-center gap-2 text-ui-xs text-text-400">
              <Chip tone="accent" size="xs">
                {t('settings:surface.usage.streak', { count: info.streak })}
              </Chip>
              <span className="inline-flex items-center gap-1 tabular-nums">
                <ClockIcon size={12} />
                {new Date(info.range.from).toLocaleDateString()} – {new Date(info.range.to).toLocaleDateString()}
              </span>
            </div>

            {/* 按天活动热图 */}
            <div className="flex flex-col gap-2 rounded-xl border border-card-border bg-card/85 p-3.5 shadow-raised">
              <div className="flex items-center gap-1.5 text-ui-xs font-medium text-text-300">
                <StatsIcon size={13} className="text-text-400" />
                <span>{t('settings:surface.usage.activityTitle')}</span>
              </div>
              <ActivityHeatmap
                model={heatmap}
                heading={heatmapHeading}
                emptyLabel={t('settings:surface.usage.activityEmpty')}
                titleFor={cell => t('settings:surface.usage.activityItem', { date: cell.date, steps: cell.steps })}
                weekdayLabels={weekdayLabels}
                lessLabel={t('settings:surface.usage.heatmapLess')}
                moreLabel={t('settings:surface.usage.heatmapMore')}
              />
            </div>

            <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-2">
              {/* 按模型用量 */}
              <div className="flex flex-col gap-2.5 rounded-xl border border-card-border bg-card/85 p-3.5 shadow-raised">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ui-xs font-medium text-text-300">{t('settings:surface.usage.modelsTitle')}</span>
                  <span className="font-mono text-ui-xs tabular-nums text-text-400">{info.models.length}</span>
                </div>
                {info.models.length === 0 ? (
                  <p className="py-4 text-center text-ui-caption text-text-400">{t('settings:surface.usage.modelsEmpty')}</p>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {info.models.slice(0, 8).map(item => (
                      <ModelRow key={`${item.model.providerID}/${item.model.id}/${item.model.variant ?? ''}`} item={item} maxSteps={maxModelSteps} />
                    ))}
                  </div>
                )}
              </div>

              {/* 工具可靠性 */}
              <div className="flex flex-col gap-2.5 rounded-xl border border-card-border bg-card/85 p-3.5 shadow-raised">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ui-xs font-medium text-text-300">{t('settings:surface.usage.toolsTitle')}</span>
                  {info.tools.mode !== 'none' ? (
                    <span className="font-mono text-ui-xs tabular-nums text-text-400">
                      {formatNumber(info.tools.totals.calls)} · {successRate === null ? '—' : `${(successRate * 100).toFixed(1)}%`}
                    </span>
                  ) : null}
                </div>

                {info.tools.mode === 'none' ? (
                  <p className="py-4 text-center text-ui-caption text-text-400">{t('settings:surface.usage.toolsUnavailable')}</p>
                ) : detailTools ? (
                  <div className="overflow-x-auto custom-scrollbar">
                    <table className="w-full border-collapse text-left">
                      <thead>
                        <tr className="border-b border-edge-muted text-ui-xs uppercase tracking-wider text-text-400/90">
                          <th className="py-1.5 pr-2 font-medium">{t('settings:surface.usage.colTool')}</th>
                          <th className="py-1.5 pr-2 text-right font-medium">{t('settings:surface.usage.colCalls')}</th>
                          <th className="py-1.5 pr-2 text-right font-medium">{t('settings:surface.usage.colSuccess')}</th>
                          <th className="py-1.5 text-right font-medium">{t('settings:surface.usage.colP50')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detailTools.slice(0, 30).map(item => (
                          <ToolRow key={item.name} item={item} />
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2.5 text-ui-caption text-text-300">
                    <div className="flex items-baseline justify-between gap-2">
                      <span>{t('settings:surface.usage.toolsSucceeded')}</span>
                      <span className="font-mono tabular-nums text-text-100">{formatNumber(info.tools.totals.succeeded)}</span>
                    </div>
                    <div className="flex items-baseline justify-between gap-2">
                      <span>{t('settings:surface.usage.toolsFailed')}</span>
                      <span className="font-mono tabular-nums text-text-100">{formatNumber(info.tools.totals.failed)}</span>
                    </div>
                    <div className="flex items-baseline justify-between gap-2">
                      <span>{t('settings:surface.usage.toolsUnfinished')}</span>
                      <span className="font-mono tabular-nums text-text-100">{formatNumber(info.tools.totals.unfinished)}</span>
                    </div>
                    <Button variant="outline" size="sm" className="mt-1 self-start" onClick={() => void loadToolDetail()} disabled={detailLoading}>
                      {detailLoading ? <Spinner size="xs" /> : null}
                      <span>{t('settings:surface.usage.toolsExpand')}</span>
                    </Button>
                    {detailError ? <span className="text-ui-xs text-danger-100">{detailError}</span> : null}
                  </div>
                )}
              </div>
            </div>
          </>
        ) : null}
      </div>
    </div>
  )
}
