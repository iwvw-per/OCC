import { forwardRef } from 'react'
import * as CheckboxPrimitive from '@radix-ui/react-checkbox'
import { cn } from '../../utils/cn'
import { CheckIcon, MinusIcon } from '../Icons'

/**
 * Checkbox - 复选框
 *
 * 基于 Radix Checkbox：支持 indeterminate（半选）与键盘操作。
 */
export const Checkbox = forwardRef<React.ElementRef<typeof CheckboxPrimitive.Root>, React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>>(
  ({ className, ...props }, ref) => (
    <CheckboxPrimitive.Root
      ref={ref}
      className={cn(
        'inline-flex size-4 shrink-0 cursor-default-ui items-center justify-center rounded-sm border border-edge bg-tint-subtle transition-[background-color,border-color,box-shadow] duration-150',
        'hover:border-edge-strong hover:bg-hover',
        // 键盘焦点环由 index.css 的全局 :focus-visible 规则统一绘制（accent 内描边，
        // 不占盒模型、不覆盖 box-shadow），此处不再自带 ring，避免出现双重描边。
        'disabled:opacity-50 disabled:cursor-not-allowed',
        'data-[state=checked]:bg-primary data-[state=checked]:border-primary data-[state=checked]:text-primary-foreground data-[state=checked]:shadow-inset-raised-strong',
        'data-[state=indeterminate]:bg-primary data-[state=indeterminate]:border-primary data-[state=indeterminate]:text-primary-foreground data-[state=indeterminate]:shadow-inset-raised-strong',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator className="flex items-center justify-center text-current">
        {props.checked === 'indeterminate' ? <MinusIcon size={12} /> : <CheckIcon size={12} />}
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  ),
)
Checkbox.displayName = 'Checkbox'
