// ============================================
// WorkStatusSectionsDialog — 「面板板块」配置弹窗
// ============================================
//
// 每行：拖拽手柄 + 勾选框 + 名称。
// 顺序与显隐共用同一套稳定 id；隐藏的板块保留数据，只是不再显示。

import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { CheckIcon, GripVerticalIcon } from '../../components/Icons'
import { cn } from '../../utils/cn'
import { workStatusStore, useWorkStatus } from '../../store/workStatusStore'
import {
  areAllWorkStatusSectionsHidden,
  isWorkStatusSectionVisible,
  sanitizeWorkStatusSectionOrder,
  type WorkStatusSectionId,
} from './sections'

interface WorkStatusSectionsEditorProps {
  onClose: () => void
}

/** 工作状态面板内联板块配置视图（直接替换面板内容，无需弹窗） */
export const WorkStatusSectionsEditor = memo(function WorkStatusSectionsEditor({
  onClose,
}: WorkStatusSectionsEditorProps) {
  const { t } = useTranslation(['chat', 'common'])
  const state = useWorkStatus()
  const [dragId, setDragId] = useState<WorkStatusSectionId | null>(null)
  const [overId, setOverId] = useState<WorkStatusSectionId | null>(null)
  const dragIdRef = useRef<WorkStatusSectionId | null>(null)

  const sectionOrder = useMemo(() => sanitizeWorkStatusSectionOrder(state.order), [state.order])

  const handleDrop = useCallback(
    (targetId: WorkStatusSectionId) => {
      const sourceId = dragIdRef.current
      dragIdRef.current = null
      setDragId(null)
      setOverId(null)
      if (!sourceId || sourceId === targetId) return

      const from = sectionOrder.indexOf(sourceId)
      const to = sectionOrder.indexOf(targetId)
      if (from === -1 || to === -1) return
      const next = [...sectionOrder]
      next.splice(from, 1)
      next.splice(to, 0, sourceId)
      workStatusStore.setSectionOrder(next)
    },
    [sectionOrder],
  )

  const allVisible = state.hidden.length === 0
  const noneVisible = areAllWorkStatusSectionsHidden(state.hidden)

  return (
    <div className="flex flex-col px-2.5 py-2">
      <div className="flex h-6 items-center justify-between gap-2 px-1 pb-1">
        <span className="text-[12px] font-normal text-text-200">{t('chat:workStatus.sections.dialogTitle')}</span>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-5 items-center gap-1 rounded-md border border-edge-muted/80 bg-bg-000/60 px-2 text-[11px] font-medium text-text-200 transition-colors hover:border-edge hover:bg-hover hover:text-text-100 active:bg-selected"
        >
          <CheckIcon size={11} />
          <span>{t('common:done', { defaultValue: '完成' })}</span>
        </button>
      </div>

      <ul className="mt-1 flex flex-col gap-0.5">
        {sectionOrder.map(id => {
          const checked = isWorkStatusSectionVisible(state.hidden, id)
          const label = t(`chat:workStatus.section.${id}`)
          const isDragging = dragId === id
          const isOver = overId === id && dragId !== id
          return (
            <li
              key={id}
              onDragOver={event => {
                if (!dragIdRef.current || dragIdRef.current === id) return
                event.preventDefault()
                setOverId(id)
              }}
              onDragLeave={() => setOverId(prev => (prev === id ? null : prev))}
              onDrop={event => {
                event.preventDefault()
                handleDrop(id)
              }}
              className={cn(
                'flex h-7 items-center gap-2 rounded-md px-1 transition-colors hover:bg-hover/60',
                isDragging && 'opacity-40',
                isOver && 'bg-accent-main-100/10',
              )}
            >
              <span
                draggable
                onDragStart={event => {
                  dragIdRef.current = id
                  setDragId(id)
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', id)
                }}
                onDragEnd={() => {
                  dragIdRef.current = null
                  setDragId(null)
                  setOverId(null)
                }}
                aria-label={t('chat:workStatus.sections.reorder', { label })}
                className="inline-flex size-4 cursor-grab items-center justify-center text-text-500 active:cursor-grabbing"
              >
                <GripVerticalIcon size={13} />
              </span>

              <Checkbox
                checked={checked}
                onCheckedChange={next => workStatusStore.setSectionVisible(id, next === true)}
                aria-label={label}
              />

              <span className="min-w-0 flex-1 truncate text-[12.5px] text-text-200">{label}</span>
            </li>
          )
        })}
      </ul>

      {!allVisible ? (
        <div className="mt-2 flex items-center justify-between border-t border-edge-muted/50 pt-2 px-1">
          {noneVisible ? (
            <span className="text-[11px] text-danger-100">{t('chat:workStatus.sections.noneWarning')}</span>
          ) : (
            <span />
          )}
          <Button variant="ghost" size="sm" onClick={() => workStatusStore.setHiddenSections([])}>
            {t('chat:workStatus.sections.showAll')}
          </Button>
        </div>
      ) : null}
    </div>
  )
})
