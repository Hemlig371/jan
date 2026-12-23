import type { CoworkTurn, SubagentRun } from '@/types/coworkSession'

/**
 * One dark-mode-aware treatment for additions/deletions, shared by the changes
 * chip and the diff panel so the same +/- figure never reads three ways.
 */
export const DIFF_ADD_TEXT = 'text-emerald-600 dark:text-emerald-400'
export const DIFF_DEL_TEXT = 'text-red-600 dark:text-red-500'

export type CoworkDiffOperation = {
  diff: string
  source: 'main' | 'subagent'
  sourceName?: string
}

export type CoworkFileDiff = {
  path: string
  additions: number
  deletions: number
  operations: CoworkDiffOperation[]
}

function addOperation(
  files: Map<string, CoworkFileDiff>,
  turn: CoworkTurn,
  source: 'main' | 'subagent',
  sourceName?: string
) {
  if (
    turn.role !== 'tool' ||
    (turn.name !== 'write' && turn.name !== 'edit') ||
    turn.isError ||
    turn.status === 'running' ||
    !turn.diff
  ) {
    return
  }
  if (!turn.args || typeof turn.args !== 'object') return

  const path = (turn.args as Record<string, unknown>).path
  if (typeof path !== 'string' || !path.trim()) return

  const lines = turn.diff.split('\n')
  const additions = lines.filter((line) => line.startsWith('+ ')).length
  const deletions = lines.filter((line) => line.startsWith('- ')).length
  const operation: CoworkDiffOperation = sourceName
    ? { diff: turn.diff, source, sourceName }
    : { diff: turn.diff, source }
  const current = files.get(path)

  if (current) {
    current.additions += additions
    current.deletions += deletions
    current.operations.push(operation)
    return
  }

  files.set(path, { path, additions, deletions, operations: [operation] })
}

export function collectCodeFileDiffs(
  turns: CoworkTurn[],
  subagents: SubagentRun[]
): CoworkFileDiff[] {
  const files = new Map<string, CoworkFileDiff>()

  for (const turn of turns) {
    addOperation(files, turn, 'main')
  }

  for (const run of subagents) {
    for (const turn of run.turns) {
      addOperation(files, turn, 'subagent', run.name)
    }
  }

  return [...files.values()]
}

// runDispatchPlan keys each child by its parent tool call and child name.
export function subagentsForTurns(turns: CoworkTurn[], runs: SubagentRun[]) {
  const calls = new Set(turns.filter((t) => t.role === 'tool').map((t) => t.callId))
  return runs.filter((run) => {
    const suffix = `-${run.name}`
    return run.runId.endsWith(suffix) && calls.has(run.runId.slice(0, -suffix.length))
  })
}

// System notices can split one answer into several rendered messages.
// Only the final assistant row owns the changes for the whole question.
export function coworkAnswers(
  turns: CoworkTurn[],
  messages: { id: string; role: string }[],
  runs: SubagentRun[]
) {
  const questions = turns.flatMap((t, i) => (t.role === 'user' ? [i] : []))
  const answers = new Map<string, { question: number; files: CoworkFileDiff[] }>()
  let ordinal = -1
  for (const [i, message] of messages.entries()) {
    if (message.role === 'user') ordinal++
    if (message.role !== 'assistant' || ordinal < 0) continue
    if (messages[i + 1] && messages[i + 1].role !== 'user') continue
    const question = questions[ordinal]
    if (question === undefined) continue
    const rows = turns.slice(question + 1, questions[ordinal + 1])
    answers.set(message.id, {
      question,
      files: collectCodeFileDiffs(rows, subagentsForTurns(rows, runs)),
    })
  }
  return answers
}
