import { expect, it } from 'vitest'
import { conversationMarkdown } from '../conversationMarkdown'

const roles = { user: 'User', assistant: 'Assistant' }
it('exports only visible dialogue and preserves Markdown and indentation', () => {
  const code = '  example\n\n```ts\n  const x = 1\n```'
  expect(conversationMarkdown([
    { id: 's', role: 'system', parts: [{ type: 'text', text: 'summary' }] },
    { id: 'u', role: 'user', parts: [{ type: 'text', text: 'Hi' }] },
    { id: 'a', role: 'assistant', parts: [
      { type: 'reasoning', text: 'private' },
      { type: 'tool-read', toolCallId: '1', state: 'output-available', input: {}, output: 'secret' },
      { type: 'text', text: code },
    ] },
    { id: 'n', role: 'user', metadata: { systemNotice: true }, parts: [{ type: 'text', text: 'ping' }] },
  ], roles)).toBe('## User\n\nHi\n\n## Assistant\n\n' + code)
})
