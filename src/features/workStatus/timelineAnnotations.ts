// ============================================
// timelineAnnotations — 讨论的纯查询函数
// ============================================

import type { TimelineAnnotation, TimelineAnnotationTarget } from '../../api/timeline'

/**
 * 按目标过滤讨论。
 *
 * 三类目标互斥:任务按任务 id、报告按报告 id、树只按树 id。
 * 不在这里做「父级也显示子级讨论」的包含关系 —— 详情页只回答
 * 「关于这一项别人说过什么」,把父级讨论混进来会让列表迅速失控。
 */
export function filterAnnotations(
  annotations: readonly TimelineAnnotation[],
  target: TimelineAnnotationTarget,
): TimelineAnnotation[] {
  return annotations
    .filter(item => {
      if (item.target.kind !== target.kind) return false
      if (item.target.tree !== target.tree) return false
      if (target.kind === 'task') return item.target.task === target.task
      if (target.kind === 'report') return item.target.report === target.report
      return true
    })
    .sort((left, right) => left.createdAt - right.createdAt)
}

/** 统计某一目标下的讨论条数。 */
export function countAnnotations(
  annotations: readonly TimelineAnnotation[],
  target: TimelineAnnotationTarget,
): number {
  return filterAnnotations(annotations, target).length
}
