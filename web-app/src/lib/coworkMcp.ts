import { untilAborted } from './stopped-tool-calls'
import type { MCPTool } from '@/types/completion'
import type { MCPService } from '@/services/mcp/types'
import type { PendingToolCall, ToolOutcome } from './coworkRunner'
import type { useToolApprovalRequests } from '@/hooks/useToolApprovalRequests'

type Approvals = ReturnType<typeof useToolApprovalRequests.getState>

export async function callMcp(
  service: MCPService,
  args: Parameters<MCPService['callToolWithCancellation']>[0],
  signal: AbortSignal
) {
  signal.throwIfAborted()
  const call = service.callToolWithCancellation(args)
  const cancel = () => void call.cancel().catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await call.promise
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export async function dispatchCoworkMcp(
  call: PendingToolCall,
  tool: MCPTool | undefined,
  threadId: string,
  service: MCPService,
  approvals: Approvals,
  signal: AbortSignal,
  allowed: () => boolean,
  strict: boolean,
  maxOutputChars: number | undefined
): Promise<ToolOutcome> {
  const denied = { output: 'MCP tool call refused.', isError: true }
  if (!tool || !allowed() || signal.aborted) return denied
  const cancel = () => approvals.clearPendingForThread(threadId)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const approved = await untilAborted(approvals.requestApproval(
      call.toolCallId, tool.name, threadId, tool.server, { origin: 'mcp', strict }
    ), signal)
    if (!approved || signal.aborted || !allowed()) {
      if (approved) cancel()
      return denied
    }
    const result = await untilAborted(callMcp(service, {
      toolName: tool.name,
      serverName: tool.server,
      serverGeneration: tool.generation,
      arguments: (call.input ?? {}) as object,
      threadId,
      callId: call.toolCallId,
      maxOutputChars,
    }, signal), signal)
    if (result.error) return { output: result.error, isError: true }
    return { output: result.content.map((item) => item.text).join('\n') }
  } catch (error) {
    return { output: String(error), isError: true }
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
