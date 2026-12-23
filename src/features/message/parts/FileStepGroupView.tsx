import { memo } from 'react'
import type { ToolPart } from '../../../types/message'
import { ToolPartView } from './ToolPartView'

export interface FileStepGroupViewProps {
  parts: ToolPart[]
  defaultExpanded: boolean
  isTurnActive: boolean
}

export const FileStepGroupView = memo(function FileStepGroupView({
  parts,
  defaultExpanded,
  isTurnActive,
}: FileStepGroupViewProps) {
  if (parts.length === 1) {
    return (
      <ToolPartView part={parts[0]} descriptive compact defaultExpanded={defaultExpanded} isStreaming={isTurnActive} />
    )
  }
  return (
    <div data-file-step-group>
      <ToolPartView
        part={parts[0]}
        mergedParts={parts}
        descriptive
        compact
        defaultExpanded={defaultExpanded}
        isStreaming={isTurnActive}
      />
    </div>
  )
})
