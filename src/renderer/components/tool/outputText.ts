import { stripAnsi } from '../../chat/stripAnsi'

/**
 * What a command printed, as a terminal would have left it on screen: no
 * colour or cursor codes, and of a line redrawn in place («10%\r20%\r30%»)
 * only its last state. Line by line, so a megabyte with no `\r` costs one scan.
 */
export function outputText(raw: string): string {
  const text = stripAnsi(raw)
  if (!text.includes('\r')) return text
  return text
    .split('\n')
    .map((line) => {
      const kept = line.replace(/\r+$/, '')
      const at = kept.lastIndexOf('\r')
      return at === -1 ? kept : kept.slice(at + 1)
    })
    .join('\n')
}
