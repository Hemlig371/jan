import type { UIMessage } from 'ai'
import { isSystemNotice } from './coworkPing'
import { extractFilesFromPrompt } from './fileMetadata'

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
      const body = role === 'user' ? extractFilesFromPrompt(part.text).cleanPrompt : part.text
      return body.trim() ? [body] : []
    }).join('\n\n')
    if (text) sections.push(`## ${roles[role]}\n\n${text}`)
  }
  return sections.join('\n\n')
}
