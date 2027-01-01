import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { logger } from '../../../utils/logger'
import { useTranslation } from 'react-i18next'
import { NativeTooltip, Button, Dialog, Spinner } from '../../../components/ui'
import {
  AlertCircleIcon,
  CheckIcon,
  CloseIcon,
  SettingsIcon,
  UndoIcon,
  GlobeIcon,
  CpuIcon,
  AgentIcon,
  KeyboardIcon,
  LayersIcon,
  PlugIcon,
  SunIcon,
  QuestionIcon,
  CogIcon,
} from '../../../components/Icons'
import { SettingsSearch } from '../SettingsSearch'
import { getConfig, getGlobalConfig, getProviderConfigs, listAvailableShells, saveConfig } from '../../../api'
import type { Config } from '../../../types/api/config'
import { useCurrentDirectory, useIsMobile } from '../../../hooks'
import { SettingsSection } from './SettingsUI'
import {
  validateConfig,
  validationDrillTargetForError,
  type ValidationDrillTarget,
  type ValidationError,
} from './configEditorValidation'
import { ValidationDrillTargetContext } from './configEditorDrillState'
import { DraftErrorContext, DraftNavigationContext, JsonDraftErrorContext } from './configEditorJsonDraft'
import { SECTION_IDS, SECTION_META } from './configEditorMeta'
import { buildConfigEditorSearchItems, type ConfigEditorSearchItem } from './configEditorSearch'
import { SectionRouter } from './configEditorSections'
import type { Choice, JsonRecord, SectionID } from './configEditorTypes'
import { clone, getObject, isRecord, sameValue, tx } from './configEditorUtils'
import { cn } from '../../../utils/cn'
import { interactive } from '../../../utils/interaction'

const CONFIG_TAB_ICONS: Record<SectionID, React.ReactNode> = {
  general: <CogIcon size={15} />,
  server: <GlobeIcon size={15} />,
  providers: <CpuIcon size={15} />,
  agents: <AgentIcon size={15} />,
  commands: <KeyboardIcon size={15} />,
  skills: <LayersIcon size={15} />,
  plugins: <PlugIcon size={15} />,
  mcp: <PlugIcon size={15} />,
  permissions: <LayersIcon size={15} />,
  formatters: <CogIcon size={15} />,
  lsp: <GlobeIcon size={15} />,
  attachments: <LayersIcon size={15} />,
  runtime: <CpuIcon size={15} />,
  experimental: <SunIcon size={15} />,
  compatibility: <QuestionIcon size={15} />,
  advanced: <CogIcon size={15} />,
}

const CONFIG_SECTION_GROUPS: { en: string; zh: string; sections: SectionID[] }[] = [
  { en: 'Core', zh: '核心', sections: ['general', 'server'] },
  { en: 'Extensions', zh: '扩展', sections: ['commands', 'skills', 'plugins', 'providers', 'agents', 'mcp'] },
  { en: 'Tools', zh: '工具', sections: ['permissions', 'formatters', 'lsp'] },
  { en: 'Advanced', zh: '高级', sections: ['attachments', 'runtime', 'experimental', 'compatibility', 'advanced'] },
]

function ConfigEditorDialog({ isOpen, onClose, serverId }: { isOpen: boolean; onClose: () => void; serverId?: string }) {
  const { t, i18n } = useTranslation('settings')
  const lang = i18n.language
  const directory = useCurrentDirectory()
  const isMobile = useIsMobile()
  const [section, setSection] = useState<SectionID>('general')
  const [config, setConfig] = useState<Config>({} as Config)
  const [original, setOriginal] = useState<Config>({} as Config)
  const [effective, setEffective] = useState<Config>({} as Config)
  const [shells, setShells] = useState<Choice[]>([])
  const [models, setModels] = useState<Choice[]>([])
  const [providerCatalog, setProviderCatalog] = useState<JsonRecord>({})
  const [loading, setLoading] = useState(false)
  const [validating, setValidating] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [schemaWarning, setSchemaWarning] = useState<string | null>(null)
  const [validationErrors, setValidationErrors] = useState<ValidationError[]>([])
  const [validationDrillTarget, setValidationDrillTarget] = useState<ValidationDrillTarget | null>(null)
  const [jsonDraftErrors, setJsonDraftErrors] = useState<Set<string>>(() => new Set())
  const [draftErrors, setDraftErrors] = useState<Set<string>>(() => new Set())
  const loadRequestRef = useRef(0)
  const saveRequestRef = useRef(0)
  const scrollRef = useRef<HTMLElement>(null)
  const searchHighlightFrameRef = useRef<number | null>(null)
  const searchHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const drillTargetKeyRef = useRef(0)
  const dirty = !sameValue(config, original)
  const busy = loading || validating || saving
  const deferredConfig = useDeferredValue(config)
  const searchItems = useMemo(
    () => buildConfigEditorSearchItems(deferredConfig as JsonRecord, lang),
    [deferredConfig, lang],
  )

  const reportJsonDraftError = useCallback((id: string, invalid: boolean) => {
    setJsonDraftErrors(prev => {
      const next = new Set(prev)
      if (invalid) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const reportDraftError = useCallback((id: string, invalid: boolean) => {
    setDraftErrors(prev => {
      const next = new Set(prev)
      if (invalid) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const updateConfig = useCallback((next: Config) => {
    setConfig(next)
    setValidationErrors([])
  }, [])

  const canNavigate = useCallback(() => {
    if (jsonDraftErrors.size === 0 && draftErrors.size === 0) return true
    setError(
      tx(
        'Fix the current invalid or unfinished editor before leaving it.',
        '离开当前页面前，请先修复无效或未完成的编辑框。',
        lang,
      ),
    )
    return false
  }, [draftErrors, jsonDraftErrors, lang])

  const switchSection = (next: SectionID) => {
    if (!canNavigate()) return false
    setSection(next)
    setValidationDrillTarget(null)
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ top: 0 }))
    return true
  }

  const handleSectionKeyDown = (event: React.KeyboardEvent) => {
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
    event.preventDefault()
    const direction = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1
    const index = SECTION_IDS.indexOf(section)
    const next = SECTION_IDS[(index + direction + SECTION_IDS.length) % SECTION_IDS.length]
    if (switchSection(next)) requestAnimationFrame(() => document.getElementById(`config-tab-${next}`)?.focus())
  }
  const activePanelId = `config-panel-${section}`

  useEffect(() => {
    if (!isOpen) return
    const frameId = requestAnimationFrame(() => {
      document.getElementById(`config-tab-${section}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
    return () => cancelAnimationFrame(frameId)
  }, [isOpen, section])

  const requestClose = () => {
    if (saving || validating) return
    if (dirty && !window.confirm(t('config.discardChangesConfirm'))) return
    onClose()
  }

  const load = useCallback(async () => {
    if (!isOpen) return
    const request = ++loadRequestRef.current
    saveRequestRef.current += 1
    setLoading(true)
    setValidating(false)
    setSaving(false)
    setConfig({} as Config)
    setOriginal({} as Config)
    setEffective({} as Config)
    setError(null)
    setSchemaWarning(null)
    setValidationErrors([])
    setValidationDrillTarget(null)
    try {
      const [global, nextEffective, shellList, providers] = await Promise.all([
        getGlobalConfig(serverId),
        getConfig(directory, serverId),
        listAvailableShells(directory, serverId).catch(() => []),
        getProviderConfigs(directory, serverId).catch(() => undefined),
      ])
      const modelChoices: Choice[] = []
      if (isRecord(providers)) {
        for (const [providerID, provider] of Object.entries(providers)) {
          if (!isRecord(provider) || !isRecord(provider.models)) continue
          for (const modelID of Object.keys(provider.models)) {
            modelChoices.push({ value: `${providerID}/${modelID}`, label: `${providerID}/${modelID}` })
          }
        }
      }
      if (request !== loadRequestRef.current) return
      setOriginal(clone(global))
      setConfig(clone(global))
      setJsonDraftErrors(new Set())
      setDraftErrors(new Set())
      setEffective(nextEffective)
      setProviderCatalog(isRecord(providers) ? providers : {})
      setShells([
        { value: '', label: t('config.shellAuto') },
        ...shellList.map(shell => ({
          value: shell.name === shell.path ? shell.path : shell.name,
          label: shell.name,
          hint: shell.path,
          disabled: !shell.acceptable,
        })),
      ])
      setModels(modelChoices)
    } catch (err) {
      if (request !== loadRequestRef.current) return
      setError(err instanceof Error ? err.message : t('config.loadFailed'))
    } finally {
      if (request === loadRequestRef.current) setLoading(false)
    }
  }, [directory, isOpen, serverId, t])

  useEffect(() => {
    if (isOpen) void load()
    else {
      loadRequestRef.current += 1
      saveRequestRef.current += 1
    }
  }, [isOpen, load])

  useEffect(() => {
    if (isOpen) return
    if (searchHighlightFrameRef.current !== null) {
      cancelAnimationFrame(searchHighlightFrameRef.current)
      searchHighlightFrameRef.current = null
    }
    if (searchHighlightTimerRef.current) {
      clearTimeout(searchHighlightTimerRef.current)
      searchHighlightTimerRef.current = null
    }
    scrollRef.current?.querySelector('.settings-search-highlight')?.classList.remove('settings-search-highlight')
  }, [isOpen])

  useEffect(
    () => () => {
      if (searchHighlightFrameRef.current !== null) cancelAnimationFrame(searchHighlightFrameRef.current)
      if (searchHighlightTimerRef.current) clearTimeout(searchHighlightTimerRef.current)
    },
    [],
  )

  const save = async () => {
    const request = ++saveRequestRef.current
    setError(null)
    setValidationErrors([])
    setValidationDrillTarget(null)
    if (jsonDraftErrors.size > 0 || draftErrors.size > 0) {
      setError(tx('Fix invalid or unfinished editors before saving.', '保存前请先修复无效或未完成的编辑框。', lang))
      return
    }
    const snapshot = clone(config)
    setValidating(true)
    let officialResult: { errors: ValidationError[]; unavailable?: string }
    try {
      const { validateAgainstOfficialConfigSchema } = await import('./configOfficialValidator')
      officialResult = await validateAgainstOfficialConfigSchema(snapshot)
    } catch (error) {
      officialResult = { errors: [], unavailable: error instanceof Error ? error.message : String(error) }
    } finally {
      if (request === saveRequestRef.current) setValidating(false)
    }
    if (request !== saveRequestRef.current) return
    const schemaUnavailableMessage = officialResult.unavailable
      ? tx(
          'Official schema could not be loaded; this save relies on OpenCode server validation.',
          '无法加载官方 schema；本次保存将依赖 OpenCode 服务端校验。',
          lang,
        )
      : null
    setSchemaWarning(schemaUnavailableMessage)
    const nextValidationErrors = [...officialResult.errors, ...validateConfig(snapshot, lang, original)]
    if (nextValidationErrors.length > 0) {
      setValidationErrors(nextValidationErrors)
      return
    }
    setSaving(true)
    try {
      // saveConfig 内部：算 patch → 读目标文件原始内容 → 合入 → fs.write → location.reload。
      // 不能用「合并后的生效配置」整体回写，否则会把项目级配置的内容复制进全局配置。
      await saveConfig(original, snapshot, serverId)
      if (request !== saveRequestRef.current) return
      setOriginal(clone(snapshot))
      setConfig(current => (sameValue(current, snapshot) ? clone(snapshot) : current))
      try {
        // reload 之后重新读一次生效配置，确认服务端真的接受了这份改动
        const nextEffective = await getConfig(directory, serverId)
        if (request !== saveRequestRef.current) return
        setEffective(nextEffective)
      } catch (refreshError) {
        if (request !== saveRequestRef.current) return
        setError(
          tx(
            'Config was saved, but the effective config could not be refreshed.',
            '配置已保存，但无法刷新生效配置。',
            lang,
          ),
        )
        logger.warn('[ConfigSettings] Failed to refresh effective config after save:', refreshError)
      }
    } catch (err) {
      if (request !== saveRequestRef.current) return
      setError(err instanceof Error ? err.message : t('config.saveFailed'))
    } finally {
      if (request === saveRequestRef.current) setSaving(false)
    }
  }

  const agents = useMemo(() => {
    const names = new Set([
      'build',
      'plan',
      'general',
      'explore',
      ...Object.keys(getObject(config, 'agent')),
      ...Object.keys(getObject(effective, 'agent')),
    ])
    return Array.from(names)
      .sort()
      .map(value => ({ value, label: value }))
  }, [config, effective])

  const openValidationError = (error: ValidationError) => {
    if (!canNavigate()) return
    const target = validationDrillTargetForError(error)
    setSection(target.section)
    setValidationDrillTarget({ ...target, key: `${error.path}:${++drillTargetKeyRef.current}` })
  }

  const openSearchItem = (item: ConfigEditorSearchItem) => {
    if (!canNavigate()) return false
    setSection(item.section)
    setValidationDrillTarget({
      section: item.section,
      stack: item.stack,
      key: `search:${item.id}:${++drillTargetKeyRef.current}`,
    })
    if (searchHighlightFrameRef.current !== null) cancelAnimationFrame(searchHighlightFrameRef.current)
    if (searchHighlightTimerRef.current) clearTimeout(searchHighlightTimerRef.current)

    searchHighlightFrameRef.current = requestAnimationFrame(() => {
      searchHighlightFrameRef.current = requestAnimationFrame(() => {
        searchHighlightFrameRef.current = null
        const fieldTargets = Array.from(scrollRef.current?.querySelectorAll<HTMLElement>('[data-config-field]') ?? [])
        const matchingFields = item.fieldKey
          ? fieldTargets.filter(candidate => candidate.dataset.configField === item.fieldKey)
          : []
        const fieldTarget = matchingFields[matchingFields.length - 1]
        const target =
          fieldTarget ?? scrollRef.current?.querySelector<HTMLElement>(`[data-config-section="${item.section}"]`)
        if (!target) return

        scrollRef.current?.querySelector('.settings-search-highlight')?.classList.remove('settings-search-highlight')
        target.scrollIntoView({ block: 'center', behavior: 'smooth' })
        target.classList.add('settings-search-highlight')
        if (fieldTarget) {
          const focusTarget = Array.from(
            fieldTarget.querySelectorAll<HTMLElement>(
              'button:not(:disabled):not([tabindex="-1"]), input:not(:disabled):not([type="hidden"]):not([tabindex="-1"]), select:not(:disabled):not([tabindex="-1"]), textarea:not(:disabled):not([tabindex="-1"])',
            ),
          ).find(candidate => !candidate.closest('[hidden], .hidden, [aria-hidden="true"]'))
          if (focusTarget) focusTarget.focus({ preventScroll: true })
        }
        if (!fieldTarget || !target.contains(document.activeElement)) {
          target.tabIndex = -1
          target.focus({ preventScroll: true })
          target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true })
        }
        searchHighlightTimerRef.current = setTimeout(() => {
          target.classList.remove('settings-search-highlight')
          searchHighlightTimerRef.current = null
        }, 1800)
      })
    })
    return true
  }

  const configSearch = (
    <SettingsSearch
      items={searchItems}
      placeholder={t('config.searchPlaceholder')}
      clearLabel={t('config.clearSearch')}
      noResultsLabel={t('config.noResults')}
      onSelect={openSearchItem}
    />
  )

  const statusBanner = (
    <div className="mb-4 space-y-3 empty:mb-0">
      {error && (
        <div className="flex items-start gap-2.5 rounded-xl border border-danger-100/25 bg-danger-bg/50 px-3.5 py-3 text-ui-caption leading-relaxed text-danger-100">
          <AlertCircleIcon size={14} className="mt-0.5 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}
      {schemaWarning && (
        <div className="flex items-start gap-2.5 rounded-xl border border-warning-100/25 bg-warning-bg/50 px-3.5 py-3 text-ui-caption leading-relaxed text-warning-100">
          <AlertCircleIcon size={14} className="mt-0.5 shrink-0" />
          <span className="min-w-0 break-words">{schemaWarning}</span>
        </div>
      )}
      {validationErrors.length > 0 && (
        <div className="max-h-40 overflow-y-auto rounded-xl border border-danger-100/25 bg-danger-bg/50 px-3.5 py-3 text-ui-caption text-danger-100 custom-scrollbar">
          <div className="mb-1.5 font-medium">
            {t('config.validationFailed', { defaultValue: 'Config validation failed' })}
          </div>
          <div className="space-y-1">
            {validationErrors.slice(0, 12).map(item => (
              <button
                key={`${item.path}:${item.message}`}
                type="button"
                onClick={() => openValidationError(item)}
                className="block min-w-0 break-words text-left hover:underline"
              >
                <span className="break-all font-mono">{item.path}</span>: {item.message}
              </button>
            ))}
            {validationErrors.length > 12 && (
              <div>
                {tx(
                  `${validationErrors.length - 12} more issue(s)…`,
                  `还有 ${validationErrors.length - 12} 个问题…`,
                  lang,
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {loading && (
        <div className="flex items-center gap-2 rounded-xl border border-edge-muted/70 bg-card/60 px-4 py-3 text-ui-caption text-text-400">
          <Spinner size="sm" tone="current" />
          {t('config.loading')}
        </div>
      )}
    </div>
  )

  const actionButtons = (
    <div className="flex items-center gap-1.5">
      <Button
        variant="ghost"
        size="md"
        disabled={!dirty || busy}
        onClick={() => updateConfig(clone(original))}
      >
        <UndoIcon size={13} />
        {t('config.reset')}
      </Button>
      <Button size="md" disabled={!dirty || busy} onClick={save}>
        <CheckIcon size={13} />
        {saving ? t('config.saving') : validating ? tx('Validating…', '校验中…', lang) : t('config.saveAll')}
      </Button>
    </div>
  )

  if (isMobile) {
    return (
      <Dialog
        isOpen={isOpen}
        onClose={requestClose}
        rawContent
        width="100%"
        className="h-full"
        showCloseButton={false}
        ariaLabel={t('config.editorTitle')}
      >
        <JsonDraftErrorContext.Provider value={reportJsonDraftError}>
          <DraftErrorContext.Provider value={reportDraftError}>
            <DraftNavigationContext.Provider value={canNavigate}>
              <ValidationDrillTargetContext.Provider value={validationDrillTarget}>
                <div className="flex min-h-0 flex-1 flex-col bg-bg-100">
                  <div className="shrink-0 flex items-center gap-3 px-4 pt-3 pb-2">
                    <h2 className="min-w-0 flex-1 truncate text-ui-base font-semibold text-text-100">
                      {t('config.editorTitle')}
                    </h2>
                    <button
                      type="button"
                      data-compact
                      onClick={requestClose}
                      aria-label={t('closeSettings')}
                      title={t('closeSettings')}
                      className="shrink-0 flex size-8 items-center justify-center rounded-md text-text-400 hover:text-text-100 hover:bg-hover active:bg-selected transition-colors"
                    >
                      <CloseIcon size={16} />
                    </button>
                  </div>
                  <div className="shrink-0 px-4 pb-2.5">{configSearch}</div>
                  <div className="shrink-0 border-b border-edge-muted">
                    <div
                      role="tablist"
                      aria-label={t('config.editorTitle')}
                      onKeyDown={handleSectionKeyDown}
                      className="flex items-center gap-1.5 overflow-x-auto px-4 pb-2.5 scrollbar-none"
                    >
                      {SECTION_IDS.map(id => {
                        const active = section === id
                        return (
                          <button
                            key={id}
                            id={`config-tab-${id}`}
                            type="button"
                            role="tab"
                            data-compact
                            aria-selected={active}
                            aria-controls={`config-panel-${id}`}
                            tabIndex={active ? 0 : -1}
                            onClick={() => switchSection(id)}
                            className={`flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 text-ui-sm font-medium transition-[background-color,color,box-shadow] duration-150 cursor-default-ui ${
                              active
                                ? 'bg-selected text-text-100 shadow-raised'
                                : 'bg-tint text-text-300 hover:bg-hover active:bg-selected'
                            }`}
                          >
                            <span className={active ? 'text-accent-brand' : 'text-text-400'}>
                              {CONFIG_TAB_ICONS[id]}
                            </span>
                            {tx(SECTION_META[id].en, SECTION_META[id].zh, lang)}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <main
                    ref={scrollRef}
                    id={activePanelId}
                    role="tabpanel"
                    aria-labelledby={`config-tab-${section}`}
                    className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4 custom-scrollbar overscroll-contain"
                  >
                    {statusBanner}
                    {!loading && (
                      <div inert={busy} aria-busy={busy}>
                        <SectionRouter
                          section={section}
                          config={config}
                          setConfig={updateConfig}
                          lang={lang}
                          shells={shells}
                          models={models}
                          agents={agents}
                          providerCatalog={providerCatalog}
                        />
                      </div>
                    )}
                  </main>

                  <div className="shrink-0 border-t border-edge-muted/65 bg-bg-100/95 px-4 py-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <div className="min-w-0 flex-1 truncate text-ui-xs text-warning-100">
                        {dirty ? t('config.unsaved') : null}
                      </div>
                      {actionButtons}
                    </div>
                  </div>
                </div>
              </ValidationDrillTargetContext.Provider>
            </DraftNavigationContext.Provider>
          </DraftErrorContext.Provider>
        </JsonDraftErrorContext.Provider>
      </Dialog>
    )
  }

  return (
    <Dialog
      isOpen={isOpen}
      onClose={requestClose}
      rawContent
      width="min(94vw, 1040px)"
      showCloseButton={false}
      ariaLabel={t('config.editorTitle')}
    >
      <JsonDraftErrorContext.Provider value={reportJsonDraftError}>
        <DraftErrorContext.Provider value={reportDraftError}>
          <DraftNavigationContext.Provider value={canNavigate}>
            <ValidationDrillTargetContext.Provider value={validationDrillTarget}>
              <div className="flex h-[min(86vh,780px)] w-full overflow-hidden">
                <nav
                  aria-label={t('config.editorTitle')}
                  className="w-[216px] xl:w-[232px] shrink-0 flex flex-col min-h-0 bg-sidebar/85 border-r border-edge-muted/80"
                >
                  <div className="shrink-0 px-3.5 pt-4 pb-3 space-y-2.5">
                    <div className="flex items-center gap-2 px-1">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-edge-muted/70 bg-tint text-accent-brand">
                        <SettingsIcon size={14} />
                      </span>
                      <div className="min-w-0">
                        <h2 className="truncate text-ui-base font-semibold tracking-tight text-text-100">
                          {t('config.editorTitle')}
                        </h2>
                        <div className="truncate text-ui-xs text-text-400">{t('config.sourceTitle')}</div>
                      </div>
                    </div>
                    <div className="min-w-0">{configSearch}</div>
                  </div>
                  <div
                    role="tablist"
                    aria-orientation="vertical"
                    aria-label={t('config.editorTitle')}
                    onKeyDown={handleSectionKeyDown}
                    className="flex-1 min-h-0 overflow-y-auto scrollbar-none px-2.5 space-y-4 pb-3"
                  >
                    {CONFIG_SECTION_GROUPS.map(group => (
                      <div key={group.en}>
                        <div className="mb-1.5 px-2 text-ui-xs font-semibold uppercase tracking-wider text-text-400/80">
                          {tx(group.en, group.zh, lang)}
                        </div>
                        <div className="space-y-0.5">
                          {group.sections.map(id => {
                            const active = section === id
                            return (
                              <button
                                key={id}
                                id={`config-tab-${id}`}
                                type="button"
                                role="tab"
                                data-compact
                                aria-selected={active}
                                aria-controls={`config-panel-${id}`}
                                tabIndex={active ? 0 : -1}
                                onClick={() => switchSection(id)}
                                className={`w-full h-8 flex items-center gap-2.5 px-2.5 rounded-md text-ui-sm font-medium cursor-default-ui transition-colors duration-150 ${
                                  active
                                    ? 'bg-selected text-text-100 shadow-selected-inset'
                                    : 'text-text-300 hover:bg-hover active:bg-selected'
                                }`}
                              >
                                <span className={active ? 'text-accent-brand' : 'text-text-400'}>
                                  {CONFIG_TAB_ICONS[id]}
                                </span>
                                <span className="truncate">
                                  {tx(SECTION_META[id].en, SECTION_META[id].zh, lang)}
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="shrink-0 border-t border-edge-muted/55 px-4 py-2.5">
                    <div className="flex items-center gap-2 text-ui-xs text-text-400">
                      <span className={dirty ? 'text-warning-100' : undefined}>
                        {dirty
                          ? t('config.unsaved')
                          : tx('All changes saved', '所有修改已保存', lang)}
                      </span>
                    </div>
                  </div>
                </nav>

                <div className="flex flex-1 min-w-0 min-h-0 flex-col bg-bg-100">
                  <header className="h-[52px] shrink-0 flex items-center justify-between gap-3 px-6 border-b border-edge-muted/65 bg-bg-100/95">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-edge-muted/70 bg-tint text-accent-brand">
                        {CONFIG_TAB_ICONS[section]}
                      </span>
                      <span className="truncate text-ui-lg font-semibold tracking-tight text-text-100">
                        {tx(SECTION_META[section].en, SECTION_META[section].zh, lang)}
                      </span>
                      {dirty && (
                        <span className="shrink-0 rounded-md bg-warning-bg/50 px-2 py-0.5 text-ui-xs font-medium text-warning-100">
                          {t('config.unsaved')}
                        </span>
                      )}
                    </div>
                    <NativeTooltip>
                      <button
                        type="button"
                        data-compact
                        onClick={requestClose}
                        className="shrink-0 flex size-7 items-center justify-center rounded-md text-text-400 hover:text-text-100 hover:bg-hover active:bg-selected transition-colors cursor-default-ui"
                        aria-label={t('closeSettings')}
                        title={t('closeSettings')}
                      >
                        <CloseIcon size={15} />
                      </button>
                    </NativeTooltip>
                  </header>
                  <main
                    ref={scrollRef}
                    id={activePanelId}
                    role="tabpanel"
                    aria-labelledby={`config-tab-${section}`}
                    className="flex-1 min-w-0 min-h-0 overflow-y-auto custom-scrollbar px-6 py-5"
                  >
                    <div className="max-w-[760px]">
                      {statusBanner}
                      {!loading && (
                        <div inert={busy} aria-busy={busy}>
                          <SectionRouter
                            section={section}
                            config={config}
                            setConfig={updateConfig}
                            lang={lang}
                            shells={shells}
                            models={models}
                            agents={agents}
                            providerCatalog={providerCatalog}
                          />
                        </div>
                      )}
                    </div>
                  </main>
                  <footer className="shrink-0 flex items-center justify-between gap-3 border-t border-edge-muted/65 bg-bg-100/95 px-6 py-3">
                    <div className="min-w-0 flex-1 truncate text-ui-xs text-text-400">
                      {dirty ? t('config.unsaved') : null}
                    </div>
                    {actionButtons}
                  </footer>
                </div>
              </div>
            </ValidationDrillTargetContext.Provider>
          </DraftNavigationContext.Provider>
        </DraftErrorContext.Provider>
      </JsonDraftErrorContext.Provider>
    </Dialog>
  )
}

export function ConfigSettings({ serverId }: { serverId?: string }) {
  const { t } = useTranslation('settings')
  const [open, setOpen] = useState(false)
  return (
    <div>
      <SettingsSection
        plain
        title={t('config.sourceTitle')}
        description={t('config.sourceDesc')}
      >
        <div className="overflow-hidden rounded-xl border border-edge-muted/90 bg-card/75 shadow-inset-raised">
          <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4">
            <div className="flex min-w-0 items-start gap-3">
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-edge-muted/70 bg-tint text-accent-brand">
                <SettingsIcon size={15} />
              </span>
              <div className="min-w-0">
                <div className="text-ui-base font-medium text-text-100">{t('config.editorTitle')}</div>
                <div className="mt-0.5 text-ui-sm leading-relaxed text-text-400">{t('config.sourceDesc')}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(true)}
              className={cn(
                'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-edge-muted/80 bg-tint px-3 text-ui-caption font-medium text-text-100 shadow-inset-highlight transition-colors hover:border-edge hover:bg-hover active:bg-selected',
                interactive.focusRingCompact,
              )}
            >
              <SettingsIcon size={14} className="text-accent-brand" />
              {t('config.openEditor')}
            </button>
          </div>
          <div className="flex items-start gap-2.5 border-t border-edge-muted/75 bg-warning-bg/35 px-4 py-3 text-ui-caption leading-relaxed text-text-300">
            <AlertCircleIcon size={14} className="mt-0.5 shrink-0 text-warning-100" />
            <span>{t('config.sdkOnlyWarning')}</span>
          </div>
        </div>
      </SettingsSection>
      <ConfigEditorDialog isOpen={open} onClose={() => setOpen(false)} serverId={serverId} />
    </div>
  )
}
