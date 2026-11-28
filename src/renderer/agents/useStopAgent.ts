import { useEffect, useState } from 'react'
import type { SubagentStopResult } from '../../shared/types'

/** Why «Остановить» did not stop it. 'stopping' and 'not-running' need no words: the card follows. */
export const STOP_REFUSAL: Partial<Record<SubagentStopResult, string>> = {
  failed: 'Не удалось остановить',
  unsupported: 'Этот Claude Code не умеет останавливать такого агента',
  'not-started': 'Агент ещё запускается — подождите секунду'
}

/**
 * «Остановить» for one subagent card, in the agent's ribbon and on the board
 * alike: «Останавливаю…» lasts until the card itself stops running (or
 * another card is shown); a refusal is said in words and the button is ready
 * again.
 */
export function useStopAgent(
  tabId: string,
  cardId: string,
  running: boolean
): { stopping: boolean; error: string | null; stop: () => Promise<void> } {
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setStopping(false)
    setError(null)
  }, [cardId, running])

  async function stop(): Promise<void> {
    if (stopping) return
    setStopping(true)
    setError(null)
    let result: SubagentStopResult
    try {
      result = await window.qclod.stopSubagent(tabId, cardId)
    } catch {
      result = 'failed'
    }
    // 'stopping': the CLI's frame will end the card; 'not-running': the card is about to follow.
    const refusal = STOP_REFUSAL[result]
    if (refusal) {
      setStopping(false)
      setError(refusal)
    }
  }

  return { stopping, error, stop }
}
