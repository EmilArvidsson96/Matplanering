import { format, isToday } from 'date-fns'
import { sv } from 'date-fns/locale'
import type { SaveStatus, SaveError } from '../../hooks/useAutoSave'

interface Props {
  status: SaveStatus
  savedAt: Date | null
  error: SaveError
  onRetry: () => void
}

/** "10:42:07,3", with the day in front when it wasn't today. */
function formatSavedAt(at: Date): string {
  return format(at, isToday(at) ? 'HH:mm:ss,S' : 'd MMM HH:mm:ss,S', { locale: sv })
}

export default function SaveIndicator({ status, savedAt, error, onRetry }: Props) {
  if (status === 'idle') return null

  if (status === 'error') {
    return (
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-red-700 font-medium">Sparfel</span>
          <button
            onClick={onRetry}
            className="text-xs text-red-700 hover:text-red-600 underline"
          >
            Försök igen
          </button>
        </div>
        {error && (
          <span className="text-xs text-red-700 leading-tight break-words max-w-[180px]">
            {error.includes('404')
              ? 'Datarepo saknas – skapa "matplanering-data" på GitHub'
              : error.includes('401') || error.includes('403')
              ? 'Åtkomst nekad – kontrollera GitHub-token'
              : error}
          </span>
        )}
      </div>
    )
  }

  if (status === 'saved' && savedAt) {
    // Focusable, so a tap (mobile) or the keyboard shows the time too.
    return (
      <span tabIndex={0} className="group relative w-fit text-xs text-ink-muted select-none">
        Sparat ✓
        <span
          role="tooltip"
          className="pointer-events-none absolute left-0 bottom-full mb-1.5 z-10 px-2.5 py-1.5 rounded-lg bg-ink text-white tabular-nums whitespace-nowrap opacity-0 transition-opacity group-hover:opacity-100 group-focus:opacity-100"
        >
          Senast sparat {formatSavedAt(savedAt)}
        </span>
      </span>
    )
  }

  return <span className="text-xs text-ink-muted select-none">{status === 'saving' ? 'Sparar…' : 'Sparat ✓'}</span>
}
