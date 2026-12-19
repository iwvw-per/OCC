import { describe, expect, it } from 'vitest'
import { formatOptionForCopy } from './optionCopyText'

describe('formatOptionForCopy', () => {
  it('copies the option label and description on separate lines', () => {
    expect(formatOptionForCopy({ label: '直接做完整事件流解码', description: '工作量最大' })).toBe(
      '直接做完整事件流解码\n工作量最大',
    )
  })

  it('copies only the label when the description is empty', () => {
    expect(formatOptionForCopy({ label: '只做头部元数据', description: '   ' })).toBe('只做头部元数据')
  })
})
