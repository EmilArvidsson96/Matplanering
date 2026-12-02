import { format } from 'date-fns'
import { sv } from 'date-fns/locale'
import { ChevronRight, Sparkles, X } from 'lucide-react'
import { APP_INFO, FULL_VERSION, RECENT_LABEL } from '../../data/appInfo'
import { useRecentChanges, useWhatsNewStore } from '../../store/whatsNewStore'

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Small green dot: there are changes this device has not seen. */
export function NewDot({ className = '' }: { className?: string }) {
  return <span aria-hidden className={`w-2 h-2 rounded-full bg-brand-500 ${className}`} />
}

/**
 * The prompt: "Nytt i appen – 3 nya ändringar de senaste två veckorna".
 * Shown only while something from the last two weeks is unseen on this device;
 * opening the list or ✕ makes it go away until the next change ships.
 */
export function WhatsNewPrompt({ compact = false }: { compact?: boolean }) {
  const { unseen } = useRecentChanges()
  const openChangelog = useWhatsNewStore(s => s.openChangelog)
  const markSeen = useWhatsNewStore(s => s.markSeen)
  if (unseen.length === 0) return null

  const summary = `${count(unseen.length, 'ny ändring', 'nya ändringar')} ${RECENT_LABEL}`

  if (compact) {
    return (
      <div className="rounded-2xl bg-mint text-mint-ink p-3 motion-safe:animate-fade-up">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 shrink-0" />
          <span className="flex-1 text-sm font-semibold">Nytt i appen</span>
          <button
            onClick={markSeen}
            aria-label="Dölj"
            className="w-7 h-7 -my-1 -mr-1 rounded-full flex items-center justify-center text-mint-ink/60 hover:text-mint-ink hover:bg-white/50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="text-xs leading-snug text-mint-ink/80 mt-1">{summary}</p>
        <button onClick={openChangelog} className="mt-2 text-sm font-semibold flex items-center gap-0.5 hover:underline underline-offset-2">
          Visa <ChevronRight className="w-4 h-4" />
        </button>
      </div>
    )
  }

  const preview = unseen.slice(0, 3)
  return (
    <div className="rounded-3xl bg-mint text-mint-ink p-4 motion-safe:animate-fade-up">
      <div className="flex items-start gap-3">
        <span className="w-10 h-10 rounded-full bg-white/70 flex items-center justify-center shrink-0">
          <Sparkles className="w-5 h-5" />
        </span>
        <div className="flex-1 min-w-0">
          <p className="font-display font-bold text-[17px] leading-tight">Nytt i appen</p>
          <p className="text-sm text-mint-ink/80 mt-0.5">{summary}</p>
        </div>
        <button
          onClick={markSeen}
          aria-label="Dölj"
          className="w-9 h-9 -mt-1 -mr-1 rounded-full flex items-center justify-center text-mint-ink/60 hover:text-mint-ink hover:bg-white/50 shrink-0"
        >
          <X className="w-5 h-5" />
        </button>
      </div>
      <ul className="mt-3 space-y-1 text-sm">
        {preview.map(c => (
          <li key={c.sha} className="flex gap-2 min-w-0">
            <span aria-hidden className="text-mint-ink/50">•</span>
            <span className="truncate">{c.title}</span>
          </li>
        ))}
        {unseen.length > preview.length && (
          <li className="pl-4 text-mint-ink/70">och {unseen.length - preview.length} till</li>
        )}
      </ul>
      <button
        onClick={openChangelog}
        className="mt-3 h-11 w-full rounded-full bg-mint-ink text-white text-sm font-semibold motion-safe:active:scale-[0.98] transition"
      >
        Visa nyheterna
      </button>
    </div>
  )
}

/** Quiet "Version 2026.12.2" that opens the changelog (bottom of the sidebar and the Mer page). */
export function VersionLine({ className = '' }: { className?: string }) {
  const { unseen } = useRecentChanges()
  const openChangelog = useWhatsNewStore(s => s.openChangelog)
  return (
    <button
      onClick={openChangelog}
      title={`Version ${FULL_VERSION} – visa vad som är nytt`}
      className={`text-xs text-ink-faint hover:text-ink-muted flex items-center gap-1.5 ${className}`}
    >
      Version {APP_INFO.version}
      {unseen.length > 0 && <NewDot />}
    </button>
  )
}

/** Version row for Inställningar → Om appen. */
export function AboutVersion() {
  const { recent, unseen } = useRecentChanges()
  const openChangelog = useWhatsNewStore(s => s.openChangelog)
  const built = format(new Date(APP_INFO.builtAt), 'd MMM yyyy', { locale: sv })

  return (
    <button
      onClick={openChangelog}
      className="group w-full py-1 flex items-center gap-3 text-left"
    >
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-ink">Version {APP_INFO.version}</p>
        <p className="text-xs text-ink-faint">
          {APP_INFO.commit && `${APP_INFO.commit} · `}byggd {built}
        </p>
        <p className={`text-xs mt-1 flex items-center gap-1.5 ${unseen.length ? 'text-brand-700 font-semibold' : 'text-ink-muted'}`}>
          {unseen.length > 0 && <NewDot />}
          {recent.length === 0
            ? `Inga ändringar ${RECENT_LABEL}`
            : unseen.length > 0
              ? `${count(unseen.length, 'ny ändring', 'nya ändringar')} ${RECENT_LABEL}`
              : `${count(recent.length, 'ändring', 'ändringar')} ${RECENT_LABEL}`}
        </p>
      </div>
      <span className="h-10 pl-4 pr-3 rounded-full border border-line text-sm font-semibold text-ink-soft group-hover:bg-canvas flex items-center gap-0.5 shrink-0">
        Nytt i appen <ChevronRight className="w-4 h-4" />
      </span>
    </button>
  )
}
