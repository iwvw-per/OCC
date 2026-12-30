import { z } from 'zod'
import { createStore } from '../storage/createStore'

const schema: z.ZodType<string[]> = z.array(z.unknown()).transform(items =>
  Array.from(
    new Set(items.filter((item): item is string => typeof item === 'string' && item !== '')),
  ),
)

const store = createStore({
  key: 'opencode-dismissed-heavy-context-sessions',
  scope: { kind: 'global' },
  schema,
  defaultValue: [],
})

export const heavyContextDismissedStore = {
  subscribe: (listener: () => void) => store.subscribe(listener),
  getSnapshot: () => store.get(),
  isDismissed: (sessionKey: string) => sessionKey !== '' && store.get().includes(sessionKey),
  dismiss: (sessionKey: string) => {
    if (sessionKey === '') return
    store.commit(list => (list.includes(sessionKey) ? list : [...list, sessionKey]))
  },
  reset: () => store.reset(),
}
