/**
 * 单轮「过程壳」节点渲染(Worked/Working 折叠块 + 壳外最终回答)。
 *
 * 从 `ChatArea` 抽出:这一段是虚拟行里最大的一块 JSX,依赖若干纯展示 props。
 * `turnFiles`(本回合改动文件汇总)由调用方算好传入,只在最后一条结论上渲染。
 */
import { memo } from 'react'
import { ProcessCollapseBlock } from '../../message'
import { processActiveLabel, processReasoningCount, processStepCount } from '../chatAreaTimeline'
import type { ProcessTimelineItem } from '../chatPageModel'
import type { ChangedFile } from '../../message/parts/changedFiles'
import { MessageBody } from './MessageBody'

type ProcessShellItem = Extract<ProcessTimelineItem, { kind: 'process-shell' }>

export interface ProcessShellNodeProps {
  item: ProcessShellItem
  turnFiles?: ChangedFile[]
  registerMessage?: (id: string, element: HTMLElement | null) => void
  onUndo?: (userMessageId: string) => void
  onFork?: (message: import('../../../types/message').Message, forkMessageId?: string) => void | Promise<void>
  canUndo?: boolean
  forkMap: Map<string, string | undefined>
  turnDurationMap: Map<string, number>
  turnLatestAssistantIds: Set<string>
  allowStreamingLayoutAnimation: boolean
  sessionId?: string | null
  onHydrateTurn?: (turnUserMessageId: string) => void | Promise<void>
}

export const ProcessShellNode = memo(function ProcessShellNode({
  item,
  turnFiles,
  registerMessage,
  onUndo,
  onFork,
  canUndo,
  forkMap,
  turnDurationMap,
  turnLatestAssistantIds,
  allowStreamingLayoutAnimation,
  sessionId,
  onHydrateTurn,
}: ProcessShellNodeProps) {
  return (
    <div className="flex justify-start">
      <div className="message-renderer-shell min-w-0 group w-full flex flex-col gap-2">
        <ProcessCollapseBlock
          stateKey={`turn-process:${item.userMessageId ?? item.key}`}
          startedAt={item.startedAt}
          durationMs={item.durationMs}
          isActive={item.isActive}
          forceExpanded={item.children.some(child => child.processContentScope === 'all')}
          stepCount={processStepCount(item.children)}
          reasoningCount={processReasoningCount(item.children)}
          activeLabel={item.isActive ? processActiveLabel(item.children) : undefined}
          onExpand={item.userMessageId && onHydrateTurn ? () => onHydrateTurn(item.userMessageId!) : undefined}
          /**
           * 这一轮的过程内容是否还在服务端。
           *
           * 骨架/压缩态的消息带 `isCompressed`(正文被投影剥掉),
           * 此时即便自动展开,展开区也是空的 —— 必须回拉。
           * 用真实标记判断,而不是「children 是否为空」:
           * 骨架轮的子消息是存在的(提问 + 最终回复),children 非空。
           */
          needsHydrate={
            item.children.some(child => child.message.isCompressed) ||
            Boolean(item.finalMessage?.isCompressed) ||
            Boolean(item.finalMessages?.some(m => m.isCompressed))
          }
        >
          {item.children.map(child => (
            <MessageBody
              key={`${child.message.info.id}:${child.processContentScope}`}
              message={child.message}
              registerMessage={registerMessage}
              onUndo={onUndo}
              onFork={onFork}
              canUndo={canUndo}
              forkMessageId={forkMap.get(child.message.info.id)}
              turnDuration={turnDurationMap.get(child.message.info.id)}
              isTurnLatestAssistant={turnLatestAssistantIds.has(child.message.info.id)}
              allowStreamingLayoutAnimation={allowStreamingLayoutAnimation}
              processContentScope={child.processContentScope}
              sessionId={sessionId}
            />
          ))}
        </ProcessCollapseBlock>
        {/* shell 的 gap-2 只服务 process 壳 ↔ final 文本,子消息间距由 processBody 管 */}
        {/*
          壳外最终回答**可能有多条**:一个 user 轮里若发生后台任务完成
          通知,agent 会被唤醒继续跑,于是有多段执行、多个 `finish=stop`
          结论(实测见 chatPageModel.multiStop.test.ts)。只渲染最后一条
          会让前一段的结论被折进壳里 —— 展开「已处理」时多出内容、收起
          后又消失,正是用户反馈的「最终回复多了或者换了内容」。
        */}
        {(item.finalMessages ?? (item.finalMessage ? [item.finalMessage] : [])).map(
          (finalMsg, finalIdx, finalList) => (
            <MessageBody
              key={finalMsg.info.id}
              message={finalMsg}
              registerMessage={registerMessage}
              onUndo={onUndo}
              onFork={onFork}
              canUndo={canUndo}
              forkMessageId={forkMap.get(finalMsg.info.id)}
              turnDuration={turnDurationMap.get(finalMsg.info.id)}
              isTurnLatestAssistant={finalIdx === finalList.length - 1}
              allowStreamingLayoutAnimation={allowStreamingLayoutAnimation}
              processContentScope="final"
              sessionId={sessionId}
              /* 改动文件汇总只挂在最后一条结论上,避免同一批 chip 重复 */
              turnFiles={finalIdx === finalList.length - 1 ? turnFiles : undefined}
            />
          ),
        )}
      </div>
    </div>
  )
})
