---
name: occ-timeline
description: >-
  Plan and track substantial multi-step work with the OCC Timeline tools
  (timeline_tree, timeline_plan, timeline_report) so the user can watch task
  progress in the timeline panel. Use when a task has several steps, when the
  user asks to plan or track work, or when a task tree already exists.
---

# Task planning with OCC Timeline

The timeline panel shows the plan of record for this conversation. When work has
more than one step, keep a task tree current with the `timeline_*` MCP tools.

## Tools

- `timeline_tree` (`action: start | select | list`): start a tree with a short
  title, select an existing tree, or list trees. Start one before substantive
  multi-step work.
- `timeline_plan`: atomically patch tasks in one tree. Send parents and children
  in the same batch when adding a branch. Fields: `id`, optional `parent`,
  `title`, `description`, `status` (`pending|active|paused|blocked|done|retired`),
  `done: [completed, total]`, `timeShare`, `remaining`, `mode`
  (`serial|parallel`), `note`, `details`, `priority` (`P0`–`P3` or null),
  `subtree`. Group status and progress derive from leaves.
- `timeline_report`: save a short interval report (one or two sentences: what
  got done, what is next, blockers). Group related work into one report.

## Rules

- Break the goal into checkable child tasks grouped by deliverable; keep
  `parent` for hierarchy and set `timeShare` for relative effort among siblings.
- Every status, done, parent, timeShare or remaining change needs a `note`.
- Mark a task `done` only after verifying the result. Preserve completed work;
  do not rebuild the tree for a small change.
- Before the final reply, reconcile the tree with reality: mark finished tasks
  `done` with a note, or leave remaining work `blocked`/`paused` with a reason.
  Never claim completion while tasks are still `active`/`pending`.
- Pause/resume requests from the panel arrive as annotations; apply them with
  `timeline_plan` once the current step finishes, and reply briefly to plain
  discussion annotations.
- Skip a tree for single-step or purely conversational requests.
- The current session id is injected by the UserPromptSubmit hook; tools resolve
  it automatically, but you may pass `session_id` explicitly if unsure.
