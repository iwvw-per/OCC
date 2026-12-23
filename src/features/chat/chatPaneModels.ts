import type { ModelInfo } from '../../api'
import { getModelKey } from '../../utils/modelUtils'

export interface SelectableModels {
  selectableModels: ModelInfo[]
}

export function resolveSelectableModels(
  models: ModelInfo[],
  hiddenProviderNames: string[],
  hiddenModelKeys: string[],
): SelectableModels {
  const hiddenProviderSet = new Set(hiddenProviderNames)
  const hiddenModelKeySet = new Set(hiddenModelKeys)
  const selectableModels = models.filter(
    model => !hiddenProviderSet.has(model.providerName) && !hiddenModelKeySet.has(getModelKey(model)),
  )
  return { selectableModels }
}
