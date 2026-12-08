import { activeSessionStore } from '../store/activeSessionStore'
import { childSessionStore } from '../store/childSessionStore'
import { messageStore } from '../store/messageStore'
import { todoStore } from '../store/todoStore'

export function clearSessionRuntimeState(sessionId: string) {
  const sessionIds = childSessionStore.getSessionAndDescendants(sessionId)

  for (const id of sessionIds) {
    messageStore.clearSession(id)
    todoStore.clearTodos(id)
    activeSessionStore.removeSession(id)
  }

  childSessionStore.removeSession(sessionId)
}
