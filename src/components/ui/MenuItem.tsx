import { CheckIcon } from '../Icons'
import { NativeTooltip } from './Tooltip'
import { cn } from '../../utils/cn'
import { interactive } from '../../utils/interaction'

interface MenuItemProps {
  label: string
  description?: string
  icon?: React.ReactNode
  disabled?: boolean
  selected?: boolean
  selectionRole?: 'menuitemradio' | 'option'
  onClick?: () => void
}

export function MenuItem({
  label,
  description,
  icon,
  disabled = false,
  selected = false,
  selectionRole,
  onClick,
}: MenuItemProps) {
  const selectionProps =
    selectionRole === 'menuitemradio'
      ? { role: selectionRole, 'aria-checked': selected, tabIndex: selected ? 0 : -1 }
      : selectionRole === 'option'
        ? { role: selectionRole, 'aria-selected': selected, tabIndex: selected ? 0 : -1 }
        : {}

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      {...selectionProps}
      className={cn(
        'group flex w-full items-start gap-2 rounded-md border-none bg-transparent px-2 py-1.5 text-left select-none',
        'transition-[background-color,box-shadow] duration-150',
        interactive.disabled,
        disabled
          ? 'text-text-500'
          : cn('cursor-default-ui hover:bg-hover active:bg-selected', interactive.focusRingCompact),
        selected &&
          !disabled &&
          'bg-selected/75 text-text-100 shadow-selected-inset',
      )}
    >
      {icon && (
        <span
          className={cn(
            'mt-0.5 flex h-4 w-4 flex-shrink-0 items-center justify-center transition-colors',
            selected && !disabled ? 'text-accent-main-100' : 'text-text-400',
          )}
        >
          {icon}
        </span>
      )}
      <div className="flex-1 min-w-0">
        <div
          className={`text-ui-caption ${disabled ? 'text-text-500' : selected ? 'font-medium text-text-100' : 'text-text-200'}`}
        >
          {label}
        </div>
        {description && (
          <NativeTooltip>
            <div className="text-ui-sm text-text-500 mt-0.5 line-clamp-2" title={description}>
              {description}
            </div>
          </NativeTooltip>
        )}
      </div>
      {selected && !disabled && (
        <span className="mt-0.5 flex-shrink-0 text-accent-main-100">
          <CheckIcon />
        </span>
      )}
    </button>
  )
}
