import { leafTasks, unfinishedTopLevel } from './tree.ts'
import { formatPercent, measureTree } from './progress.ts'
import type { Task, Tree } from './types.ts'

export const PLANNING_PROMPT = `## Task planning with Timeline

Before substantive multi-step work, create a task tree with \`timeline_tree\` and break the goal into
checkable child tasks grouped by deliverable.

Use \`timeline_plan\` at meaningful checkpoints:
- Keep \`parent\` to express hierarchy. Parents derive their progress from their children.
- Use \`done: [completed, total]\` for tasks with measurable sub-steps.
- Set \`timeShare\` to the relative effort among siblings; a group's weight covers all of its work.
- Every status, done, parent, timeShare or remaining change needs a \`note\` explaining what changed.
- Mark a task \`done\` only after verifying the result.
- Preserve completed work. Do not rebuild the tree for a small change.

Skip the tree for single-step or purely conversational requests.

### Finishing a turn

Before writing your final reply, check the task tree against what you actually finished:
- If the requested work is complete, call \`timeline_plan\` to mark every remaining \`active\` or \`pending\`
  task \`done\` with a note explaining what was verified. Save a \`timeline_report\` when the turn covered
  meaningful work.
- Never end a turn with tasks still \`active\` or \`pending\` while telling the user the work is complete.
- If work remains or is blocked, mark the task \`blocked\` or \`paused\` with the reason and say so in the reply.
- Update the tree before the final reply, not only when the user asks.

### Relationship to todowrite

When a task tree exists, the tree is the plan of record. If you also use \`todowrite\`,
keep it a short projection of the tree: one item per top-level active branch, with the
same status as the tree. Do not maintain a separate, unrelated checklist. Prefer updating
the tree first, and refresh \`todowrite\` in the same step when its statuses would otherwise
diverge. Skip \`todowrite\` when it would only duplicate the tree.

### Reading user requests from the panel

The timeline panel can send you two kinds of input that arrive as annotations:
- A **pause/resume request** on a tree or task. Apply it with \`timeline_plan\` on the next step,
  once the current step finishes. Record why when the status actually changes.
- A **discussion note** with no control flag. Treat it as guidance: adjust the plan or reply briefly
  in your next message. Do not treat it as a status change on its own.

### Reporting

After a meaningful stretch of work, save a short interval report so the panel's timeline has content.
One or two sentences per report is enough: what got done, what is next, and any blocker.
Do not write a report for every step; group the work that belongs together.`

export const REMINDER_TEMPLATE = `<system-reminder>
The task tree has not been updated for {steps} steps while work continued.
If progress changed, update it with timeline_plan: move finished work to done, mark current work active,
and record any blocker. Before your final reply, check the tree again: mark finished tasks done
(or mark remaining work blocked/paused with a reason) and save a timeline_report if appropriate.
Keep this note out of the reply to the user.
</system-reminder>`

export const IDLE_NUDGE_TEMPLATE = `Wrap-up check: task tree "{title}" still has unfinished tasks: {tasks}.
Reconcile the tree with what you actually completed before replying: call timeline_plan to mark finished
tasks done with a note, or mark remaining work blocked/paused with a reason. If you are waiting on the
user's answer or a decision, mark the remaining tasks paused with that reason instead of continuing work.
Do not leave active/pending tasks while claiming the work is complete.`

export function pendingWrapUpTasks(tasks: readonly Task[]): Task[] {
  return leafTasks(tasks).filter(task => task.status === 'active' || task.status === 'pending')
}

export function hasStartedWork(tasks: readonly Task[]): boolean {
  return tasks.some(
    task => task.status !== 'retired' && (task.status === 'active' || task.status === 'done' || task.done[0] > 0),
  )
}

export function renderContextSummary(trees: readonly Tree[]): string {
  const active = trees.filter(tree => tree.tasks.some(task => task.status !== 'retired'))
  if (active.length === 0) return ''
  const lines: string[] = []
  for (const tree of active) {
    const measure = measureTree(tree.tasks)
    const unfinished = unfinishedTopLevel(tree.tasks)
    lines.push(
      `- Tree "${tree.title}" (${tree.id}): ${formatPercent(measure.progress)}% · ${measure.status}` +
        (measure.remaining !== null ? ` · ${measure.remaining} remaining` : ''),
    )
    for (const task of unfinished) {
      const done = task.status === 'done' ? 'done' : `${task.done[0]}/${task.done[1]}`
      lines.push(
        `  - [${task.id}] ${task.title} · ${task.status} · ${done}${task.priority ? ` · ${task.priority}` : ''}`,
      )
    }
    if (unfinished.length > 0) {
      lines.push(
        '  Wrap-up: before your final reply, update unfinished tasks with timeline_plan (done with a note, or blocked/paused with a reason).',
      )
    }
  }
  return `## Current task trees\n\n${lines.join('\n')}`
}

export function renderReminder(steps: number): string {
  return REMINDER_TEMPLATE.replace('{steps}', String(steps))
}

export function renderIdleNudge(tree: Tree, tasks: readonly Task[]): string {
  const list = tasks
    .slice(0, 8)
    .map(task => `[${task.id}] ${task.title} (${task.status}, ${task.done[0]}/${task.done[1]})`)
    .join('; ')
  return IDLE_NUDGE_TEMPLATE.replace('{title}', tree.title).replace('{tasks}', list)
}
