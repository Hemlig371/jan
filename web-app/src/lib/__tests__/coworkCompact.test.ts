import { describe, expect, it, vi } from 'vitest'
import type { UIMessage } from '@ai-sdk/react'
import { MockLanguageModelV3 } from 'ai/test'
import { compactCowork, compactLimits, compactSummary } from '../coworkCompact'
import { estimateConversationTokens, estimateTokens } from '../context-manager'

function history(count = 16): UIMessage[] {
  return Array.from({ length: count }, (_, i) => ({
    id: String(i),
    role: i % 2 ? 'assistant' : 'user',
    parts: [{ type: 'text', text: String(i).padEnd(3486, 'x') }],
  }))
}

function mock(text = 'summary', reason: 'stop' | 'length' | 'content-filter' = 'stop') {
  return new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [{ type: 'text', text }],
      finishReason: { unified: reason, raw: reason },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 1, text: 1, reasoning: undefined },
      },
      warnings: [],
    }),
  })
}

const current = () => true
const prepare = (model: MockLanguageModelV3, window = 160000, output = Infinity) =>
  async () => ({ model, window, output })

describe('manual Cowork compact', () => {
  it('does not prepare a model for a short chat', async () => {
    const load = vi.fn()
    expect(await compactCowork(history(6), load, current)).toBeUndefined()
    expect(load).not.toHaveBeenCalled()
  })

  it.each([16, 120])('budgets %i thousand tokens and retains the tail intact', async (n) => {
    const messages = history(n)
    const model = mock()
    const result = await compactCowork(messages, prepare(model), current)
    expect(estimateConversationTokens(messages)).toBe(n * 1000)
    expect(result?.[0].role).toBe('system')
    expect(result?.slice(1)).toEqual(messages.slice(n - n / 8))
    const call = model.doGenerateCalls[0]
    expect(call.maxOutputTokens).toBe(Math.floor(n * 1000 / 3) - n * 125 - 14)
    const prompt = JSON.stringify(call.prompt)
    expect(prompt).toContain('0'.padEnd(3486, 'x'))
    expect(prompt).toContain(`approximately ${call.maxOutputTokens} tokens`)
    expect(prompt).toContain(`${n - n / 8 - 1}xxxx`)
    expect(prompt).not.toContain(`${n - n / 8}xxxx`)
  })

  it('uses live context first, applies caps and respects explicit limits without window metadata', () => {
    const settings = { ctx_len: { key: 'ctx_len', title: '', description: '', controller_type: 'input', controller_props: { value: '8000' } } }
    expect(compactLimits(settings, 18000, { max_context_tokens: 15000, max_tokens: 900 }))
      .toEqual({ window: 15000, output: 900 })
    expect(compactLimits(settings, undefined, {}).window).toBe(8000)
    expect(compactLimits(undefined, 0, { max_context_tokens: 13000 }).window).toBe(13000)
  })

  it('uses the conversation target and output cap without window metadata', async () => {
    const model = mock()
    const messages = history()
    const result = await compactCowork(messages, async () => ({
      model, ...compactLimits(undefined, 0, { max_tokens: 900 }),
    }), current)
    expect(model.doGenerateCalls[0].maxOutputTokens).toBe(900)
    expect(result?.[0].role).toBe('system')
    expect(result?.at(-1)).toBe(messages.at(-1))
  })

  it('reduces output before sacrificing input', async () => {
    const model = mock()
    await compactCowork(history(), prepare(model, 18000), current)
    expect(model.doGenerateCalls[0].maxOutputTokens).toBeLessThan(3000)
    expect(JSON.stringify(model.doGenerateCalls[0].prompt)).toContain('0'.padEnd(3486, 'x'))
    await compactCowork(history(), prepare(model, 30000, 700), current)
    expect(model.doGenerateCalls[1].maxOutputTokens).toBe(700)
  })

  it('keeps a final message larger than 1/8 without exceeding the 1/3 target', async () => {
    const messages = history(8)
    messages[7].parts = [{ type: 'text', text: 'last'.repeat(1750) }]
    const model = mock()
    const result = await compactCowork(messages, prepare(model), current)
    expect(result?.slice(1)).toEqual(messages.slice(-1))
    const target = Math.floor(estimateConversationTokens(messages) / 3)
    expect(model.doGenerateCalls[0].maxOutputTokens)
      .toBe(target - estimateConversationTokens(messages.slice(-1)) - 14)
    expect(JSON.stringify(model.doGenerateCalls[0].prompt)).toContain('6xxxx')
    expect(estimateConversationTokens(result!)).toBeLessThanOrEqual(target)
  })

  it('expands only to the start of a linked final tool pair', async () => {
    const messages = history()
    for (const i of [14, 15]) {
      messages[i].role = 'assistant'
      messages[i].parts = [{ type: 'dynamic-tool', toolName: 'read', toolCallId: 'linked',
        state: 'output-available', input: {}, output: 'data'.repeat(1100) }]
    }
    const result = await compactCowork(messages, prepare(mock()), current)
    expect(result?.slice(1)).toEqual(messages.slice(-2))
  })

  it('leaves history intact if the required tail consumes the whole target', async () => {
    const messages = history(8)
    messages[7].parts = [{ type: 'text', text: 'x'.repeat(15000) }]
    const original = JSON.stringify(messages)
    const model = mock()
    await expect(compactCowork(messages, prepare(model), current)).rejects.toThrow('budget')
    expect(model.doGenerateCalls).toHaveLength(0)
    expect(JSON.stringify(messages)).toBe(original)
  })

  it('keeps split tool pairs on the same side and preserves raw output', async () => {
    const messages = history()
    for (const i of [13, 14]) {
      messages[i].role = 'assistant'
      messages[i].parts = [{ type: 'dynamic-tool', toolName: 'read', toolCallId: 'a',
        state: 'output-available', input: {}, output: 'secret'.repeat(500) }]
    }
    const model = mock()
    const result = await compactCowork(messages, prepare(model), current)
    expect(result?.slice(1)).toEqual(messages.slice(15))
    expect(JSON.stringify(model.doGenerateCalls)).toContain('secret'.repeat(500))
  })

  it('substitutes every budget marker and permits a prompt with no marker', async () => {
    const model = mock()
    await compactCowork(history(), prepare(model, 30000, 700), current,
      'Custom {{summary_budget}} / {{summary_budget}}')
    await compactCowork(history(), prepare(model), current, 'My own prompt')
    expect(model.doGenerateCalls.map((call) => call.prompt[0].content))
      .toEqual(['Custom 700 / 700', 'My own prompt'])
  })

  it('retains user turns, reasoning, tool inputs and errors without running tools', async () => {
    const messages = history()
    messages[1].role = 'user'
    messages[3].parts.push(
      { type: 'reasoning', text: 'thought detail' },
      { type: 'tool-read', toolCallId: 'read-1', state: 'output-error',
        input: { path: 'example.md' }, errorText: 'missing file' }
    )
    const model = mock()
    await compactCowork(messages, prepare(model), current)
    const input = JSON.stringify(model.doGenerateCalls[0].prompt)
    for (const value of ['0'.padEnd(3486, 'x'), '1'.padEnd(3486, 'x'),
      'thought detail', 'example.md', 'missing file']) {
      expect(input).toContain(value)
    }
    expect(model.doGenerateCalls).toHaveLength(1)
  })

  it('exposes only the latest session summary and includes the previous one in the next request', async () => {
    expect(compactSummary(history())).toBeUndefined()
    const first = await compactCowork(history(), prepare(mock('first summary')), current)
    expect(compactSummary(first)).toBe('first summary')
    const model = mock('second summary')
    const second = await compactCowork([...first!, ...history()], prepare(model), current)
    expect(JSON.stringify(model.doGenerateCalls[0].prompt)).toContain('first summary')
    expect(compactSummary(JSON.parse(JSON.stringify(second)))).toBe('second summary')
  })

  it('fails before generation on overflow', async () => {
    const model = mock()
    const messages = history()
    await expect(compactCowork(messages, prepare(model, 9000), current)).rejects.toThrow('budget')
    expect(messages).toEqual(history())
    expect(model.doGenerateCalls).toHaveLength(0)
  })

  it.each([mock(' '), mock('cut', 'length'), mock('blocked', 'content-filter'),
    mock('x'.repeat(20000)), new MockLanguageModelV3({ doGenerate: async () => { throw Error('API') } })])
    ('rejects invalid results without mutating the session', async (model) => {
      const messages = history()
      await expect(compactCowork(messages, prepare(model), current)).rejects.toThrow()
      expect(messages).toEqual(history())
    })

  it.each([
    '<｜DSML｜function_calls>\n<｜DSML｜invoke name="read">',
    '  <|DSML|invoke name="write">',
    '<tool_call>{"name":"todo"}</tool_call>',
    '<think>still thinking</think>',
    '<think>unfinished',
    '<thought>private</thought>',
    '<thinking>private</thinking>',
    '<reasoning>private</reasoning>',
    '<mm:think>private</mm:think>',
    '<think>A</think><thought>unfinished',
    '<mm:think>A</mm:think><tool_call>oops</tool_call>',
    '<think>A</think>\n<think>B</think>',
    '<think>A</think><think>B</think><tool_call>oops</tool_call>',
  ])('refuses control output without replacing the history: %s', async (text) => {
    const messages = history()
    await expect(compactCowork(messages, prepare(mock(text)), current))
      .rejects.toThrow('invalid')
    expect(messages).toEqual(history())
  })

  it('reserves input space for the final summary request', async () => {
    const model = mock()
    const messages = history()
    await compactCowork(messages, prepare(model, 18000), current, 'Summarize')
    const call = model.doGenerateCalls[0]
    const end = call.prompt.at(-1)
    if (end?.role !== 'user' || end.content[0].type !== 'text') throw new Error('Missing request')
    const available = 16200 - estimateConversationTokens(messages.slice(0, 14))
      - estimateTokens('Summarize') - estimateTokens(end.content[0].text) - 4 - 16
    expect(call.maxOutputTokens).toBe(available)
  })

  it.each(['user', 'assistant', 'tool'] as const)('ends %s history with the summary request', async (role) => {
    const messages = history()
    const last = messages[13]
    if (role === 'user') last.role = 'user'
    if (role === 'tool') {
      last.parts.push({ type: 'tool-lens', toolCallId: 'lens', state: 'output-available',
        input: { query_id: 'test' }, output: 'query completed' })
    }
    const original = JSON.stringify(messages)
    const model = mock()
    await compactCowork(messages, prepare(model), current, 'Summarize in Markdown')
    const prompt = model.doGenerateCalls[0].prompt
    expect(prompt[0].content).toBe('Summarize in Markdown')
    expect(prompt.at(-1)?.role).toBe('user')
    expect(prompt.at(-2)?.role).toBe(role === 'tool' ? 'tool' : 'assistant')
    expect(JSON.stringify(prompt.at(-1))).toContain('Summarize the preceding history')
    expect(JSON.stringify(prompt)).toContain('13'.padEnd(3486, 'x'))
    if (role === 'tool') expect(JSON.stringify(prompt.at(-2))).toContain('query completed')
    expect(JSON.stringify(messages)).toBe(original)
  })

  it.each([
    '<｜DSML｜ calls> <｜DSML｜ invoke name="mcp_37_queryast-lens_edit_tab"> <｜DSML｜ parameter name="operation" string="true">replace_all</｜DSML｜ parameter> </｜DSML｜ invoke> </｜DSML｜ calls>',
    '<｜DSML｜ calls> <｜DSML｜ invoke name="mcp_42_queryast-lens_wait_for_query"> <｜DSML｜ parameter name="timeout_ms" string="false">10000</｜DSML｜ parameter> </｜DSML｜ invoke> </｜DSML｜ calls>',
    '## Summary\n<｜DSML｜ calls>',
    '<think>done</think>Summary\n<|DSML| invoke name="query"',
    'Partial summary <｜DSML｜parameter name="text">',
    '## Summary\n```xml\n<｜DSML｜ calls>\n```',
    '```xml\n<｜DSML｜ invoke name="query">\n```',
  ])('rejects DSML without replacing history: %#', async (text) => {
    const messages = history()
    await expect(compactCowork(messages, prepare(mock(text)), current)).rejects.toThrow('invalid')
    expect(messages).toEqual(history())
  })

  it('keeps DSML examples quoted in a technical summary', async () => {
    const text = 'Reviewed `<|DSML| calls>` and the following example:\n```xml\n<｜DSML｜ invoke name="example">\n```'
    expect(compactSummary(await compactCowork(history(), prepare(mock(text)), current))).toBe(text)
  })

  it('stores only the summary after leading reasoning and keeps quoted tags', async () => {
    const summary = 'Reviewed <thought>example</thought> syntax.'
    const text = '  <mm:think mode="x">A</mm:think>\n<THOUGHT>B</THOUGHT> ' + summary
    expect(compactSummary(await compactCowork(history(), prepare(mock(text)), current)))
      .toBe(summary)
  })

  it('allows tool syntax quoted in Markdown', async () => {
    const text = 'Reviewed <tool_call> syntax.\n\n```xml\n<｜DSML｜function_calls>\n```'
    expect(compactSummary(await compactCowork(history(), prepare(mock(text)), current)))
      .toBe(text)
  })

  it('rejects a stale session after generation', async () => {
    const valid = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
    await expect(compactCowork(history(), prepare(mock()), valid)).rejects.toThrow('stale')
  })
})
