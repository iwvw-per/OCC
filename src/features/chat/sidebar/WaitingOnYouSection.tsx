import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ApiSession } from '../../../api'
import type { PendingRequest } from '../../../store/activeSessionStore'
import { splitSessionKey } from '../../../utils/sessionKey'
import { ChevronDownIcon, ChevronUpIcon, HandIcon, QuestionIcon } from '../../../components/Icons'

interface WaitingOnYouSectionProps {
  requests: PendingRequest[]
  serverId: string
  /** 同一主机下合并展示的 harness 实例；缺省只筛选 serverId */
  serverIds?: string[]
  sessionLookup: Map<string, ApiSession>
  selectedSessionId: string | null
  onSelectSession: (session: ApiSession & { serverId?: string }) => void
}

export function WaitingOnYouSection({
  requests,
  serverId,
  serverIds,
  sessionLookup,
  selectedSessionId,
  onSelectSession,
}: WaitingOnYouSectionProps) {
  const { t } = useTranslation(['chat', 'common'])
  const [expanded, setExpanded] = useState(true)

  const entries = useMemo(() => {
    const allowedServerIds = new Set(serverIds && serverIds.length > 0 ? serverIds : [serverId])
    const selected = selectedSessionId ? splitSessionKey(selectedSessionId) : null
    const bySession = new Map<string, PendingRequest>()
    for (const request of requests) {
      const { serverId: requestServerId, sessionId } = splitSessionKey(request.sessionId)
      if (!allowedServerIds.has(requestServerId)) continue
      // 当前打开的对话里审批由消息流内嵌卡片/输入区承接，侧栏只提醒后台会话。
      if (selected && selected.serverId === requestServerId && selected.sessionId === sessionId) continue
      const key = `${requestServerId}::${sessionId}`
      if (!bySession.has(key)) bySession.set(key, request)
    }
    return Array.from(bySession.values()).map(request => {
      const { serverId: requestServerId, sessionId } = splitSessionKey(request.sessionId)
      const session = sessionLookup.get(sessionId)
      return {
        sessionId,
        serverId: requestServerId,
        request,
        title: session?.title?.trim() || sessionId.slice(0, 12),
        directory: session?.directory,
      }
    })
  }, [requests, serverId, serverIds, sessionLookup, selectedSessionId])

  if (entries.length === 0) return null

  return (
    <div className="mx-2 mb-1.5 rounded-lg border border-warning-100/25 bg-warning-bg/40" data-waiting-section>
      <button
        type="button"
        onClick={() => setExpanded(prev => !prev)}
        className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left"
      >
        <HandIcon size={13} className="shrink-0 text-warning-100" />
        <span className="min-w-0 flex-1 truncate text-ui-xs font-semibold text-text-200">
          {t('chat:sidebar.waitingOnYou', { defaultValue: '等待你处理' })}
        </span>
        <span className="shrink-0 rounded-md bg-warning-100/15 px-1.5 py-0.5 text-ui-xs text-warning-100 tabular-nums">
          {entries.length}
        </span>
        {expanded ? (
          <ChevronUpIcon size={12} className="shrink-0 text-text-400" />
        ) : (
          <ChevronDownIcon size={12} className="shrink-0 text-text-400" />
        )}
      </button>
      {expanded && (
        <div className="flex flex-col gap-0.5 px-1 pb-1">
          {entries.map(entry => (
            <button
              key={`${entry.serverId}::${entry.sessionId}`}
              type="button"
              onClick={() =>
                onSelectSession({
                  id: entry.sessionId,
                  directory: entry.directory,
                  serverId: entry.serverId,
                } as ApiSession & { serverId?: string })
              }
              className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-hover active:bg-selected"
            >
              {entry.request.type === 'permission' ? (
                <HandIcon size={12} className="shrink-0 text-warning-100" />
              ) : (
                <QuestionIcon size={12} className="shrink-0 text-info-100" />
              )}
              <span className="min-w-0 flex-1 truncate text-ui-caption text-text-200">{entry.title}</span>
              <span className="shrink-0 max-w-[45%] truncate text-ui-xs text-text-400">
                {entry.request.description?.trim() ||
                  (entry.request.type === 'permission'
                    ? t('chat:sidebar.waitingPermission', { defaultValue: '等待授权' })
                    : t('chat:sidebar.waitingQuestion', { defaultValue: '等待回答' }))}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
