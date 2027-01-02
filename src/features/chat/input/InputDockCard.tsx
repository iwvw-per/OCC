import type { ReactNode } from 'react'
import { ChevronDownIcon } from '../../../components/Icons'
import { NativeTooltip } from '../../../components/ui'
import { cn } from '../../../utils/cn'

export type InputDockIconTone = 'terminal' | 'plan' | 'goal' | 'queue' | 'selection'

const ICON_TONE_CLASS: Record<InputDockIconTone, string> = {
  terminal: 'text-tool-exec',
  plan: 'text-tool-plan',
  goal: 'text-tool-task',
  queue: 'text-tool-search',
  selection: 'text-tool-read',
}

interface InputDockCardProps {
  icon: ReactNode
  iconTone?: InputDockIconTone
  label: ReactNode
  badge?: ReactNode
  meta?: ReactNode
  headerActions?: ReactNode
  children?: ReactNode
  actions?: ReactNode
  footer?: ReactNode
  progress?: ReactNode
  status?: string
  className?: string
  collapsible?: boolean
  expanded?: boolean
  onToggle?: () => void
  expandLabel?: string
  collapseLabel?: string
  rootAttrs?: Record<string, string | undefined>
  'data-testid'?: string
}

export function InputDockCard({
  icon,
  iconTone,
  label,
  badge,
  meta,
  headerActions,
  children,
  actions,
  footer,
  progress,
  status,
  className,
  collapsible = false,
  expanded = true,
  onToggle,
  expandLabel = '展开',
  collapseLabel = '收起',
  rootAttrs,
  'data-testid': testId,
}: InputDockCardProps) {
  const hasBody = Boolean(children || actions || footer)
  const body = hasBody ? (
    <>
      {(children || actions) && (
        <div className="flex items-center gap-2 px-1">
          {children && <div className="min-w-0 flex-1">{children}</div>}
          {actions && <div className="flex shrink-0 items-center gap-0.5">{actions}</div>}
        </div>
      )}
      {footer && <div className="px-1 pt-0.5 text-ui-caption text-text-400">{footer}</div>}
    </>
  ) : null

  const renderBody = (position: 'above' | 'below') => (
    <div className={position === 'above' ? 'pb-1' : 'pt-0.5'}>{body}</div>
  )

  return (
    <div
      className={cn(
        'pointer-events-auto w-full min-w-0 rounded-composer-dock border border-edge-muted/90 px-2.5 py-1.5',
        'bg-bg-000/70 shadow-inset-raised',
        className,
      )}
      data-input-dock-card
      data-dock-status={status}
      data-testid={testId}
      {...rootAttrs}
    >
      {body &&
        (collapsible ? (
          <div
            data-dock-collapsible=""
            data-state={expanded ? 'open' : 'closed'}
            aria-hidden={!expanded}
            inert={!expanded}
            className={cn(
              'grid transition-[grid-template-rows] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
              expanded ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]',
            )}
          >
            <div className="min-h-0 overflow-hidden">{renderBody('above')}</div>
          </div>
        ) : null)}

      <div className="flex min-h-7 items-center gap-1.5 px-1 text-ui-caption text-text-400">
        <span
          className={cn(
            'inline-flex shrink-0 items-center justify-center',
            iconTone ? ICON_TONE_CLASS[iconTone] : 'text-text-400',
          )}
          aria-hidden="true"
        >
          {icon}
        </span>
        {collapsible ? (
          <NativeTooltip>
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={expanded}
              title={expanded ? collapseLabel : expandLabel}
              className="inline-flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 text-left font-medium leading-none text-text-300 transition-colors hover:bg-hover active:bg-selected"
            >
              <span className="min-w-0 truncate">{label}</span>
              <ChevronDownIcon
                size={12}
                className={cn(
                  'shrink-0 text-text-400 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                  expanded && 'rotate-180',
                )}
              />
            </button>
          </NativeTooltip>
        ) : (
          <span className="inline-flex min-w-0 items-center truncate font-medium leading-none text-text-300">
            {label}
          </span>
        )}
        {badge}
        {meta && <span className="ml-auto shrink-0 tabular-nums">{meta}</span>}
        {headerActions && (
          <span className={cn('flex shrink-0 items-center gap-0.5', !meta && 'ml-auto')}>{headerActions}</span>
        )}
      </div>

      {progress && <div className="px-1 pt-1.5">{progress}</div>}

      {body && !collapsible && renderBody('below')}
    </div>
  )
}
