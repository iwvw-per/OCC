// ============================================
// useModelSelection - 模型选择逻辑
// ============================================

import { useState, useCallback, useMemo, useEffect, useLayoutEffect, useRef } from 'react'
import { serverStore } from '../store/serverStore'
import type { ModelInfo } from '../api'
import {
  getModelKey,
  findModelByKey,
  getRecentModels,
  saveModelVariantPref,
  getModelVariantPref,
  getSessionModelSelection,
  saveSessionModelSelection,
} from '../utils/modelUtils'
import { serverStorage } from '../utils/perServerStorage'
import { STORAGE_KEY_SELECTED_MODEL } from '../constants'

interface UseModelSelectionOptions {
  models: ModelInfo[]
  sessionId?: string | null
}

interface UseModelSelectionReturn {
  selectedModelKey: string | null
  selectedVariant: string | undefined
  currentModel: ModelInfo | undefined
  handleModelChange: (modelKey: string, model: ModelInfo) => void
  handleVariantChange: (variant: string | undefined) => void
  restoreFromMessage: (
    model: { providerID: string; modelID: string } | null | undefined,
    variant: string | null | undefined,
  ) => boolean
}

export function useModelSelection({ models, sessionId = null }: UseModelSelectionOptions): UseModelSelectionReturn {
  const sessionSelection = sessionId ? getSessionModelSelection(sessionId) : undefined
  const initialSessionSelection = sessionId ? getSessionModelSelection(sessionId) : undefined
  const initialSessionModel = initialSessionSelection ? findModelByKey(models, initialSessionSelection.modelKey) : undefined

  const [{ selectedModelKey, selectedVariant }, setSelection] = useState<{
    selectedModelKey: string | null
    selectedVariant: string | undefined
  }>(() => {
    if (initialSessionSelection && initialSessionModel) {
      return {
        selectedModelKey: initialSessionSelection.modelKey,
        selectedVariant: initialSessionSelection.variant ?? getModelVariantPref(initialSessionSelection.modelKey),
      }
    }

    const initialModelKey = serverStorage.get(STORAGE_KEY_SELECTED_MODEL, serverStore.getActiveServerId())

    return {
      selectedModelKey: initialModelKey,
      selectedVariant: initialModelKey ? getModelVariantPref(initialModelKey) : undefined,
    }
  })
  const hydratedSessionRef = useRef<string | null>(initialSessionSelection && !initialSessionModel ? null : sessionId)
  const skipPersistenceRef = useRef<string | null>(null)
  const pendingRestoreRef = useRef<{ sessionId: string | null; modelKey: string; variant?: string | null } | null>(null)

  const persistedModel = selectedModelKey ? findModelByKey(models, selectedModelKey) : undefined
  const fallbackModel = useMemo(() => {
    if (models.length === 0) return undefined
    return getRecentModels(models, 1)[0] ?? models[0]
  }, [models])
  const currentModel = useMemo(() => persistedModel ?? fallbackModel, [persistedModel, fallbackModel])
  const resolvedModelKey = currentModel ? getModelKey(currentModel) : null
  const resolvedSelectedVariant = useMemo(() => {
    if (!resolvedModelKey) return undefined
    if (persistedModel && selectedModelKey === resolvedModelKey) return selectedVariant
    return getModelVariantPref(resolvedModelKey)
  }, [resolvedModelKey, persistedModel, selectedModelKey, selectedVariant])

  useEffect(() => {
    if (!sessionId) {
      hydratedSessionRef.current = null
      return
    }

    if (hydratedSessionRef.current === sessionId) return

    if (!sessionSelection) {
      hydratedSessionRef.current = sessionId
      return
    }

    const restoredModel = findModelByKey(models, sessionSelection.modelKey)
    if (!restoredModel) {
      pendingRestoreRef.current = {
        sessionId,
        modelKey: sessionSelection.modelKey,
        variant: sessionSelection.variant,
      }
      return
    }

    const nextVariant = sessionSelection.variant ?? getModelVariantPref(sessionSelection.modelKey)
    // Restoring the session-local model needs to happen before persistence runs,
    // otherwise the previous session's selection can be briefly written into the new session.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelection({
      selectedModelKey: sessionSelection.modelKey,
      selectedVariant: nextVariant,
    })
    skipPersistenceRef.current = sessionId
    hydratedSessionRef.current = sessionId
  }, [models, sessionId, sessionSelection])

  useEffect(() => {
    pendingRestoreRef.current = null
  }, [sessionId])

  useEffect(() => {
    const pending = pendingRestoreRef.current
    if (!pending || pending.sessionId !== sessionId) return
    const found = findModelByKey(models, pending.modelKey)
    if (!found) return
    pendingRestoreRef.current = null
    setSelection({
      selectedModelKey: pending.modelKey,
      selectedVariant: pending.variant ?? getModelVariantPref(pending.modelKey),
    })
    if (sessionId) hydratedSessionRef.current = sessionId
  }, [models, sessionId])

  useLayoutEffect(() => {
    // 模型列表尚未到达或暂时为空时，保留用户之前持久化的模型偏好，不要抹掉
    if (models.length === 0) return
    if (sessionId && sessionSelection && hydratedSessionRef.current !== sessionId) return
    const pending = pendingRestoreRef.current
    if (pending && pending.sessionId === sessionId && !persistedModel) return
    if (sessionId && skipPersistenceRef.current === sessionId) {
      skipPersistenceRef.current = null
      return
    }

    if (resolvedModelKey) {
      serverStorage.set(STORAGE_KEY_SELECTED_MODEL, resolvedModelKey, serverStore.getActiveServerId())
      if (sessionId) {
        saveSessionModelSelection(sessionId, resolvedModelKey, resolvedSelectedVariant)
      }
      return
    }

    serverStorage.remove(STORAGE_KEY_SELECTED_MODEL, serverStore.getActiveServerId())
  }, [models.length, resolvedModelKey, resolvedSelectedVariant, sessionId, sessionSelection, persistedModel])

  // 切换模型
  const handleModelChange = useCallback(
    (modelKey: string, _model: ModelInfo) => {
      // 先保存当前模型的 variant 偏好
      if (resolvedModelKey && resolvedSelectedVariant) {
        saveModelVariantPref(resolvedModelKey, resolvedSelectedVariant)
      }

      pendingRestoreRef.current = null
      if (sessionId) hydratedSessionRef.current = sessionId

      // 切换模型
      setSelection({
        selectedModelKey: modelKey,
        selectedVariant: getModelVariantPref(modelKey),
      })
    },
    [resolvedModelKey, resolvedSelectedVariant, sessionId],
  )

  // Variant 变化时保存偏好
  const handleVariantChange = useCallback(
    (variant: string | undefined) => {
      setSelection(prev => ({ ...prev, selectedVariant: variant }))
      if (resolvedModelKey) {
        saveModelVariantPref(resolvedModelKey, variant)
      }
    },
    [resolvedModelKey],
  )

  // 从会话元数据/消息中恢复模型选择；目标模型尚未拉到时先记下，待 models 到达后自动补齐
  const restoreFromMessage = useCallback(
    (model: { providerID: string; modelID: string } | null | undefined, variant: string | null | undefined) => {
      if (!model || !model.providerID || !model.modelID) return false

      const modelKey = `${model.providerID}:${model.modelID}`
      const exists = findModelByKey(models, modelKey)

      if (!exists) {
        pendingRestoreRef.current = { sessionId, modelKey, variant }
        return false
      }

      pendingRestoreRef.current = null
      if (sessionId) hydratedSessionRef.current = sessionId
      setSelection({
        selectedModelKey: modelKey,
        selectedVariant: variant ?? getModelVariantPref(modelKey),
      })
      return true
    },
    [models, sessionId],
  )

  return {
    selectedModelKey: resolvedModelKey,
    selectedVariant: resolvedSelectedVariant,
    currentModel,
    handleModelChange,
    handleVariantChange,
    restoreFromMessage,
  }
}
