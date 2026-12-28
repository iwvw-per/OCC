// ============================================
// cn - 类名合并工具
//
// 用 clsx 处理条件类名,再用 tailwind-merge 消解冲突:后出现的同类
// Tailwind 类会覆盖先出现的(如默认 `px-3` 与调用方传入 `px-5`)。
// 这是所有 ui/ 组件接受 className 覆盖的约定基础。
// ============================================

import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

/**
 * 让 tailwind-merge 认识 ZCode 字号令牌(text-ui-*)。
 *
 * 默认配置里 text-<x> 会先尝试按已知 font-size 匹配,匹配不到就落到
 * text-color 组。`text-ui-sm` 不在内置字号表里,于是被当成颜色类,
 * 与紧随其后的 `text-text-400` 冲突并被丢弃 —— 合并后元素退回继承字号,
 * 表现为「有些元素字号不对」。
 *
 * 这里把 text-ui-* 显式登记进 font-size 组:既保证字号类不被颜色类覆盖,
 * 也保留 `text-ui-sm text-ui-base` 这类后者覆盖前者的正常语义。
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        {
          text: [
            'ui-2xs',
            'ui-xs',
            'ui-sm',
            'ui-caption',
            'ui-base',
            'ui-lg',
            'ui-xl',
            'ui-settings-title',
            'ui-settings-title-lg',
            'mobile-input-safe',
          ],
        },
      ],
      /**
       * 自定义圆角档位（`src/index.css` 的 `@theme` 里以 `--radius-*` 定义）。
       *
       * tailwind-merge 只认识内建刻度，`rounded-tabs-sm` 这类派生 token 会被
       * 判成「不认识的类」而不进 rounded 组 —— 结果是组件默认圆角与调用方传入
       * 的圆角同时输出，谁生效取决于 CSS 顺序，覆盖关系失效。这里显式登记。
       */
      rounded: [
        'rounded-micro',
        'rounded-inline-code',
        'rounded-capsule',
        'rounded-composer',
        'rounded-composer-tray',
        'rounded-composer-dock',
        'rounded-composer-control',
        'rounded-composer-control-touch',
        'rounded-tabs-sm',
        'rounded-tabs-sm-inner',
        'rounded-tabs-md',
        'rounded-tabs-md-inner',
        'rounded-tabs-lg',
        'rounded-tabs-lg-inner',
      ],
      /**
       * 内高光/内描边阴影档位（`--shadow-inset-*` / `--shadow-selected-inset` 等）。
       * 不登记时会被当成 shadow-color 组，与 `shadow-floating` 之类的 box-shadow
       * 类共存，两条 `box-shadow` 声明互相覆盖。
       */
      shadow: [
        'shadow-float',
        'shadow-raised',
        'shadow-floating',
        'shadow-button',
        'shadow-inset-highlight',
        'shadow-inset-edge',
        'shadow-inset-edge-strong',
        'shadow-inset-border',
        'shadow-inset-accent',
        'shadow-inset-well',
        'shadow-inset-raised',
        'shadow-inset-raised-strong',
        'shadow-selected-inset',
        'shadow-toggle-inset',
        'shadow-accent-inset',
      ],
    },
  },
})

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
