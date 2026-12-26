import { afterEach, describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { useMessages } from '@/hooks/useMessages'
import { useContributions } from '@/lib/extensions/contributions'
import ThreadList from '../ThreadList'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, className, title, to, params }: any) => (
    <a
      className={className}
      title={title}
      data-to={to}
      data-param={params ? Object.values(params)[0] : undefined}
    >
      {children}
    </a>
  ),
  useParams: ({ select }: any = {}) =>
    select ? select({ threadId: undefined }) : { threadId: undefined },
}))

vi.mock('@/i18n/react-i18next-compat', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

const history = vi.hoisted(() => {
  const fetchMessages = vi.fn().mockResolvedValue([])
  const hub = { messages: () => ({ fetchMessages }) }
  return { fetchMessages, hub }
})
vi.mock('@/hooks/useServiceHub', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useServiceHub')>()),
  useServiceHub: () => history.hub,
}))

vi.mock('@/hooks/useThreads', () => ({
  useThreads: Object.assign((selector: any) =>
    selector({
      deleteThread: vi.fn(),
      renameThread: vi.fn(),
      updateThread: vi.fn(),
    }), { getState: () => ({ threads: { t1: { id: 't1' } } }) }),
}))

vi.mock('@/hooks/useThreadManagement', () => ({
  useThreadManagement: () => ({
    folders: [],
    getFolderById: vi.fn(),
  }),
}))

vi.mock('@/components/ui/sidebar', () => ({
  SidebarMenuItem: ({ children }: any) => <li>{children}</li>,
  SidebarMenuButton: ({ children }: any) => <div>{children}</div>,
  SidebarMenuAction: ({ children }: any) => <button>{children}</button>,
  useSidebar: () => ({ isMobile: false }),
}))

vi.mock('@/components/ui/dropdown-menu', () => {
  const Passthrough = ({ children }: any) => <>{children}</>
  return {
    DropdownMenu: ({ children, onOpenChange }: {
      children: React.ReactNode
      onOpenChange: (open: boolean) => void
    }) => (
      <>
        <button onClick={() => onOpenChange(true)}>Open test menu</button>
        {children}
      </>
    ),
    DropdownMenuContent: Passthrough,
    DropdownMenuItem: Passthrough,
    DropdownMenuSeparator: () => null,
    DropdownMenuTrigger: Passthrough,
    DropdownMenuSub: Passthrough,
    DropdownMenuSubContent: Passthrough,
    DropdownMenuSubTrigger: Passthrough,
  }
})

vi.mock('@/containers/dialogs', () => ({
  RenameThreadDialog: () => null,
  DeleteThreadDialog: () => null,
}))

const longUrl = 'https://example.com/' + 'a'.repeat(300)

const makeThread = (overrides: Partial<Thread> = {}): Thread =>
  ({
    id: 't1',
    title: longUrl,
    updated: 0,
    metadata: {},
    ...overrides,
  }) as Thread

afterEach(() => {
  act(() => useMessages.getState().clearAllMessages())
})

const flushEffects = () => act(() => Promise.resolve())

describe('ThreadList — long-URL overflow guard (#7959)', () => {
  it('truncates non-project thread titles and exposes full text via title attribute', async () => {
    render(<ThreadList threads={[makeThread()]} />)
    await flushEffects()

    const titleSpans = screen
      .getAllByText(longUrl)
      .filter((el) => el.tagName === 'SPAN')
    expect(titleSpans.length).toBeGreaterThan(0)

    const titleEl = titleSpans[0]
    expect(titleEl).toHaveClass('block', 'truncate')
    expect(titleEl).toHaveAttribute('title', longUrl)
  })

  it('opens a chat thread on /threads and a Cowork thread on /cowork', async () => {
    render(
      <ThreadList
        threads={[
          makeThread({ id: 'chat-1', title: 'A chat' }),
          makeThread({ id: 'cw-1', title: 'A task', metadata: { mode: 'cowork' } }),
        ]}
      />
    )
    await flushEffects()

    const chat = screen.getByText('A chat').closest('a')
    const task = screen.getByText('A task').closest('a')
    expect(chat).toHaveAttribute('data-to', '/threads/$threadId')
    expect(chat).toHaveAttribute('data-param', 'chat-1')
    expect(task).toHaveAttribute('data-to', '/cowork/$sessionId')
    expect(task).toHaveAttribute('data-param', 'cw-1')
  })

  it('applies overflow guard on the project-view thread link wrapper', async () => {
    render(
      <ThreadList
        threads={[makeThread()]}
        currentProjectId="project-1"
      />
    )
    await flushEffects()

    const link = screen.getByText(longUrl).closest('a')
    expect(link).not.toBeNull()
    expect(link).toHaveClass('max-w-full', 'overflow-hidden')
  })

  it('falls back to the new-thread label when the title is empty and still truncates', async () => {
    render(<ThreadList threads={[makeThread({ title: '' })]} />)
    await flushEffects()

    const titleEl = screen
      .getAllByText('common:newThread')
      .find((el) => el.tagName === 'SPAN')
    expect(titleEl).toBeDefined()
    expect(titleEl).toHaveClass('block', 'truncate')
    expect(titleEl).toHaveAttribute('title', 'common:newThread')
  })
})

it('sorts project cards by activity without displaying timestamps', async () => {
  const { container } = render(
    <ThreadList
      currentProjectId="project-1"
      threads={[
        makeThread({ id: 'old', updated: 1 }),
        makeThread({ id: 'new', updated: 2 }),
      ]}
    />
  )
  await flushEffects()
  expect([...container.querySelectorAll('a')].map((link) => link.dataset.param))
    .toEqual(['new', 'old'])
  expect(container.querySelector('time')).toBeNull()
})

it('loads history for a project preview but not for sidebar rows', async () => {
  history.fetchMessages.mockClear()
  const threads = Array.from({ length: 50 }, (_, i) => makeThread({ id: 't' + i }))
  const { rerender } = render(<ThreadList threads={threads} />)
  await flushEffects()
  expect(history.fetchMessages).not.toHaveBeenCalled()

  history.fetchMessages.mockResolvedValueOnce([{
    role: 'user',
    content: [{ type: 'text', text: { value: 'Project preview' } }],
  }])
  rerender(<ThreadList threads={[makeThread()]} currentProjectId="project-1" />)
  expect(await screen.findByText('Project preview')).toBeInTheDocument()
  expect(history.fetchMessages).toHaveBeenCalledTimes(1)
  expect(history.fetchMessages).toHaveBeenCalledWith('t1')
})

it('does not reload an already empty project thread', async () => {
  history.fetchMessages.mockClear()
  useMessages.getState().setMessages('t1', [])
  render(<ThreadList threads={[makeThread()]} currentProjectId="project-1" />)
  await flushEffects()
  expect(history.fetchMessages).not.toHaveBeenCalled()
})

it('does not restore the last deleted message from a pending preview read', async () => {
  const stale = [{
    role: 'user',
    content: [{ type: 'text', text: { value: 'Deleted preview' } }],
  }]
  let resolve!: () => void
  history.fetchMessages.mockReturnValueOnce(new Promise((done) => {
    resolve = () => done(stale)
  }))
  render(<ThreadList threads={[makeThread()]} currentProjectId="project-1" />)
  await act(async () => {
    useMessages.getState().setMessages('t1', [])
    resolve()
  })
  expect(useMessages.getState().messages.t1).toEqual([])
  expect(screen.queryByText('Deleted preview')).not.toBeInTheDocument()
})

it('loads history on opening a gated extension menu and reveals its command', async () => {
  const previous = useContributions.getState()
  useContributions.setState({
    extensions: { test: { displayName: 'Test extension' } },
    commands: { test: { summarize: { id: 'summarize', title: 'Summarize thread' } } },
    menus: { test: { 'thread/context': [
      { command: 'summarize', when: 'thread.hasMessages' },
    ] } },
  })
  try {
    history.fetchMessages.mockClear()
    history.fetchMessages.mockResolvedValueOnce([{ role: 'user', content: [] }])
    render(<ThreadList threads={[makeThread()]} />)
    await flushEffects()
    expect(history.fetchMessages).not.toHaveBeenCalled()
    expect(screen.queryByText('Summarize thread')).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Open test menu'))
    expect(await screen.findByText('Summarize thread')).toBeInTheDocument()
    expect(history.fetchMessages).toHaveBeenCalledTimes(1)
    expect(history.fetchMessages).toHaveBeenCalledWith('t1')
  } finally {
    act(() => useContributions.setState(previous))
  }
})
