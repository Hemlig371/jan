import type { UIMessage } from 'ai'
import { isSystemNotice } from './coworkPing'
import { stripAttachmentSuffix } from './fileMetadata'

// An empty cache can represent a deletion that has yet to reach disk.
export async function readExportMessages<T>(
  cached: () => T[] | undefined,
  fetchMessages: () => Promise<T[]>
): Promise<T[]> {
  const current = cached()
  if (current !== undefined) return current
  const stored = await fetchMessages()
  return cached() ?? stored
}

export function conversationMarkdown(
  messages: UIMessage[],
  roles: Record<'user' | 'assistant', string>
) {
  const sections: string[] = []
  for (const message of messages) {
    const { role } = message
    if ((role !== 'user' && role !== 'assistant') || isSystemNotice(message)) continue
    const text = message.parts.flatMap((part) => {
      if (part.type !== 'text') return []
      const body = role === 'user' ? stripAttachmentSuffix(part.text) : part.text
      return body.trim() ? [body] : []
    }).join('\n\n')
    if (text) sections.push(`## ${roles[role]}\n\n${text}`)
  }
  return sections.join('\n\n')
}
