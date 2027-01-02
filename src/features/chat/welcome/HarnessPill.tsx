import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDownIcon, CheckIcon } from '../../../components/Icons'
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui'
import { HarnessIcon } from '../../../components/HarnessIcon'
import { useDelayedRender } from '../../../hooks'
import { cn } from '../../../utils/cn'
import { interactive } from '../../../utils/interaction'

export interface HarnessPillOption {
  serverId: string
  harness: string
  label: string
}

interface HarnessPillProps {
  active: boolean
  options: HarnessPillOption[]
  value?: string
  onChange: (serverId: string) => void
}

const PILL_EXIT_MS = 200

export function HarnessPill({ active, options, value, onChange }: HarnessPillProps) {
  const { t } = useTranslation('chat')
  const shouldRender = useDelayedRender(active, PILL_EXIT_MS)
  const [openState, setOpenState] = useState<{ active: boolean; open: boolean }>({ active, open: false })
  const open = openState.active === active && openState.open
  const effectiveOpen = open && active
  const setOpen = (next: boolean) => setOpenState({ active, open: next })
  const current = options.find(option => option.serverId === value) ?? options[0]

  if (!shouldRender || !current) return null

  return (
    <Popover open={effectiveOpen} onOpenChange={next => setOpen(next)}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-harness-selector
          aria-expanded={effectiveOpen}
          aria-label={`${t('inputToolbar.harness')}: ${current.label}`}
          className={cn(
            'pointer-events-auto inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-composer px-2.5 py-1 text-ui-caption font-medium text-text-300 transition-[opacity,background-color] duration-150 hover:bg-hover active:bg-selected',
            interactive.focusRingCompact,
            !active && 'opacity-0 pointer-events-none',
          )}
        >
          <HarnessIcon harness={current.harness} size={14} />
          <span className="min-w-0 max-w-[180px] truncate">{current.label}</span>
          <ChevronDownIcon
            className={cn('size-3 shrink-0 opacity-70 transition-transform', effectiveOpen && 'rotate-180')}
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        className="w-56 rounded-xl border border-popover-border bg-menu p-1.5 shadow-floating"
      >
        {options.map(option => {
          const selected = option.serverId === current.serverId
          return (
            <button
              key={option.serverId}
              type="button"
              role="option"
              aria-selected={selected}
              onClick={() => {
                onChange(option.serverId)
                setOpen(false)
              }}
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-caption text-text-200',
                interactive.row,
              )}
            >
              <HarnessIcon harness={option.harness} size={14} />
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              {selected && <CheckIcon className="size-3.5 shrink-0 text-success-100" />}
            </button>
          )
        })}
      </PopoverContent>
    </Popover>
  )
}
