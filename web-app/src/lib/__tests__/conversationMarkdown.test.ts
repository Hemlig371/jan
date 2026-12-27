import { expect, it, vi } from 'vitest'
import { conversationMarkdown, readExportMessages } from '../conversationMarkdown'
import { injectFilesIntoPrompt } from '../fileMetadata'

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

it('respects a loaded empty conversation even while deletion is pending', async () => {
  const fetchMessages = vi.fn(async () => ['deleted'])
  expect(await readExportMessages(() => [], fetchMessages)).toEqual([])
  expect(fetchMessages).not.toHaveBeenCalled()
})

it('rechecks the cache after a cold read', async () => {
  let cache: string[] | undefined
  const pending = readExportMessages(() => cache, async () => ['deleted'])
  cache = []
  expect(await pending).toEqual([])
  expect(await readExportMessages(() => undefined, async () => ['stored'])).toEqual(['stored'])
})

it('keeps literal markers and indentation, removing only the appended file list', () => {
  const text = '    code [ATTACHED_FILES]demo[/ATTACHED_FILES] end\n\n[ATTACHED_FILES]\nexample\n[/ATTACHED_FILES]'
  const original = text + '  \n'
  const attached = injectFilesIntoPrompt(original, [{ id: '1', name: 'a, b.pdf' }, { id: '2', name: 'c' }])
  const render = (value: string) => conversationMarkdown([
    { id: 'u', role: 'user', parts: [{ type: 'text', text: value }] },
  ], roles)
  expect(render(text)).toBe('## User\n\n' + text)
  expect(render(attached)).toBe('## User\n\n' + original)
})
