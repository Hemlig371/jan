import { invoke } from '@tauri-apps/api/core'
import { Download } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useCoworkSessions } from '@/hooks/useCoworkSessions'
import { useCoworkRun } from '@/hooks/useCoworkRun'
import { getServiceHub } from '@/hooks/useServiceHub'
import { useMessages } from '@/hooks/useMessages'
import { useThreads } from '@/hooks/useThreads'
import { useChatSessions } from '@/stores/chat-session-store'
import { useTranslation } from '@/i18n/react-i18next-compat'
import { conversationMarkdown, readExportMessages } from '@/lib/conversationMarkdown'
import { coworkTurnsToUIMessages } from '@/lib/coworkTurns'
import { transcriptFromThreadMessages } from '@/lib/coworkThreadMessages'
import { computeActivePath } from '@/lib/message-branching'
import { convertThreadMessagesToUIMessages } from '@/lib/messages'

export function ExportConversationItem({ id, title, cowork }: {
  id: string
  title: string
  cowork: boolean
}) {
  const { t } = useTranslation()
  const readConversation = async () => {
    if (cowork) {
      const session = useCoworkSessions.getState().sessions.find(s => s.id === id)
      const turns = session?.turns ??
        transcriptFromThreadMessages(await getServiceHub().messages().fetchMessages(id))?.turns
      if (!turns || session?.unavailable) throw new Error('Unavailable session')
      const runs = useCoworkRun.getState()
      const live = runs.runId[id] ? runs.liveTurns[id] ?? [] : []
      return coworkTurnsToUIMessages([...turns, ...live], id)
    }
    const visible = useChatSessions.getState().sessions[id]?.chat.messages
    if (visible?.length) return visible
    const messages = await readExportMessages(
      () => useMessages.getState().messages[id],
      () => getServiceHub().messages().fetchMessages(id)
    )
    const root = useThreads.getState().threads[id]?.metadata?.activeRootId
    return convertThreadMessagesToUIMessages(
      computeActivePath(messages, typeof root === 'string' ? root : undefined)
    )
  }
  const save = async () => {
    try {
      const markdown = conversationMarkdown(await readConversation(), {
        user: t('common:markdownExport.user'),
        assistant: t('common:markdownExport.assistant'),
      })
      if (!markdown) {
        toast.info(t('common:markdownExport.empty'))
        return
      }
      await invoke('export_conversation', { title, markdown })
    } catch {
      toast.error(t('common:markdownExport.error'))
    }
  }
  return (
    <DropdownMenuItem onSelect={() => void save()}>
      <Download className="size-4" />
      <span>{t('common:markdownExport.action')}</span>
    </DropdownMenuItem>
  )
}
