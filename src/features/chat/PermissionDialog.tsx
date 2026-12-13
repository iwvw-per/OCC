import type { ApiPermissionRequest, PermissionReply } from '../../api'
import { useTranslation } from 'react-i18next'
import { PermissionListIcon, UsersIcon, ReturnIcon, ChevronDownIcon } from '../../components/Icons'
import { NativeTooltip } from '../../components/ui'
import { DiffView } from '../../components/DiffView'
// 深导入：避免 components barrel 把 CodeMirror 等重依赖带入首屏 chunk
import { ContentBlock } from '../../components/ContentBlock'
import { childSessionStore, autoApproveStore } from '../../store'
import { makeSessionKey, splitSessionKey } from '../../utils/sessionKey'
import { usePresence } from '../../hooks'
import { useChatViewport } from './chatViewport'
import { chatContentMaxWidthStyle } from './contentWidth'

interface PermissionDialogProps {
  request: ApiPermissionRequest
  onReply: (reply: PermissionReply) => void
  onAutoApprove?: (sessionId: string, permission: string, patterns: string[]) => void // 添加本地规则
  queueLength?: number // 队列中的请求数量
  isReplying?: boolean // 是否正在回复
  currentSessionId?: string | null // 当前主 session ID，用于判断是否来自子 agent
  collapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
}

export function PermissionDialog({
  request,
  onReply,
  onAutoApprove,
  queueLength = 1,
  isReplying = false,
  currentSessionId,
  collapsed = false,
  onCollapsedChange,
}: PermissionDialogProps) {
  const { t } = useTranslation(['chat', 'common'])
  const { presentation } = useChatViewport()
  const isCompact = presentation.isCompact
  // 从 metadata 中提取 diff 信息
  const metadata = request.metadata
  const filepath = metadata?.filepath as string | undefined
  let diffData = metadata?.diff as string | undefined

  // Extract structured filediff if available
  let before: string | undefined
  let after: string | undefined

  if (metadata?.filediff && typeof metadata.filediff === 'object') {
    const fd = metadata.filediff as Record<string, unknown>
    // 上游优先返回 patch 格式
    if (typeof fd.patch === 'string') {
      diffData = fd.patch
    }
    before = fd.before !== undefined ? String(fd.before) : undefined
    after = fd.after !== undefined ? String(fd.after) : undefined
  }

  // 判断是否是文件编辑类权限
  const isFileEdit = request.permission === 'edit' || request.permission === 'write'

  // 判断是否来自子 session（request.sessionID 可能是复合 key（SSE）或原始 id（轮询），统一按原始 id 比较）
  const requestServerId = splitSessionKey(request.sessionID).serverId
  const requestRawId = splitSessionKey(request.sessionID).sessionId
  const currentRawId = currentSessionId ? splitSessionKey(currentSessionId).sessionId : null
  const isFromChildSession = !!currentRawId && requestRawId !== currentRawId
  const childSessionInfo = isFromChildSession
    ? childSessionStore.getSessionInfo(
        request.sessionID.includes('::') ? request.sessionID : makeSessionKey(requestServerId, request.sessionID),
      )
    : null

  // 弹出/收起动画
  const { shouldRender, ref: animRef } = usePresence<HTMLDivElement>(!collapsed, {
    from: { opacity: 0, transform: 'translateY(16px)' },
    to: { opacity: 1, transform: 'translateY(0px)' },
    duration: 0.2,
  })

  if (!shouldRender) return null

  return (
    <div ref={animRef} className="absolute bottom-0 left-0 right-0 z-[10]">
      <div
        className="mx-auto pointer-events-auto chat-content-width-transition pb-2"
        style={{
          ...chatContentMaxWidthStyle,
          paddingLeft: isCompact ? 6 : 14,
          paddingRight: isCompact ? 6 : 14,
          paddingBottom: 'max(8px, var(--safe-area-inset-bottom, 8px))',
        }}
      >
        <div className="border border-edge-strong rounded-xl shadow-float bg-bg-100 overflow-hidden">
          <div className="bg-bg-000 rounded-t-xl">
            {/* Header */}
            <div className="flex items-center justify-between py-3 px-4">
              <div className="flex items-center gap-2">
                <div className="flex items-center justify-center text-text-100 w-5 h-5">
                  <PermissionListIcon size={20} />
                </div>
                <h3 className="text-ui-base leading-none font-medium text-text-100">
                  {t('permissionDialog.permission', { permission: request.permission })}
                </h3>
                {queueLength > 1 && (
                  <span className="text-ui-caption text-text-400 bg-bg-200 px-1.5 py-0.5 rounded">
                    {t('permissionDialog.moreCount', { count: queueLength - 1 })}
                  </span>
                )}
              </div>
              <NativeTooltip>
                <button
                  onClick={() => onCollapsedChange?.(true)}
                  className="p-1 rounded-md text-text-400 hover:text-text-200 hover:bg-hover transition-colors"
                  title={t('permissionDialog.minimize')}
                >
                  <ChevronDownIcon size={16} />
                </button>
              </NativeTooltip>
            </div>

            {/* Child session indicator */}
            {isFromChildSession && (
              <div className="px-4 pb-2 flex items-center gap-2">
                <UsersIcon className="w-3.5 h-3.5 text-info-100" />
                <span className="text-ui-caption text-info-100">
                  {t('permissionDialog.fromSubtask', {
                    title: childSessionInfo?.title || t('permissionDialog.subtaskFallback'),
                  })}
                </span>
              </div>
            )}

            <div className="border-t border-edge-strong" />

            {/* Content */}
            <div className="px-4 py-3 space-y-4 max-h-[45vh] overflow-y-auto custom-scrollbar">
              {/* Diff Preview for file edits */}
              {isFileEdit && (diffData || (before !== undefined && after !== undefined)) && (
                <div>
                  <p className="text-ui-caption text-text-400 mb-2">{t('permissionDialog.changesPreview')}</p>
                  <DiffView
                    diff={diffData}
                    before={before}
                    after={after}
                    filePath={filepath}
                    defaultCollapsed={false}
                    maxHeight={150}
                  />
                </div>
              )}

              {/* Request */}
              {request.patterns && request.patterns.length > 0 && (
                <ContentBlock
                  label={t('permissionDialog.request')}
                  content={request.patterns.map(p => p.replace(/\\n/g, '\n')).join('\n\n')}
                  language="bash"
                  maxHeight={150}
                  collapsible={false}
                />
              )}

              {/* Rule */}
              {request.always && request.always.length > 0 && (
                <ContentBlock
                  label={t('permissionDialog.rule')}
                  content={request.always.join('\n')}
                  language="bash"
                  maxHeight={80}
                  collapsible={false}
                />
              )}
            </div>

            {/* Actions */}
            <div className="px-3 py-3 space-y-[6px]">
              {/* Primary: Allow once */}
              <button
                onClick={() => onReply('once')}
                disabled={isReplying}
                className="w-full flex items-center justify-between px-3.5 py-2 rounded-md bg-primary text-primary-foreground shadow-[inset_0_1px_0_hsl(var(--always-white)/0.14),0_1px_2px_hsl(var(--always-black)/0.18)] hover:bg-primary/90 active:bg-primary/80 transition-colors font-medium text-ui-base disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <span>{isReplying ? t('common:sending') : t('permissionDialog.allowOnce')}</span>
                {!isReplying && <ReturnIcon />}
              </button>

              {/* Secondary: Always allow */}
              <button
                onClick={() => {
                  if (autoApproveStore.enabled) {
                    // 同时存 always + patterns，确保下次不管哪种格式都能命中
                    const rulePatterns = [...(request.always || []), ...(request.patterns || [])]
                    // 去重
                    const unique = [...new Set(rulePatterns)]
                    if (unique.length > 0) {
                      autoApproveStore.addRules(request.sessionID, request.permission, unique)
                      onAutoApprove?.(request.sessionID, request.permission, unique)
                      onReply('once')
                      return
                    }
                  }
                  // fallback：发送 always 给后端
                  onReply('always')
                }}
                disabled={isReplying}
                className="w-full flex items-center justify-between px-3.5 py-2 rounded-md border border-edge text-text-100 hover:bg-hover active:bg-selected transition-colors text-ui-base disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <span>{t('permissionDialog.alwaysAllow')}</span>
                <span className="text-ui-caption text-text-400">
                  {autoApproveStore.enabled ? t('permissionDialog.browserSession') : t('permissionDialog.thisSession')}
                </span>
              </button>

              {/* Tertiary: Reject */}
              <button
                onClick={() => onReply('reject')}
                disabled={isReplying}
                className="w-full flex items-center justify-between px-3.5 py-2 rounded-md text-text-300 hover:bg-hover active:bg-selected transition-colors text-ui-base disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <span>{t('common:reject')}</span>
                <span className="text-ui-caption text-text-500">Esc</span>
              </button>

              <p className="text-ui-sm text-text-500 pt-1 px-1 leading-relaxed">
                {autoApproveStore.enabled
                  ? t('permissionDialog.autoApproveEnabled')
                  : t('permissionDialog.changePermissionSettings')}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
