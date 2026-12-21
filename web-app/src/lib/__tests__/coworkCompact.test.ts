import { describe, expect, it, vi } from 'vitest'
import type { UIMessage } from '@ai-sdk/react'
import { MockLanguageModelV3 } from 'ai/test'
import { compactCowork, compactLimits } from '../coworkCompact'
import { estimateConversationTokens } from '../context-manager'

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
    expect(prompt).toContain('user: 0xxxx')
    expect(prompt).toContain(`${n - n / 8 - 1}xxxx`)
    expect(prompt).not.toContain(`user: ${n - n / 8}xxxx`)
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
    expect(JSON.stringify(model.doGenerateCalls[0].prompt)).toContain('user: 0xxxx')
    await compactCowork(history(), prepare(model, 30000, 700), current)
    expect(model.doGenerateCalls[1].maxOutputTokens).toBe(700)
  })

  it('keeps split tool pairs on the same side and omits raw output', async () => {
    const messages = history()
    for (const i of [13, 14]) {
      messages[i].parts = [{ type: 'dynamic-tool', toolName: 'read', toolCallId: 'a',
        state: 'output-available', input: {}, output: 'secret'.repeat(500) }]
    }
    const model = mock()
    const result = await compactCowork(messages, prepare(model), current)
    expect(result?.slice(1)).toEqual(messages.slice(15))
    expect(JSON.stringify(model.doGenerateCalls)).not.toContain('secret')
  })

  it('fails before generation on overflow', async () => {
    const model = mock()
    await expect(compactCowork(history(), prepare(model, 9000), current)).rejects.toThrow('budget')
    expect(model.doGenerateCalls).toHaveLength(0)
  })

  it.each([mock(' '), mock('cut', 'length'), mock('blocked', 'content-filter'),
    mock('x'.repeat(20000)), new MockLanguageModelV3({ doGenerate: async () => { throw Error('API') } })])
    ('rejects invalid results without mutating the session', async (model) => {
      const messages = history()
      await expect(compactCowork(messages, prepare(model), current)).rejects.toThrow()
      expect(messages).toEqual(history())
    })

  it('rejects a stale session after generation', async () => {
    const valid = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
    await expect(compactCowork(history(), prepare(mock()), valid)).rejects.toThrow('stale')
  })
})
