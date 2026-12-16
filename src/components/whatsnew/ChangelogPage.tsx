import { useEffect, useState } from 'react'
import { format, isToday, isYesterday, isThisYear } from 'date-fns'
import { sv } from 'date-fns/locale'
import SubPage from '../common/SubPage'
import { APP_INFO, RECENT_LABEL, prUrl, type ChangeEntry } from '../../data/appInfo'
import { isUnseen, useRecentChanges, useWhatsNewStore } from '../../store/whatsNewStore'

function dayLabel(d: Date): string {
  if (isToday(d)) return 'I dag'
  if (isYesterday(d)) return 'I går'
  const label = format(d, isThisYear(d) ? 'EEEE d MMMM' : 'EEEE d MMMM yyyy', { locale: sv })
  return label[0].toUpperCase() + label.slice(1)
}

/** Consecutive entries on the same calendar day, in list order (newest first). */
function groupByDay(entries: ChangeEntry[]): { key: string; label: string; entries: ChangeEntry[] }[] {
  const groups: { key: string; label: string; entries: ChangeEntry[] }[] = []
  for (const entry of entries) {
    const d = new Date(entry.date)
    const key = format(d, 'yyyy-MM-dd')
    const last = groups[groups.length - 1]
    if (last?.key === key) last.entries.push(entry)
    else groups.push({ key, label: dayLabel(d), entries: [entry] })
  }
  return groups
}

function ChangeList({ entries, seenBefore }: { entries: ChangeEntry[]; seenBefore: string | null | undefined }) {
  return (
    <div className="space-y-4">
      {groupByDay(entries).map(group => (
        <div key={group.key}>
          <p className="text-[13px] font-semibold text-ink-muted mb-1.5 px-1">{group.label}</p>
          <ul className="card divide-y divide-line-soft">
            {group.entries.map(entry => {
              const isNew = seenBefore !== undefined && isUnseen(entry.date, seenBefore)
              const href = entry.pr ? prUrl(entry.pr) : null
              return (
                <li key={entry.sha} className="px-4 py-3 flex gap-3">
                  <span
                    aria-hidden
                    className={`mt-[7px] w-2 h-2 rounded-full shrink-0 ${isNew ? 'bg-brand-500' : 'bg-line'}`}
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-[15px] leading-snug text-ink break-words">{entry.title}</p>
                    {entry.why && <p className="mt-0.5 text-sm leading-snug text-ink-muted break-words">{entry.why}</p>}
                    {(isNew || entry.fix || entry.pr) && (
                      <p className="mt-1 flex flex-wrap gap-x-2.5 text-xs text-ink-faint">
                        {isNew && <span className="font-semibold text-brand-700">Ny</span>}
                        {entry.fix && <span>Buggfix</span>}
                        {entry.pr && (href
                          ? <a href={href} target="_blank" rel="noreferrer" className="hover:text-ink-muted hover:underline">#{entry.pr}</a>
                          : <span>#{entry.pr}</span>)}
                      </p>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </div>
  )
}

/** "Nytt i appen": what has changed lately, newest first. Opening it counts as seen. */
export default function ChangelogPage() {
  const closeChangelog = useWhatsNewStore(s => s.closeChangelog)
  const markSeen = useWhatsNewStore(s => s.markSeen)
  // What was new when the page opened: the "Ny" marks stay while reading.
  const [seenBefore] = useState(() => useWhatsNewStore.getState().seenAt)
  const { recent } = useRecentChanges()
  const older = APP_INFO.changes.filter(c => !recent.includes(c))

  useEffect(() => { markSeen() }, [markSeen])

  const built = format(new Date(APP_INFO.builtAt), 'd MMM yyyy', { locale: sv })

  return (
    <SubPage title="Nytt i appen" subtitle={`Version ${APP_INFO.version}`} onClose={closeChangelog}>
      <div className="space-y-7">
        <section>
          <h3 className="eyebrow mb-3 px-1">{RECENT_LABEL[0].toUpperCase() + RECENT_LABEL.slice(1)}</h3>
          {recent.length > 0
            ? <ChangeList entries={recent} seenBefore={seenBefore} />
            : <p className="card px-4 py-4 text-sm text-ink-muted">Inga ändringar {RECENT_LABEL}.</p>}
        </section>

        {older.length > 0 && (
          <section>
            <h3 className="eyebrow mb-3 px-1">Tidigare</h3>
            <ChangeList entries={older} seenBefore={undefined} />
          </section>
        )}

        <p className="text-xs text-ink-faint text-center pb-2">
          Version {APP_INFO.version}{APP_INFO.commit && ` · ${APP_INFO.commit}`} · byggd {built}
        </p>
      </div>
    </SubPage>
  )
}
