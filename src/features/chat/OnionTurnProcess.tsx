/**
 * 洋葱分层投影视图（mcode onion-v1）。
 *
 * 只渲染当前已加载层：TurnShell（L1）→ 展开块才取 L2 行摘要 → 点开工具/思考才取 L3 明细。
 * 与旧 TurnStepsBody 的区别是数据按折叠层懒加载，不在展开整轮时拉回全部工具输出。
 */
import { memo, useCallback, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRightIcon } from '../../components/Icons'
import { Spinner } from '../../components/ui'
import type { ProjectionNode, ProjectionNodeSummary } from '../../api/onionProjection'
import { onionProjectionStore, useOnionBlock, useOnionPart, useOnionTurn } from '../../store/onionProjectionStore'
import { formatDuration } from '../../utils/formatUtils'
import { useUiDisclosureState } from '../../utils/uiDisclosureState'

export interface OnionTurnProcessProps {
  /** 服务器作用域会话 key（serverId::sessionId） */
  sessionId: string
  serverId?: string
  turnKey: string
}

function statusDotClass(status: string | undefined): string {
  if (status === 'running' || status === 'pending') return 'bg-accent-main-100 animate-pulse'
  if (status === 'error' || status === 'interrupted') return 'bg-danger-100'
  return 'bg-text-400/50'
}

function summaryMeta(summary: ProjectionNodeSummary): string {
  const parts: string[] = []
  if (summary.durationMs != null && summary.durationMs > 0) parts.push(formatDuration(summary.durationMs))
  if (summary.stats?.toolCount != null && summary.stats.toolCount > 0) parts.push(`tool ${summary.stats.toolCount}`)
  if (summary.stats?.reasoningCount != null && summary.stats.reasoningCount > 0) {
    parts.push(`think ${summary.stats.reasoningCount}`)
  }
  return parts.join(' · ')
}

function FieldBlock({
  label,
  value,
  maxHeightClass = 'max-h-72',
}: {
  label: string
  value: string
  maxHeightClass?: string
}) {
  if (!value) return null
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-ui-xs text-text-500">{label}</span>
      <pre
        className={`min-w-0 overflow-auto custom-scrollbar whitespace-pre-wrap break-words rounded-md border border-edge bg-bg-200/50 px-2.5 py-2 font-mono text-ui-xs text-text-200 ${maxHeightClass}`}
      >
        {value}
      </pre>
    </div>
  )
}

const OnionPartRow = memo(function OnionPartRow({
  sessionId,
  serverId,
  turnKey,
  node,
}: {
  sessionId: string
  serverId?: string
  turnKey: string
  node: ProjectionNode
}) {
  const { t } = useTranslation('message')
  const stateKey = `onion-part:${sessionId}:${turnKey}:${node.id}`
  const [expanded, setExpanded] = useUiDisclosureState(stateKey, false)
  const entry = useOnionPart(sessionId, node.id)

  const load = useCallback(() => {
    void onionProjectionStore.ensurePart(sessionId, serverId, turnKey, node.id).catch(() => {})
  }, [node.id, serverId, sessionId, turnKey])

  useEffect(() => {
    if (expanded && !entry) load()
  }, [entry, expanded, load])

  const canExpand = Boolean(node.expand)
  const detail = entry?.data?.detail
  const summary = node.summary

  return (
    <div className="flex min-w-0 flex-col" data-testid="onion-part-row" data-node-id={node.id}>
      <button
        type="button"
        onClick={() => {
          if (!canExpand) return
          if (!expanded && (!entry || entry.status === 'error')) load()
          setExpanded(prev => !prev)
        }}
        aria-expanded={canExpand ? expanded : undefined}
        className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-hover"
      >
        <ChevronRightIcon
          size={12}
          className={`shrink-0 text-text-500 transition-transform ${expanded ? 'rotate-90' : ''} ${canExpand ? '' : 'opacity-0'}`}
        />
        <span className={`size-1.5 shrink-0 rounded-full ${statusDotClass(summary.status)}`} />
        <span className="min-w-0 flex-1 truncate text-ui-caption text-text-200">
          {summary.title}
          {summary.preview ? <span className="ml-2 text-text-400">{summary.preview}</span> : null}
        </span>
        {summary.durationMs != null && summary.durationMs > 0 ? (
          <span className="shrink-0 font-mono text-ui-xs text-text-500">{formatDuration(summary.durationMs)}</span>
        ) : null}
      </button>
      {expanded ? (
        <div className="ml-4 flex min-w-0 flex-col gap-2 border-l border-edge py-1 pl-3">
          {entry?.status === 'loading' ? (
            <div className="flex items-center gap-2 py-1 text-ui-caption text-text-400">
              <Spinner size="xs" tone="current" variant="ring" />
              {t('onion.loading')}
            </div>
          ) : entry?.status === 'error' ? (
            <div className="flex items-center gap-2 py-1 text-ui-caption text-text-400">
              <span>{entry.error || t('onion.loadFailed')}</span>
              <button type="button" className="underline underline-offset-2 hover:text-text-200" onClick={load}>
                {t('onion.retry')}
              </button>
            </div>
          ) : detail ? (
            <>
              {detail.thinking?.value ? <FieldBlock label={t('onion.thinking')} value={detail.thinking.value} /> : null}
              {detail.text?.value ? <FieldBlock label={t('onion.text')} value={detail.text.value} /> : null}
              {detail.input?.value ? <FieldBlock label={t('onion.input')} value={detail.input.value} /> : null}
              {detail.output?.value ? <FieldBlock label={t('onion.output')} value={detail.output.value} /> : null}
              {detail.hasMore ? (
                <button
                  type="button"
                  disabled={entry.loadingMore}
                  onClick={() => void onionProjectionStore.loadMorePart(sessionId, serverId, turnKey, node.id)}
                  className="self-start text-ui-caption text-text-400 underline underline-offset-2 hover:text-text-200 disabled:opacity-50"
                >
                  {entry.loadingMore ? t('onion.loadingMore') : t('onion.loadMore')}
                </button>
              ) : null}
            </>
          ) : (
            <div className="py-1 text-ui-caption text-text-400">{t('onion.emptyDetail')}</div>
          )}
        </div>
      ) : null}
    </div>
  )
})

const OnionBlockRow = memo(function OnionBlockRow({
  sessionId,
  serverId,
  turnKey,
  block,
}: {
  sessionId: string
  serverId?: string
  turnKey: string
  block: ProjectionNode
}) {
  const { t } = useTranslation('message')
  const stateKey = `onion-block:${sessionId}:${turnKey}:${block.id}`
  const [expanded, setExpanded] = useUiDisclosureState(stateKey, false)
  const entry = useOnionBlock(sessionId, turnKey, block.id)

  const load = useCallback(() => {
    void onionProjectionStore.ensureBlock(sessionId, serverId, turnKey, block.id).catch(() => {})
  }, [block.id, serverId, sessionId, turnKey])

  useEffect(() => {
    if (expanded && !entry) load()
  }, [entry, expanded, load])

  const summary = block.summary
  const meta = summaryMeta(summary)
  const data = entry?.data

  return (
    <div className="flex min-w-0 flex-col rounded-md" data-testid="onion-block-row" data-node-id={block.id}>
      <button
        type="button"
        onClick={() => {
          if (!expanded && (!entry || entry.status === 'error')) load()
          setExpanded(prev => !prev)
        }}
        aria-expanded={expanded}
        className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-hover"
      >
        <ChevronRightIcon
          size={12}
          className={`shrink-0 text-text-500 transition-transform ${expanded ? 'rotate-90' : ''}`}
        />
        <span className={`size-1.5 shrink-0 rounded-full ${statusDotClass(summary.status)}`} />
        <span className="min-w-0 flex-1 truncate text-ui-caption text-text-200">
          {summary.title}
          {summary.preview ? <span className="ml-2 text-text-400">{summary.preview}</span> : null}
        </span>
        {meta ? <span className="shrink-0 font-mono text-ui-xs text-text-500">{meta}</span> : null}
        <span className="shrink-0 rounded bg-bg-300/60 px-1.5 py-0.5 font-mono text-ui-xs text-text-400">
          {t('onion.itemsCount', { count: block.childCount })}
        </span>
      </button>
      {expanded ? (
        <div className="ml-4 flex min-w-0 flex-col gap-0.5 border-l border-edge py-1 pl-3">
          {entry?.status === 'loading' ? (
            <div className="flex items-center gap-2 py-1 text-ui-caption text-text-400">
              <Spinner size="xs" tone="current" variant="ring" />
              {t('onion.loading')}
            </div>
          ) : entry?.status === 'error' ? (
            <div className="flex items-center gap-2 py-1 text-ui-caption text-text-400">
              <span>{entry.error || t('onion.loadFailed')}</span>
              <button type="button" className="underline underline-offset-2 hover:text-text-200" onClick={load}>
                {t('onion.retry')}
              </button>
            </div>
          ) : data ? (
            <>
              {data.children.map(row => (
                <OnionPartRow key={row.id} sessionId={sessionId} serverId={serverId} turnKey={turnKey} node={row} />
              ))}
              {data.page.hasMore ? (
                <button
                  type="button"
                  disabled={entry.loadingMore}
                  onClick={() => void onionProjectionStore.loadMoreBlockRows(sessionId, serverId, turnKey, block.id)}
                  className="self-start px-1.5 py-1 text-ui-caption text-text-400 underline underline-offset-2 hover:text-text-200 disabled:opacity-50"
                >
                  {entry.loadingMore ? t('onion.loadingMore') : t('onion.loadMore')}
                </button>
              ) : null}
            </>
          ) : (
            <div className="py-1 text-ui-caption text-text-400">{t('onion.empty')}</div>
          )}
        </div>
      ) : null}
    </div>
  )
})

export const OnionTurnProcess = memo(function OnionTurnProcess({
  sessionId,
  serverId,
  turnKey,
}: OnionTurnProcessProps) {
  const { t } = useTranslation('message')
  const entry = useOnionTurn(sessionId, turnKey)

  useEffect(() => {
    if (!entry) {
      void onionProjectionStore.ensureTurn(sessionId, serverId, turnKey).catch(() => {})
    }
  }, [entry, serverId, sessionId, turnKey])

  if (!entry || entry.status === 'loading') {
    return (
      <div className="flex items-center gap-2 px-1 py-2 text-ui-caption text-text-400" data-testid="onion-turn-loading">
        <Spinner size="xs" tone="current" variant="ring" />
        {t('onion.loading')}
      </div>
    )
  }
  if (entry.status === 'error' || !entry.data) {
    return (
      <div className="flex items-center gap-2 px-1 py-2 text-ui-caption text-text-400">
        <span>{entry.error || t('onion.loadFailed')}</span>
        <button
          type="button"
          className="underline underline-offset-2 hover:text-text-200"
          onClick={() => void onionProjectionStore.ensureTurn(sessionId, serverId, turnKey).catch(() => {})}
        >
          {t('onion.retry')}
        </button>
      </div>
    )
  }

  const data = entry.data
  return (
    <div className="flex min-w-0 flex-col gap-0.5" data-testid="onion-turn-process">
      {data.children.length === 0 ? (
        <div className="px-1 py-2 text-ui-caption text-text-400">{t('onion.empty')}</div>
      ) : (
        data.children.map(block => (
          <OnionBlockRow key={block.id} sessionId={sessionId} serverId={serverId} turnKey={turnKey} block={block} />
        ))
      )}
      {data.page.hasMore ? (
        <button
          type="button"
          disabled={entry.loadingMore}
          onClick={() => void onionProjectionStore.loadMoreTurnBlocks(sessionId, serverId, turnKey)}
          className="self-start px-1.5 py-1 text-ui-caption text-text-400 underline underline-offset-2 hover:text-text-200 disabled:opacity-50"
        >
          {entry.loadingMore ? t('onion.loadingMore') : t('onion.loadMore')}
        </button>
      ) : null}
    </div>
  )
})
