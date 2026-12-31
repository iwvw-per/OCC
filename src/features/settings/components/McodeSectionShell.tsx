import type { ReactNode } from 'react'
import { SettingsSection } from './SettingsUI'

interface McodeSectionShellProps {
  title: string
  description: string
  headerRight?: ReactNode
  children: ReactNode
}

/** mcode 管理类设置板块的统一外壳。 */
export function McodeSectionShell({ title, description, headerRight, children }: McodeSectionShellProps) {
  return (
    <SettingsSection title={title} description={description} actions={headerRight}>
      {children}
    </SettingsSection>
  )
}
