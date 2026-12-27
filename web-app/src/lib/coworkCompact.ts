import { completedReasoningTagRe, openReasoningTagRe } from './reasoningTags'
import type { UIMessage } from '@ai-sdk/react'
import { DEFAULT_COMPACT_PROMPT } from './coworkCompactPrompt'
import { fillMissingToolInputs, resolveOrphanToolCalls, splitAssistantToolWaves } from './custom-chat-transport'
import { convertToModelMessages, generateText, type LanguageModel } from 'ai'
import { estimateConversationTokens, estimateMessageTokens, estimateTokens } from './context-manager'

// Preserve the previous "nothing to compact" threshold, not its window size.
const SHORT_CHAT = 6144
const TARGET_RATIO = 1 / 3
const TAIL_RATIO = 1 / 8
const WINDOW_RESERVE = 0.1
const MIN_OUTPUT_SHARE = 0.25
const PREFIX = '[Previous conversation summary]\n'

export function compactSummary(messages?: UIMessage[]) {
  const first = messages?.[0]
  if (first?.role !== 'system' || !first.id.startsWith('compact-summary-')) return
  const part = first.parts[0]
  if (part?.type === 'text' && part.text.startsWith(PREFIX)) {
    return part.text.slice(PREFIX.length)
  }
}

// Keep every question and tool result. In particular, do not run the chat
// transport's context trimming or replacement of consecutive questions.
async function compactHistory(source: UIMessage[]) {
  const history = source.map((m) =>
    m.role === 'system' ? { ...m, role: 'user' as const } : m
  )
  // Some local templates require alternating roles, including when a
  // previous summary precedes a question. Preserve both sets of parts.
  const turns: UIMessage[] = []
  for (const message of history) {
    const prev = turns.at(-1)
    if (message.role === 'user' && prev?.role === 'user') {
      turns[turns.length - 1] = {
        ...prev, parts: [...prev.parts, { type: 'text', text: '\n\n' }, ...message.parts],
      }
    } else {
      turns.push(message)
    }
  }
  const waves = splitAssistantToolWaves(turns)
  const converted = await convertToModelMessages(
    fillMissingToolInputs(resolveOrphanToolCalls(waves))
  )
  // Avoid treating the last historical answer as a completion prefill.
  if (converted.at(-1)?.role === 'assistant') {
    converted.push({ role: 'user', content: '[End of conversation]' })
  }
  return converted
}

// Keep quoted tags inside the summary. Only leading blocks are model reasoning.
function summaryBody(text: string) {
  let body = text.trim()
  while (body.match(openReasoningTagRe())?.index === 0) {
    const block = body.match(completedReasoningTagRe())
    if (block?.index !== 0) return ''
    body = body.slice(block[0].length).trimStart()
  }
  return body
}

// Reject a response shaped like a tool request. A summary can legitimately
// quote the same tags in prose or in a fenced example.
function isControlOutput(body: string) {
  return !body ||
    /^<(?:[｜|]DSML[｜|](?:function_calls|invoke)|tool_calls?|function_calls?|invoke)(?:\s|>|$)/i.test(body) ||
    /^<\|tool_calls_section_begin\|>/.test(body)
}

export class CompactError extends Error {
  constructor(readonly reason: 'unknown' | 'budget' | 'incomplete' | 'invalid' | 'stale') {
    super(reason)
  }
}

function positive(value: unknown) {
  const n = typeof value === 'string' ? Number(value) : value
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined
}

export function compactLimits(
  settings: Model['settings'],
  live: unknown,
  params: Record<string, unknown>
) {
  const value = (key: string) => positive(settings?.[key]?.controller_props?.value)
  const window = positive(live) ?? value('ctx_len') ?? value('context_length')
  return {
    window: Math.min(window ?? Infinity, positive(params.max_context_tokens) ?? Infinity,
      value('max_context_tokens') ?? Infinity),
    output: Math.min(positive(params.max_output_tokens) ?? Infinity,
      positive(params.max_tokens) ?? Infinity, value('max_output_tokens') ?? Infinity,
      value('max_tokens') ?? Infinity, value('n_predict') ?? Infinity),
  }
}

// Cowork normally stores call and result in one part. Also keep split pairs
// together if a call ID occurs in more than one message.
function tailStart(messages: UIMessage[], budget: number) {
  const first = new Map<string, number>()
  const starts = messages.map((message, i) => {
    let start = i
    for (const part of message.parts) {
      if ('toolCallId' in part && typeof part.toolCallId === 'string') {
        if (!first.has(part.toolCallId)) first.set(part.toolCallId, i)
        start = Math.min(start, first.get(part.toolCallId)!)
      }
    }
    return start
  })
  let split = messages.length
  let earliest = split
  for (let i = split - 1; i >= 0; i--) {
    budget -= estimateMessageTokens(messages[i])
    // Prefer 1/8, but keep at least the last complete message and its
    // linked tool calls. The overall 1/3 target still limits the result.
    if (budget < 0 && split < messages.length) break
    earliest = Math.min(earliest, starts[i])
    if (i === earliest) split = i
  }
  return split
}

export async function compactCowork(
  messages: UIMessage[],
  prepare: () => Promise<{ model: LanguageModel; window: number; output: number }>,
  isCurrent: () => boolean,
  prompt = DEFAULT_COMPACT_PROMPT
): Promise<UIMessage[] | undefined> {
  const total = estimateConversationTokens(messages)
  if (total <= SHORT_CHAT || messages.length < 2) return
  const split = tailStart(messages, Math.floor(total * TAIL_RATIO))
  if (!split || split === messages.length) throw new CompactError('budget')
  const tail = messages.slice(split)
  const source = messages.slice(0, split)
  const history = await compactHistory(source)
  if (!history.length) throw new CompactError('incomplete')
  const { model, window, output } = await prepare()
  const usable = Math.floor(window * (1 - WINDOW_RESERVE))
  const target = Math.min(Math.floor(total * TARGET_RATIO), usable)
  const desired = Math.min(output, target - estimateConversationTokens(tail) - estimateTokens(PREFIX) - 4)
  const template = prompt.trim() || DEFAULT_COMPACT_PROMPT
  const render = (budget: number) => template.replaceAll('{{summary_budget}}', String(budget))
  const reasoning = source.reduce((sum, m) => sum + m.parts.reduce((n, part) =>
    part.type === 'reasoning' ? n + estimateTokens(part.text) : n, 0), 0)
  const available = usable - estimateTokens(render(desired)) - estimateConversationTokens(source) - reasoning - 16
  const maxOutputTokens = Math.min(desired, available)
  if (desired <= 0 || maxOutputTokens < desired * MIN_OUTPUT_SHARE) {
    throw new CompactError('budget')
  }
  if (!isCurrent()) throw new CompactError('stale')
  const { text, finishReason, usage, toolCalls } = await generateText({
    model, system: render(maxOutputTokens), messages: history, maxOutputTokens, maxRetries: 0,
  })
  if (!isCurrent()) throw new CompactError('stale')
  if (finishReason !== 'stop' || !text.trim()) throw new CompactError('incomplete')
  const body = summaryBody(text)
  if (toolCalls.length || isControlOutput(body)) throw new CompactError('invalid')
  const summary: UIMessage = {
    id: `compact-summary-${Date.now()}`,
    role: 'system',
    parts: [{ type: 'text', text: PREFIX + body }],
  }
  const result = [summary, ...tail]
  if (result[0] !== summary || estimateConversationTokens(result) > target ||
      estimateTokens(text) > maxOutputTokens || (usage.outputTokens ?? 0) > maxOutputTokens ||
      (usage.totalTokens ?? 0) > window) throw new CompactError('budget')
  return result
}
