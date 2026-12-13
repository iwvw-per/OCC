import { forwardRef } from 'react'
import { CloseIcon, SearchIcon } from '../Icons'
import { IconButton } from './IconButton'
import { cn } from '../../utils/cn'

export type SearchInputSize = 'sm' | 'md' | 'lg'

const sizeStyles: Record<SearchInputSize, { input: string; icon: string; iconSize: number; clearRight: string }> = {
  sm: {
    input: 'h-7 pl-8 text-ui-sm',
    icon: 'left-2.5',
    iconSize: 13,
    clearRight: 'right-1',
  },
  md: {
    input: 'h-8 pl-8 text-ui-caption',
    icon: 'left-2.5',
    iconSize: 14,
    clearRight: 'right-1.5',
  },
  lg: {
    input: 'h-9 pl-9 text-ui-caption',
    icon: 'left-3',
    iconSize: 14,
    clearRight: 'right-1.5',
  },
}

const SEARCH_FIELD_BASE =
  'min-w-0 w-full rounded-lg bg-bg-000/55 text-text-100 placeholder:text-text-400 outline-none border border-edge-muted/85 ' +
  'transition-[background-color,border-color] duration-150 ' +
  'hover:border-edge hover:bg-bg-000/85 ' +
  'focus-visible:border-edge-strong focus-visible:bg-bg-000 focus-visible:hover:border-edge-strong focus-visible:hover:bg-bg-000 ' +
  'disabled:opacity-40 disabled:cursor-not-allowed'

export interface SearchInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size' | 'type'> {
  inputSize?: SearchInputSize
  /** 传入后在有值时自动显示清空按钮 */
  onClear?: () => void
  /** 清空按钮的可访问标签 */
  clearLabel?: string
  /** 外层容器类名（如 flex-1 / mb-3） */
  containerClassName?: string
}

/**
 * SearchInput - 统一搜索输入框
 *
 * 收敛 FileExplorer / SkillPanel / ModelsSettings / KeybindingsSection / SettingsSearch
 * 等处重复手写的搜索框，保证图标间距、清空按钮、聚焦态与圆角全站一致。
 */
export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(
  (
    {
      inputSize = 'md',
      onClear,
      clearLabel = 'Clear',
      containerClassName,
      className,
      value,
      disabled,
      ...props
    },
    ref,
  ) => {
    const style = sizeStyles[inputSize]
    const hasValue = typeof value === 'string' ? value.length > 0 : Boolean(value)
    const showClear = Boolean(onClear && hasValue && !disabled)

    return (
      <div className={cn('relative group min-w-0', containerClassName)}>
        <SearchIcon
          size={style.iconSize}
          className={cn(
            'pointer-events-none absolute top-1/2 -translate-y-1/2 text-text-400 transition-colors duration-150 group-focus-within:text-text-200',
            style.icon,
          )}
        />
        <input
          ref={ref}
          type="text"
          value={value}
          disabled={disabled}
          spellCheck={false}
          autoCorrect="off"
          autoComplete="off"
          autoCapitalize="off"
          className={cn(
            SEARCH_FIELD_BASE,
            style.input,
            showClear ? (inputSize === 'lg' ? 'pr-9' : 'pr-8') : 'pr-3',
            className,
          )}
          {...props}
        />
        {showClear && (
          <IconButton
            size="xs"
            onClick={onClear}
            className={cn('absolute top-1/2 -translate-y-1/2', style.clearRight)}
            aria-label={clearLabel}
            title={clearLabel}
          >
            <CloseIcon size={12} />
          </IconButton>
        )}
      </div>
    )
  },
)
SearchInput.displayName = 'SearchInput'
