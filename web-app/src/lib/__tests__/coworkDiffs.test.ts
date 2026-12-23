import { describe, expect, it } from 'vitest'
import { collectCodeFileDiffs, coworkAnswers } from '@/lib/coworkDiffs'
import type { CoworkTurn, SubagentRun } from '@/hooks/useCoworkSessions'

const edit = (
  path: unknown,
  diff: string,
  extra: Partial<CoworkTurn> = {}
): CoworkTurn => ({
  role: 'tool',
  content: '',
  name: 'edit',
  args: { path },
  diff,
  status: 'done',
  ...extra,
})

describe('collectCodeFileDiffs', () => {
  it('groups repeated main-agent operations by path and preserves first-seen file order', () => {
    const files = collectCodeFileDiffs(
      [
        edit('src/a.ts', '-    1 | old\n+    1 | new'),
        edit('src/b.ts', '+    1 | b'),
        edit('src/a.ts', '@@ edit 1/1 @@\n+    2 | next'),
      ],
      []
    )

    expect(files.map((file) => file.path)).toEqual(['src/a.ts', 'src/b.ts'])
    expect(files[0]).toMatchObject({
      path: 'src/a.ts',
      additions: 2,
      deletions: 1,
    })
    expect(files[0].operations).toEqual([
      { diff: '-    1 | old\n+    1 | new', source: 'main' },
      { diff: '@@ edit 1/1 @@\n+    2 | next', source: 'main' },
    ])
  })
  it('includes only write/edit tool diffs and ignores path-bearing shell output', () => {
    const files = collectCodeFileDiffs(
      [
        edit('src/edit.ts', '+    1 | edit'),
        edit('src/write.ts', '+    1 | write', { name: 'write' }),
        edit('src/bash.ts', '+    1 | ignored shell diff', { name: 'shell' }),
        edit('src/assistant.ts', '+    1 | ignored assistant diff', {
          role: 'assistant',
        }),
      ],
      []
    )

    expect(files.map((file) => file.path)).toEqual([
      'src/edit.ts',
      'src/write.ts',
    ])
    expect(
      files.flatMap((file) =>
        file.operations.map((operation) => operation.diff)
      )
    ).toEqual([
      '+    1 | edit',
      '+    1 | write',
    ])
  })

  it('keeps main trace first, then subagents in current run order', () => {
    const subagents = [
      {
        runId: 'r1',
        name: 'TestsScout',
        status: 'done',
        startedAt: 1,
        endedAt: 2,
        turns: [edit('src/a.ts', '+    3 | scout')],
      },
      {
        runId: 'r2',
        name: 'DocsScout',
        status: 'done',
        startedAt: 3,
        endedAt: 4,
        turns: [edit('src/a.ts', '-    4 | docs')],
      },
    ] satisfies SubagentRun[]

    expect(
      collectCodeFileDiffs(
        [edit('src/a.ts', '+    1 | main')],
        subagents
      )[0].operations
    ).toEqual([
      { diff: '+    1 | main', source: 'main' },
      { diff: '+    3 | scout', source: 'subagent', sourceName: 'TestsScout' },
      { diff: '-    4 | docs', source: 'subagent', sourceName: 'DocsScout' },
    ])
  })

  it('ignores failed, running, malformed, pathless, and empty-diff turns', () => {
    expect(
      collectCodeFileDiffs(
        [
          edit('src/a.ts', '+    1 | ignored', { isError: true }),
          edit('src/a.ts', '+    1 | ignored', { status: 'running' }),
          edit('src/a.ts', ''),
          edit(42, '+    1 | ignored'),
          edit('', '+    1 | ignored'),
          {
            role: 'tool',
            content: '',
            name: 'edit',
            args: 'bad',
            diff: '+    1 | ignored',
            status: 'done',
          },
        ],
        []
      )
    ).toEqual([])
  })

  it('counts only focused diff lines that start with plus-space or minus-space', () => {
    expect(
      collectCodeFileDiffs(
        [
          edit(
            'src/a.ts',
            '+++ b/src/a.ts\n+    1 | focused\n+not focused\n-    2 | removed\n--- a/src/a.ts\n-not focused'
          ),
        ],
        []
      )[0]
    ).toMatchObject({ additions: 1, deletions: 1 })
  })
})

describe('coworkAnswers', () => {
  it('scopes historical edits and child runs to the final row of each answer', () => {
    const turns: CoworkTurn[] = [
      { role: 'user', content: 'first' },
      edit('a.ts', '+ old'),
      { role: 'tool', name: 'task', content: '', callId: 'call-1' },
      { role: 'system', content: 'child finished' },
      { role: 'assistant', content: 'done' },
      { role: 'user', content: 'second' },
      edit('a.ts', '- old\n+ new'),
      { role: 'user', content: 'third' },
      { role: 'assistant', content: 'no edits' },
    ]
    const messages = ['user', 'assistant', 'system', 'assistant', 'user',
      'assistant', 'user', 'assistant'].map((role, i) => ({ id: String(i), role }))
    const runs: SubagentRun[] = [{
      runId: 'call-1-code-review', name: 'code-review', startedAt: 0,
      status: 'done', turns: [edit('b.ts', '+ child')],
    }]
    const answers = coworkAnswers(turns, messages, runs)
    expect(answers.has('1')).toBe(false)
    expect(answers.get('3')?.files.map((f) => f.path)).toEqual(['a.ts', 'b.ts'])
    expect(answers.get('3')?.files[0].operations[0].diff).toBe('+ old')
    expect(answers.get('5')?.question).toBe(5)
    expect(answers.get('5')?.files).toEqual(collectCodeFileDiffs([turns[6]], []))
    expect(answers.get('7')?.files).toEqual([])
    expect(collectCodeFileDiffs(turns, runs)[0].operations).toHaveLength(2)
  })
})
