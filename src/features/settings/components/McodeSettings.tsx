import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HarnessIcon } from '../../../components/HarnessIcon'
import { McodeAgentsSection } from './McodeAgentsSection'
import { McodeHooksSection } from './McodeHooksSection'
import { McodeModelAccessSection } from './McodeModelAccessSection'
import { McodePreferencesSection } from './McodePreferencesSection'
import { McodeProjectsSection } from './McodeProjectsSection'
import { McodeProvidersSection } from './McodeProvidersSection'
import { McodeSkillEvolveSection } from './McodeSkillEvolveSection'

type McodeSectionKey = 'providers' | 'agents' | 'hooks' | 'skills' | 'access' | 'projects' | 'preferences'

const SECTIONS: Array<{ key: McodeSectionKey; labelKey: string; titleKey: string }> = [
  { key: 'providers', labelKey: 'mcodeSettings.sections.providers', titleKey: 'mcodeProviders.title' },
  { key: 'agents', labelKey: 'mcodeSettings.sections.agents', titleKey: 'mcodeAgents.title' },
  { key: 'hooks', labelKey: 'mcodeSettings.sections.hooks', titleKey: 'mcodeHooks.title' },
  { key: 'skills', labelKey: 'mcodeSettings.sections.skills', titleKey: 'mcodeSkillEvolve.title' },
  { key: 'access', labelKey: 'mcodeSettings.sections.access', titleKey: 'mcodeModelAccess.title' },
  { key: 'projects', labelKey: 'mcodeSettings.sections.projects', titleKey: 'mcodeProjects.title' },
  { key: 'preferences', labelKey: 'mcodeSettings.sections.preferences', titleKey: 'mcodePreferences.title' },
]

/**
 * MiniMax Code（mcode）专属配置面板。
 *
 * 把 mcode 原生管理能力集中在一个页签内，用二级分段导航拆开，避免所有
 * 管理板块堆成一条超长页面；OCC 通用偏好仍留在「OCC 应用」分组。
 */
export function McodeSettings({
  serverId,
  searchTargetLabel,
}: {
  serverId?: string
  searchTargetLabel?: string | null
}) {
  const { t } = useTranslation('settings')
  const [manualSection, setManualSection] = useState<{ key: McodeSectionKey; target: string | null }>({
    key: 'providers',
    target: null,
  })

  // 搜索结果定位到 mcode 的某个子板块时，先切到对应二级页签；用户随后仍可手动切换。
  const matchedSearch = searchTargetLabel
    ? SECTIONS.find(item => t(item.titleKey as never) === searchTargetLabel)
    : undefined
  const section =
    matchedSearch && manualSection.target !== searchTargetLabel ? matchedSearch.key : manualSection.key

  return (
    <div data-testid="mcode-settings">
      <div
        data-setting-label={t('mcodeSettings.title')}
        className="mb-5 flex items-start gap-3 rounded-xl border border-edge-muted/70 bg-tint-subtle px-3.5 py-3"
      >
        <span className="mt-0.5 shrink-0 text-accent-brand">
          <HarnessIcon harness="mcode" size={16} />
        </span>
        <div className="min-w-0">
          <div className="text-ui-sm font-medium text-text-100">{t('mcodeSettings.title')}</div>
          <div className="mt-0.5 text-ui-caption leading-relaxed text-text-400">
            {t('mcodeSettings.hint')}
          </div>
        </div>
      </div>

      <div
        role="tablist"
        aria-label={t('mcodeSettings.title')}
        data-testid="mcode-settings-subtabs"
        className="mb-5 flex items-center gap-1 overflow-x-auto scrollbar-none rounded-lg border border-edge-muted/70 bg-tint-subtle p-1"
      >
        {SECTIONS.map(item => {
          const active = item.key === section
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              data-compact
              aria-selected={active}
              onClick={() => setManualSection({ key: item.key, target: searchTargetLabel ?? null })}
              className={`h-7 shrink-0 rounded-md px-2.5 text-ui-caption font-medium transition-[background-color,color,box-shadow] duration-150 cursor-default-ui ${
                active
                  ? 'bg-bg-000 text-text-100 shadow-inset-raised'
                  : 'text-text-400 hover:bg-hover hover:text-text-200 active:bg-selected'
              }`}
            >
              {t(item.labelKey as never)}
            </button>
          )
        })}
      </div>

      {section === 'providers' ? <McodeProvidersSection serverId={serverId} /> : null}
      {section === 'agents' ? <McodeAgentsSection serverId={serverId} /> : null}
      {section === 'hooks' ? <McodeHooksSection serverId={serverId} /> : null}
      {section === 'skills' ? <McodeSkillEvolveSection serverId={serverId} /> : null}
      {section === 'access' ? <McodeModelAccessSection serverId={serverId} /> : null}
      {section === 'projects' ? <McodeProjectsSection serverId={serverId} /> : null}
      {section === 'preferences' ? <McodePreferencesSection serverId={serverId} /> : null}
    </div>
  )
}
