import { forwardRef } from 'react'
import { cn } from '../../utils/cn'
import { interactive } from '../../utils/interaction'
import { SpinnerIcon } from '../Icons'

type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'link' | 'danger'
type ButtonSize = 'sm' | 'md' | 'lg'

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  isLoading?: boolean
  children: React.ReactNode
}

const variantStyles: Record<ButtonVariant, string> = {
  // 按下反馈只用底色加深，不做 scale/translate —— 点击不应改变元素边界
  primary: 'bg-primary text-primary-foreground hover:bg-primary/85 active:bg-primary/75',
  secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/70 active:bg-secondary/80',
  outline: 'bg-transparent border border-edge text-text-200 hover:bg-hover hover:border-edge-strong',
  ghost: 'bg-transparent text-text-300 hover:bg-hover hover:text-text-100 active:bg-selected',
  link: 'bg-transparent text-accent-main-100 hover:underline underline-offset-4',
  danger: 'bg-danger-100 hover:bg-danger-200 active:bg-danger-200 text-oncolor-100',
}

const sizeStyles: Record<ButtonSize, string> = {
  // 对齐 ZCode 的紧凑基线:默认 h-7,大号也只到 h-8(原 lg 为 h-10,偏粗)。
  sm: 'h-6 px-2 rounded-md text-ui-sm',
  md: 'h-7 px-2.5 rounded-md text-ui-base',
  lg: 'h-8 px-3 rounded-lg text-ui-base',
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
        className={cn(
          'inline-flex items-center justify-center gap-2 font-medium',
          'transition-colors duration-150',
          interactive.focusRingCompact,
          interactive.disabled,
          variantStyles[variant],
          sizeStyles[size],
          className,
        )}
        {...props}
      >
        {isLoading && <SpinnerIcon size={14} className="animate-spin" />}
        {children}
      </button>
    )
  },
)

Button.displayName = 'Button'
