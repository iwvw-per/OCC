/* eslint-disable react-refresh/only-export-components -- 独立布局夹具入口，不参与应用热更新 */
import { createRoot } from 'react-dom/client'
import '../../src/index.css'
import { ToolSummaryText, RollingNumber } from '../../src/features/message/parts/ToolSummaryText'
import type { SummarySegment } from '../../src/features/message/toolStepsSummary'

const rows: Array<{ id: string; segments: SummarySegment[]; diff?: { add: number; del: number }; inlineIcons?: boolean }> = [
  {
    id: 'desktop-full',
    inlineIcons: true,
    segments: [
      { text: '思考 12', type: 'normal', category: 'think', count: 12 },
      { text: ' · ', type: 'normal' },
      { text: '搜索 4', type: 'normal', category: 'search', count: 4 },
      { text: ' · ', type: 'normal' },
      { text: '执行 5', type: 'normal', category: 'execute', count: 5 },
      { text: ' · ', type: 'normal' },
      { text: '读取 2', type: 'normal', category: 'read', count: 2 },
      { text: ' · ', type: 'normal' },
      { text: '编辑 7', type: 'normal', category: 'edit', count: 7 },
      { text: ' · ', type: 'normal' },
      { text: '写入 2', type: 'normal', category: 'write', count: 2 },
    ],
    diff: { add: 158, del: 16 },
  },
  {
    id: 'desktop-short',
    inlineIcons: true,
    segments: [
      { text: '思考 2', type: 'normal', category: 'think', count: 2 },
      { text: ' · ', type: 'normal' },
      { text: '工具 1', type: 'normal', category: 'other', count: 1 },
      { text: ' · ', type: 'normal' },
      { text: '读取 1', type: 'normal', category: 'read', count: 1 },
    ],
  },
  {
    id: 'mobile-no-icons',
    inlineIcons: false,
    segments: [
      { text: '思考 2', type: 'normal', category: 'think', count: 2 },
      { text: ' · ', type: 'normal' },
      { text: '执行 1', type: 'normal', category: 'execute', count: 1 },
      { text: ' · ', type: 'normal' },
      { text: '规划 2', type: 'normal', category: 'plan', count: 2 },
    ],
    diff: { add: 4, del: 4 },
  },
]

function Harness() {
  return (
    <div className="flex flex-col gap-4 p-6" style={{ width: 760 }}>
      {rows.map(row => (
        <div
          key={row.id}
          data-harness-row={row.id}
          className="flex items-center gap-1.5 text-ui-caption text-text-400"
        >
          <ToolSummaryText segments={row.segments} inlineIcons={row.inlineIcons} />
          {row.diff && (
            <span
              data-harness-diff=""
              className="inline-flex h-5 shrink-0 items-center gap-1 text-ui-xs font-medium leading-none tabular-nums"
            >
              {row.diff.add > 0 && (
                <span className="inline-flex h-5 items-center text-success-100">
                  +<RollingNumber value={String(row.diff.add)} className="text-success-100" />
                </span>
              )}
              {row.diff.del > 0 && (
                <span className="inline-flex h-5 items-center text-danger-100">
                  -<RollingNumber value={String(row.diff.del)} className="text-danger-100" />
                </span>
              )}
            </span>
          )}
        </div>
      ))}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Harness />)
