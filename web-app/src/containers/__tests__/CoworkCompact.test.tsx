import type { ReactNode } from 'react'
import { fireEvent, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CoworkFilesPanel } from '../CoworkFilesPanel'
import { CoworkOverviewPanel } from '../CoworkOverviewPanel'
import { useCoworkConfig } from '@/hooks/useCoworkConfig'
import { DEFAULT_COMPACT_PROMPT } from '@/lib/coworkCompactPrompt'
import { artifactFor } from '@/lib/coworkArtifacts'

vi.mock('@/lib/backendStorage', () => ({
  backendStorage: {
    getItem: (key: string) => localStorage.getItem(key),
    setItem: (key: string, value: string) => localStorage.setItem(key, value),
    removeItem: (key: string) => localStorage.removeItem(key),
  },
}))
vi.mock('@/containers/CoworkSidePanel', () => ({
  CoworkSidePanel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
vi.mock('@/hooks/useMediaQuery', () => ({ useMediaQuery: () => true }))
vi.mock('@/stores/titlebar-layout-store', () => ({
  TITLEBAR_HEIGHT: 40, useTitlebarLayout: () => 0,
}))

describe('Cowork prompts', () => {
  it('persists and resets parent instructions independently of Compact', async () => {
    const store = useCoworkConfig
    const { setCoworkPrompt, setSubagentsPrompt, setCompactPrompt } = store.getState()
    setCompactPrompt('Summarize')
    setCoworkPrompt('Main')
    setSubagentsPrompt('Delegate')
    const key = store.persist.getOptions().name
    const saved = localStorage.getItem(key)!
    setCoworkPrompt('')
    setSubagentsPrompt('')
    localStorage.setItem(key, saved)
    await store.persist.rehydrate()
    expect(store.getState()).toMatchObject({
      coworkPrompt: 'Main', subagentsPrompt: 'Delegate', compactPrompt: 'Summarize',
    })
    setCoworkPrompt('')
    expect(store.getState().coworkPrompt).toBeUndefined()
    expect(store.getState().subagentsPrompt).toBe('Delegate')
    setSubagentsPrompt('  ')
    expect(store.getState().subagentsPrompt).toBeUndefined()
    expect(store.getState().compactPrompt).toBe('Summarize')
    setCompactPrompt('')
  })

  it('persists custom instructions and restores the default', async () => {
    const store = useCoworkConfig
    store.getState().setCompactPrompt('Custom {{summary_budget}}')
    const key = store.persist.getOptions().name
    const saved = localStorage.getItem(key)!
    store.getState().setCompactPrompt('')
    localStorage.setItem(key, saved)
    await store.persist.rehydrate()
    expect(store.getState().compactPrompt).toBe('Custom {{summary_budget}}')
    store.getState().setCompactPrompt('')
    await store.persist.rehydrate()
    expect(store.getState().compactPrompt ?? DEFAULT_COMPACT_PROMPT).toBe(DEFAULT_COMPACT_PROMPT)
  })

  it('opens the session summary separately from a real COMPACT.md', () => {
    const onPreview = vi.fn()
    const onSummary = vi.fn()
    const props = { attachments: [], artifacts: [], onPreview, onClose: vi.fn() }
    const view = render(<CoworkFilesPanel {...props} />)
    expect(view.queryByText('COMPACT.md')).toBeNull()
    view.rerender(<CoworkFilesPanel {...props} onSummary={onSummary}
      artifacts={[artifactFor('docs/COMPACT.md')!]} />)
    const rows = view.getAllByText('COMPACT.md')
    expect(rows).toHaveLength(2)
    fireEvent.click(rows[0])
    expect(onSummary).toHaveBeenCalledOnce()
    expect(onPreview).not.toHaveBeenCalled()
    fireEvent.click(rows[1])
    expect(onPreview).toHaveBeenCalledWith('docs/COMPACT.md')
    view.rerender(<CoworkOverviewPanel {...props} files={[]} subagents={[]}
      onAgents={vi.fn()} onChanges={vi.fn()} onSummary={onSummary} />)
    fireEvent.click(view.getByText('COMPACT.md'))
    expect(onSummary).toHaveBeenCalledTimes(2)
    expect(onPreview).toHaveBeenCalledOnce()
  })
})
