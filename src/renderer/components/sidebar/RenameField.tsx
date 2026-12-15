import { useEffect, useRef } from 'react'
import { MAX_TITLE } from '../../../shared/chatTitle'

interface Props {
  /** The title as it is now: the field opens with it, all selected. */
  initial: string
  /** What is being named — the field's accessible name. */
  label: string
  testId: string
  /** Enter, or the focus leaving the field: what was typed, as typed. */
  onCommit: (title: string) => void
  /** Esc: the title stays as it was. */
  onCancel: () => void
}

/**
 * A row's title being typed over, in the row itself. Enter saves, Esc leaves
 * the title alone, and a field that loses the focus saves too. Its keys and
 * clicks are its own: the row under it neither opens nor drags.
 */
export function RenameField({ initial, label, testId, onCommit, onCancel }: Props): JSX.Element {
  const field = useRef<HTMLInputElement | null>(null)
  /** Said once: Enter is followed by the blur of the field going away. */
  const done = useRef(false)

  useEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [])

  const finish = (save: boolean): void => {
    if (done.current) return
    done.current = true
    if (save) onCommit(field.current?.value ?? initial)
    else onCancel()
  }

  return (
    <input
      ref={field}
      type="text"
      className="sidebar-rename"
      data-testid={testId}
      aria-label={label}
      title={label}
      defaultValue={initial}
      maxLength={MAX_TITLE}
      spellCheck={false}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          finish(true)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          finish(false)
        }
      }}
      onBlur={() => finish(true)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    />
  )
}
