import { forwardRef } from 'react'
import { cn } from '../../utils/cn'
import { interactive } from '../../utils/interaction'
import { Spinner } from './Spinner'

type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'link' | 'danger'
type ButtonSize = 'sm' | 'md' | 'lg'

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  isLoading?: boolean
  children: React.ReactNode
}

const variantStyles: Record<ButtonVariant, string> = {
  // 顶部细微高光 + 轻纵深质感，不做 scale/translate 位移
  primary:
    'bg-primary text-primary-foreground shadow-[inset_0_1px_0_hsl(var(--always-white)/0.14),0_1px_2px_hsl(var(--always-black)/0.18)] hover:bg-primary/90 active:bg-primary/80 active:shadow-[inset_0_1px_2px_hsl(var(--always-black)/0.2)]',
  secondary:
    'bg-secondary text-secondary-foreground border border-edge-muted/80 shadow-[inset_0_1px_0_hsl(var(--always-white)/0.05),0_1px_2px_hsl(var(--always-black)/0.1)] hover:bg-secondary/85 hover:border-edge active:bg-selected active:shadow-none',
  outline:
    'bg-text-100/[0.025] border border-edge text-text-200 shadow-[inset_0_1px_0_hsl(var(--always-white)/0.04)] hover:bg-hover hover:border-edge-strong hover:text-text-100 active:bg-selected active:shadow-none',
  ghost: 'bg-transparent text-text-300 hover:bg-hover hover:text-text-100 active:bg-selected',
  link: 'bg-transparent text-accent-brand hover:underline underline-offset-4',
  danger:
    'bg-danger-100 text-oncolor-100 shadow-[inset_0_1px_0_hsl(var(--always-white)/0.16),0_1px_2px_hsl(var(--always-black)/0.18)] hover:bg-danger-200 active:bg-danger-000 active:shadow-[inset_0_1px_2px_hsl(var(--always-black)/0.22)]',
}

const sizeStyles: Record<ButtonSize, string> = {
  // 对齐 ZCode 的紧凑基线:默认 h-7,大号也只到 h-8(原 lg 为 h-10,偏粗)。
  sm: 'h-6 px-2.5 rounded-md text-ui-xs',
  md: 'h-7 px-3 rounded-lg text-ui-sm',
  lg: 'h-8 px-3.5 rounded-lg text-ui-sm',
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    { variant = 'primary', size = 'md', isLoading = false, className, children, disabled, type = 'button', ...props },
    ref,
  ) => {
    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || isLoading}
        data-haptic={variant === 'danger' ? 'strong' : variant === 'primary' ? 'medium' : 'light'}
        className={cn(
          'inline-flex cursor-pointer items-center justify-center gap-1.5 font-medium select-none',
          'transition-[background-color,border-color,color,box-shadow] duration-150',
          interactive.focusRingCompact,
          interactive.disabled,
          variantStyles[variant],
          sizeStyles[size],
          className,
        )}
        {...props}
      >
        {isLoading && <Spinner size="md" tone="current" />}
        {children}
      </button>
    )
  },
)

Button.displayName = 'Button'
