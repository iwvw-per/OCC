import { describe, expect, it } from 'vitest'
import { evaluateWorktreeRemoval } from './worktreeSafety'

describe('evaluateWorktreeRemoval', () => {
  it('refuses to remove the root repository checkout even when forceConfirmed', () => {
    const plan = evaluateWorktreeRemoval({
      directory: 'C:/repo',
      rootDirectory: 'C:/repo',
      currentDirectory: 'C:/repo',
      changedCount: 0,
      forceConfirmed: true,
    })
    expect(plan.isRoot).toBe(true)
    expect(plan.canRemove).toBe(false)
    expect(plan.navigateBackToRoot).toBe(false)
  })

  it('allows removing a clean worktree without force confirmation', () => {
    const plan = evaluateWorktreeRemoval({
      directory: 'C:/repo-wt/feature-a',
      rootDirectory: 'C:/repo',
      currentDirectory: 'C:/repo',
      changedCount: 0,
      forceConfirmed: false,
    })
    expect(plan.dirty).toBe(false)
    expect(plan.needsForceConfirm).toBe(false)
    expect(plan.canRemove).toBe(true)
    expect(plan.navigateBackToRoot).toBe(false)
  })

  it('requires explicit force confirmation for dirty worktrees and flags root navigation', () => {
    const base = {
      directory: 'C:/repo-wt/feature-a',
      rootDirectory: 'C:/repo',
      currentDirectory: 'C:/repo-wt/feature-a',
      changedCount: 3,
    }
    const blocked = evaluateWorktreeRemoval({ ...base, forceConfirmed: false })
    expect(blocked.dirty).toBe(true)
    expect(blocked.dirtyCount).toBe(3)
    expect(blocked.needsForceConfirm).toBe(true)
    expect(blocked.canRemove).toBe(false)
    expect(blocked.navigateBackToRoot).toBe(true)

    const allowed = evaluateWorktreeRemoval({ ...base, forceConfirmed: true })
    expect(allowed.canRemove).toBe(true)
  })

  it('treats unknown status (-1) as requiring force confirmation', () => {
    const plan = evaluateWorktreeRemoval({
      directory: '/srv/repo-wt',
      rootDirectory: '/srv/repo',
      currentDirectory: '/srv/repo',
      changedCount: -1,
      forceConfirmed: false,
    })
    expect(plan.dirtyCount).toBeNull()
    expect(plan.needsForceConfirm).toBe(true)
    expect(plan.canRemove).toBe(false)
  })

  it('does not navigate away when removing an inactive worktree', () => {
    const plan = evaluateWorktreeRemoval({
      directory: 'C:/repo-wt/other',
      rootDirectory: 'C:/repo',
      currentDirectory: 'C:/repo-wt/active',
      changedCount: 0,
      forceConfirmed: false,
    })
    expect(plan.navigateBackToRoot).toBe(false)
  })
})
