import { forwardRef } from 'react'
import { cn } from '../../utils/cn'

/**
 * Input - 单行文本输入
 *
 * 样式对齐 settings 的 settingsFieldClass（边框 + 焦点 ring 走 accent 令牌），
 * 让设置页与其它模块使用同一套输入框外观。
 */
export type InputSize = 'sm' | 'md'

const sizeStyles: Record<InputSize, string> = {
  sm: 'h-7 px-2 text-ui-sm',
  md: 'h-8 px-3 text-ui-caption',
}

const FIELD_BASE =
  'min-w-0 w-full rounded-lg bg-bg-000/55 text-text-100 placeholder:text-text-400 outline-none border border-edge-muted/90 ' +
  'transition-[background-color,border-color] duration-150 ' +
  'hover:border-edge hover:bg-bg-000/85 ' +
  'focus-visible:border-edge-strong focus-visible:bg-bg-000 focus-visible:hover:border-edge-strong focus-visible:hover:bg-bg-000 ' +
  'disabled:opacity-40 disabled:cursor-not-allowed'

export interface InputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  inputSize?: InputSize
}

export const Input = forwardRef<HTMLInputElement, InputProps>(({ className, inputSize = 'md', ...props }, ref) => (
  <input ref={ref} className={cn(FIELD_BASE, sizeStyles[inputSize], className)} {...props} />
))
Input.displayName = 'Input'

export type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement>

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      FIELD_BASE,
      'px-3 py-2 text-ui-caption resize-y leading-relaxed custom-scrollbar',
      className,
    )}
    {...props}
  />
))
Textarea.displayName = 'Textarea'
