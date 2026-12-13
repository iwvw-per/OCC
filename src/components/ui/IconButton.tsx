import { forwardRef } from 'react'
import { cn } from '../../utils/cn'
import { interactive } from '../../utils/interaction'
import { Tooltip } from './Tooltip'

type IconButtonSize = 'xs' | 'sm' | 'md' | 'lg'
type IconButtonVariant = 'ghost' | 'solid' | 'danger'

interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  size?: IconButtonSize
  variant?: IconButtonVariant
  'aria-label': string
  children: React.ReactNode
}

const sizeStyles: Record<IconButtonSize, string> = {
  // 圆角按规范刻度：size-5/6 为紧凑控件取 rounded-sm(4px)，
  // size-8 取 rounded-md(6px)。原先 xs 用 rounded(4px 的旧别名)、
  // sm 用 rounded-md，两者对 size-5/size-6 而言占比偏大且刻度不统一。
  xs: 'size-5 rounded-sm',
  sm: 'size-6 rounded-sm',
  md: 'size-8 rounded-md',
  lg: 'size-10 rounded-md',
}

const variantStyles: Record<IconButtonVariant, string> = {
  // hover 只用底色，不用 ring（ring 专供键盘焦点）
  ghost: 'bg-transparent text-text-400 hover:bg-hover hover:text-text-100',
  solid:
    'bg-primary text-primary-foreground shadow-[inset_0_1px_0_hsl(var(--always-white)/0.14),0_1px_2px_hsl(var(--always-black)/0.18)] hover:bg-primary/90 active:bg-primary/80 active:shadow-[inset_0_1px_2px_hsl(var(--always-black)/0.2)]',
  danger: 'bg-transparent text-text-400 hover:bg-danger-100/12 hover:text-danger-100 active:bg-danger-100/20',
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ size = 'md', variant = 'ghost', className, children, disabled, type = 'button', title, ...props }, ref) => {
    const button = (
      <button
        ref={ref}
        type={type}
        disabled={disabled}
        data-icon-button
        data-haptic={variant === 'danger' ? 'strong' : 'light'}
        className={cn(
          'inline-flex shrink-0 cursor-pointer items-center justify-center transition-[background-color,color,box-shadow] duration-150',
          // 按下反馈用底色，不用 scale —— 点击不应改变元素边界
          'active:bg-selected disabled:active:bg-transparent',
          interactive.focusRingCompact,
          interactive.disabled,
          sizeStyles[size],
          variantStyles[variant],
          className,
        )}
        {...props}
      >
        {children}
      </button>
    )

    // 有 title 时升级为自绘提示(原生 title 无法统一延迟与样式);
    // 元素自身已要求 aria-label,移除原生 title 不影响无障碍。
    if (!title) return button
    return <Tooltip content={title}>{button}</Tooltip>
  },
)

IconButton.displayName = 'IconButton'
