import { useEffect, useRef, useState } from 'react'
import './CopyButton.css'

/** How long «Скопировано» stays up. */
export const COPIED_MS = 1500

/**
 * «Скопировать»: puts exactly `text` on the clipboard and says so for a
 * moment. Both captions are always laid out, one over the other, so the
 * button never changes size and nothing around it moves.
 */
export function CopyButton({
  text,
  label,
  className,
  testId
}: {
  text: string
  /** The accessible name, e.g. «Скопировать ответ». */
  label: string
  className?: string
  testId?: string
}): JSX.Element {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  return (
    <button
      type="button"
      className={`copy-btn${copied ? ' is-copied' : ''}${className ? ` ${className}` : ''}`}
      data-testid={testId}
      aria-label={copied ? 'Скопировано' : label}
      title={label}
      onClick={() => {
        void navigator.clipboard
          .writeText(text)
          .then(() => {
            setCopied(true)
            clearTimeout(timer.current)
            timer.current = setTimeout(() => setCopied(false), COPIED_MS)
          })
          .catch(() => undefined)
      }}
    >
      <span className="copy-btn-idle" aria-hidden="true">
        Скопировать
      </span>
      <span className="copy-btn-done" aria-hidden="true">
        Скопировано
      </span>
    </button>
  )
}
