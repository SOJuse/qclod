/**
 * Lines the CLI writes into the conversation as if the person had typed them.
 *
 * Esc writes «[Request interrupted by user]» (and «… for tool use]» when a tool
 * was running) as a user message, and the stream hands it out like anything
 * typed — no origin, no synthetic mark (live capture, CLI 2.1.317): with Remote
 * Control on it became a bubble «с телефона», and a plain one otherwise, and
 * so a line of the input's history. It is the CLI's marker, never the
 * person's words: no bubble, no history line, no template. The pattern is the
 * CLI's own (claude.exe 2.1.319: `\[Request interrupted by user[^\]]*\]`),
 * anchored on the whole text, so a message that only quotes it stays the person's.
 */
const INTERRUPT_MARKER = /^\[Request interrupted by user[^\]\n]*\]$/

/** True when the text, trimmed, is one of the CLI's own markers and nothing else. */
export function isServiceText(text: string): boolean {
  return INTERRUPT_MARKER.test(text.trim())
}

/**
 * A slash command as the text of a user message: «/compact», «/model haiku».
 * A replay that is not Qclod's own and reads like this was a command run on
 * the CLI's side, not a message to show as typed on the phone. A path
 * («/home/me/file») is not one: the name must be followed by a space or the end.
 */
export function isSlashCommandText(text: string): boolean {
  return /^\/[A-Za-z][\w:.-]*(?:\s|$)/.test(text.trim())
}
