import type { ModelInfo } from '../../api'
import { getModelKey } from '../../utils/modelUtils'

export interface SelectableModels {
  selectableModels: ModelInfo[]
  allModelsHidden: boolean
  someModelsHidden: boolean
}

export function resolveSelectableModels(
  models: ModelInfo[],
  hiddenProviderNames: string[],
  hiddenModelKeys: string[],
): SelectableModels {
  const hiddenProviderSet = new Set(hiddenProviderNames)
  const hiddenModelKeySet = new Set(hiddenModelKeys)
  const visible = models.filter(
    model => !hiddenProviderSet.has(model.providerName) && !hiddenModelKeySet.has(getModelKey(model)),
  )
  const allModelsHidden = models.length > 0 && visible.length === 0
  return {
    selectableModels: allModelsHidden ? models : visible,
    allModelsHidden,
    someModelsHidden: visible.length > 0 && visible.length < models.length,
  }
}
