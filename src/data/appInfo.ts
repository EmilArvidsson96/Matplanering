/** App version and recent changes, baked in at build time from git (readAppInfo in vite.config.ts). */

export interface ChangeEntry {
  /** Short commit hash on master */
  sha: string
  /** When it landed on master (ISO 8601) */
  date: string
  /** What changed, as its users would say it (changeNotes.json), else the PR title or commit subject */
  title: string
  /** Why it is better: "Bättre för att …" */
  why?: string
  pr?: number
  /** A bug fix rather than something new */
  fix?: boolean
}

export interface AppInfo {
  /** Date of the built commit, e.g. "2026.12.2" */
  version: string
  /** Short hash of the built commit ('' when built without git) */
  commit: string
  builtAt: string
  /** https://github.com/owner/repo, for PR links ('' when unknown) */
  repoUrl: string
  /** Newest first */
  changes: ChangeEntry[]
}

declare const __APP_INFO__: AppInfo | undefined

export const APP_INFO: AppInfo = typeof __APP_INFO__ !== 'undefined'
  ? __APP_INFO__
  : { version: 'okänd', commit: '', builtAt: new Date().toISOString(), repoUrl: '', changes: [] }

/** How far back "Nytt i appen" looks, and how the UI says it. */
export const RECENT_DAYS = 14
export const RECENT_LABEL = 'de senaste två veckorna'

/** "2026.12.2 (15dfa84)" — for bug reports and tooltips. */
export const FULL_VERSION = APP_INFO.commit ? `${APP_INFO.version} (${APP_INFO.commit})` : APP_INFO.version

export function prUrl(pr: number): string | null {
  return APP_INFO.repoUrl ? `${APP_INFO.repoUrl}/pull/${pr}` : null
}
