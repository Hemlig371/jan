// Reasoning models wrap their chain-of-thought in a tag we strip out: <think>,
// <thought> (Gemma), <thinking>, <reasoning>, plus namespaced variants like
// <mm:think> (MiniMax). Matches an optional `ns:` prefix + a known keyword and
// tolerates attributes on the opening tag. `\1` binds the close tag to the open.
export const REASONING_TAG = '(?:[a-zA-Z][a-zA-Z0-9]*:)?(?:think|thinking|thought|reasoning)'
export const openReasoningTagRe = () => new RegExp(`<(${REASONING_TAG})(?:\\s[^>]*)?>`, 'i')
export const completedReasoningTagRe = () =>
  new RegExp(`<(${REASONING_TAG})(?:\\s[^>]*)?>([\\s\\S]*?)</\\1>`, 'i')
