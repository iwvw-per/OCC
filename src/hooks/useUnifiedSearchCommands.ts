import { useContext, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { ApiSession } from '../api'
import { SessionContext } from '../contexts/SessionContext.shared'
import { useSavedDirectories } from '../contexts/useDirectory'
import { useArchivedSessions } from './useArchivedSessions'
import type { CommandItem } from '../components/CommandPalette'

export interface UnifiedSearchActions {
  openSession: (session: { id: string; serverId?: string; directory?: string }) => void
  openProject: (directory: string) => void
  openArchived: (session: ApiSession & { serverId?: string }) => void
}

const MAX_RESULTS_PER_GROUP = 40
const EMPTY_SESSIONS: ApiSession[] = []

export function useUnifiedSearchCommands(
  actions: UnifiedSearchActions,
  enabled: boolean,
): CommandItem[] {
  const { t } = useTranslation(['components'])
  const sessionContext = useContext(SessionContext)
  const sessions = sessionContext?.sessions ?? EMPTY_SESSIONS
  const savedDirectories = useSavedDirectories()
  const archived = useArchivedSessions({ enabled })

  return useMemo(() => {
    const sessionItems: CommandItem[] = sessions
      .slice(0, MAX_RESULTS_PER_GROUP)
      .map(session => {
        const extended = session as ApiSession & { serverId?: string }
        const title = session.title?.trim() || t('components:commandPalette.untitledSession')
        return {
          id: `session:${session.id}`,
          kind: 'session',
          label: title,
          description: session.directory || t('components:commandPalette.tabSessions'),
          meta: session.directory,
          category: t('components:commandPalette.tabSessions'),
          searchText: `${title} ${session.directory ?? ''}`,
          action: () =>
            actions.openSession({
              id: session.id,
              serverId: extended.serverId,
              directory: session.directory,
            }),
        }
      })

    const projectItems: CommandItem[] = savedDirectories.slice(0, MAX_RESULTS_PER_GROUP).map(directory => {
      const label = directory.name || directory.path
      return {
        id: `project:${directory.path}`,
        kind: 'project',
        label,
        description: directory.path,
        meta: directory.path,
        category: t('components:commandPalette.tabProjects'),
        searchText: `${label} ${directory.path}`,
        action: () => actions.openProject(directory.path),
      }
    })

    const archivedItems: CommandItem[] = archived.sessions.slice(0, MAX_RESULTS_PER_GROUP).map(session => {
      const extended = session as ApiSession & { serverId?: string }
      const title = session.title?.trim() || t('components:commandPalette.untitledSession')
      return {
        id: `archived:${session.id}`,
        kind: 'archived',
        label: title,
        description: session.directory || t('components:commandPalette.tabArchived'),
        meta: session.directory,
        category: t('components:commandPalette.tabArchived'),
        searchText: `${title} ${session.directory ?? ''}`,
        action: () =>
          actions.openArchived({
            ...session,
            serverId: extended.serverId,
          }),
      }
    })

    return [...sessionItems, ...projectItems, ...archivedItems]
  }, [actions, archived.sessions, savedDirectories, sessions, t])
}
