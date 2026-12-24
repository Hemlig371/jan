import { isMcpImage, mcpImage, type McpContentItem } from './tool-image-sentinel'
import { useMCPServers } from '@/hooks/useMCPServers'
import { untilAborted } from './stopped-tool-calls'
import type { MCPTool } from '@/types/completion'
import type { MCPService } from '@/services/mcp/types'
import type { PendingToolCall, ToolOutcome } from './coworkRunner'
import type { useToolApprovalRequests } from '@/hooks/useToolApprovalRequests'

type Approvals = ReturnType<typeof useToolApprovalRequests.getState>

// Only expose aliases from the parent's current route with an explicit grant.
// Keep the original MCPTool identity to reject aliases reused after a refresh.
export async function childToolSnapshot<T>(
  advertised: Record<string, T>,
  catalog: ReadonlyMap<string, MCPTool>,
  permitted: (tool: MCPTool) => Promise<boolean>
) {
  const tools = { ...advertised }
  const mcp = new Map<string, MCPTool>()
  await Promise.all([...catalog].map(async ([name, tool]) => {
    if (Object.prototype.hasOwnProperty.call(tools, name) && await permitted(tool).catch(() => false)) {
      mcp.set(name, tool)
    } else delete tools[name]
  }))
  return { tools, mcp }
}

type ChildAuthorization = {
  authorize: () => Promise<boolean>
  discard: () => void
}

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
  approvals: Approvals | ChildAuthorization,
  signal: AbortSignal,
  allowed: () => boolean,
  strict: boolean,
  maxOutputChars: number | undefined
): Promise<ToolOutcome> {
  const denied = { output: 'MCP tool call refused.', isError: true }
  if (!tool || !allowed() || signal.aborted) return denied
  // A cancelled child must never clear its parent or siblings' approvals.
  const cancel = 'authorize' in approvals
    ? approvals.discard
    : () => approvals.clearPendingForThread(threadId)
  if (!('authorize' in approvals)) signal.addEventListener('abort', cancel, { once: true })
  try {
    const approved = 'authorize' in approvals
      ? !strict && await approvals.authorize()
      : await untilAborted(approvals.requestApproval(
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
    const limit = useMCPServers.getState().settings.maxToolOutputChars
    return coworkMcpOutput(result.content, maxOutputChars && maxOutputChars > 0
      ? Math.min(limit, maxOutputChars)
      : limit)
  } catch (error) {
    return { output: String(error), isError: true }
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

type CoworkContent = McpContentItem & {
  name?: string
  uri?: string
  resource?: { uri?: string; mimeType?: string; text?: string; blob?: string }
}

function describeContent(item: CoworkContent): string {
  const resource = item.type === 'resource' ? item.resource : undefined
  const label = [item.type || 'unknown', item.name, resource?.uri ?? item.uri,
    resource?.mimeType ?? item.mimeType].filter((v) => typeof v === 'string').join(' ')
  if (typeof resource?.text === 'string') return `[${label}]\n${resource.text}`
  if (item.type === 'resource_link') return `[${label}]`
  return `[${label} content omitted]`
}

// Keep image bytes out of the transcript. The runner adds them to model messages.
export function coworkMcpOutput(items: CoworkContent[], limit = 0): ToolOutcome {
  const images: NonNullable<ToolOutcome['images']> = []
  const text: string[] = []
  // Rust already capped regular text. Use only the remainder for resource
  // descriptions and embedded text, counting Unicode characters as Rust does.
  let remaining = limit || Infinity
  if (limit && items.some((item) => !isMcpImage(item) && typeof item?.text !== 'string')) {
    for (const item of items) {
      if (typeof item?.text === 'string') remaining -= Array.from(item.text).length
    }
  }
  let truncated = false
  for (const item of items) {
    if (isMcpImage(item)) {
      const image = mcpImage(item)
      if ('omitted' in image) text.push(`(image omitted: ${image.omitted})`)
      else images.push({ dataUrl: image.url, name: `MCP ${images.length + 1}` })
    } else if (typeof item?.text === 'string') {
      text.push(item.text)
    } else if (item && !truncated) {
      const description = describeContent(item)
      if (remaining === Infinity) {
        text.push(description)
        continue
      }
      let end = 0
      for (const char of description) {
        if (remaining <= 0) {
          truncated = true
          break
        }
        remaining--
        end += char.length
      }
      if (end) text.push(description.slice(0, end))
      if (truncated) text.push('[Additional MCP content truncated]')
    }
  }
  const output = text.join('\n')
  return images.length ? { output: output || `Images: ${images.length}`, images } : { output }
}
