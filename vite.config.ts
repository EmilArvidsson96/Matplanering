import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { handleIca } from './cloudflare/recipe-proxy/worker.js'

// ─── App version + "Nytt i appen", read from git at build time ──────────────
// The version is the date of the commit being built (2026.12.2) plus its short
// hash. The changelog is what landed on master: PR titles from merge commits and
// commits pushed straight to master. Changes that only touch files the app never
// ships (design prototype, docs, CI) are left out, as are ci:/chore:/… titles.
// The deploy job checks out full history for this; without git (or history)
// the app just shows package.json's version.
// Shape must match AppInfo in src/data/appInfo.ts.

const MAX_CHANGES = 40
const SKIP_TYPES = new Set(['ci', 'chore', 'build', 'test', 'docs'])
/** Files that never reach the app: a change touching only these is not news to its users. */
const NON_APP_PATH = /^(design|docs|\.github|\.claude)\/|^\.gitignore$|\.md$/
const PREFIX_TYPES = new Set([...SKIP_TYPES, 'feat', 'feature', 'fix', 'refactor', 'perf', 'style', 'ux', 'design', 'redesign'])

function git(...args: string[]): string {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

/** One first-parent commit → a changelog line, or null when it is not worth showing. */
function toChange(sha: string, date: string, subject: string, body: string, files: string[]) {
  // No file list (old git, missing history): keep it rather than guess.
  if (files.length > 0 && files.every(f => NON_APP_PATH.test(f))) return null
  let title = subject
  let pr: number | undefined
  const merge = subject.match(/^Merge pull request #(\d+) from /)
  if (merge) {
    pr = Number(merge[1])
    title = body.split('\n').map(l => l.trim()).find(Boolean) ?? ''
  } else if (/^Merge\b/.test(subject)) {
    return null // branch syncs: "Merge remote-tracking branch …", "Merge master into …"
  }
  const squashed = title.match(/\s*\(#(\d+)\)$/)
  if (squashed) {
    pr ??= Number(squashed[1])
    title = title.slice(0, squashed.index)
  }
  const prefix = title.match(/^([a-z]+)(\([^)]*\))?!?:\s*/i)
  const type = prefix?.[1].toLowerCase()
  if (type && SKIP_TYPES.has(type)) return null
  if (prefix && type && PREFIX_TYPES.has(type)) title = title.slice(prefix[0].length)
  title = title.trim()
  if (!title) return null
  const fix = type === 'fix' || /^fix(es|ed)?\b/i.test(title)
  return { sha, date, title: title[0].toUpperCase() + title.slice(1), ...(pr ? { pr } : {}), ...(fix ? { fix } : {}) }
}

function readAppInfo() {
  const [commit = '', commitDate = ''] = git('log', '-1', '--format=%h%x1f%cI').split('\x1f')
  const pkgVersion: string = JSON.parse(readFileSync('package.json', 'utf8')).version
  // Each record: hash, date, subject, body, then the files it changed (merges
  // compared with the previous master, so a PR's whole diff).
  const changes = git(
    'log', '--first-parent', '--diff-merges=first-parent', '--name-only', '-n', '150',
    '--format=%x1e%h%x1f%cI%x1f%s%x1f%b%x1f', 'HEAD',
  )
    .split('\x1e')
    .map(record => record.trim())
    .filter(Boolean)
    .map(record => {
      const [sha, date, subject, body = '', fileList = ''] = record.split('\x1f')
      const files = fileList.split('\n').map(f => f.trim()).filter(Boolean)
      return toChange(sha, date, subject, body, files)
    })
    .filter(<T,>(c: T | null): c is T => c !== null)
    .slice(0, MAX_CHANGES)
  const remote = git('remote', 'get-url', 'origin').match(/github\.com[:/](.+?)(\.git)?$/)
  return {
    // "2026-12-02T20:08:06+01:00" → "2026.12.2" (the committer's own calendar date)
    version: commitDate ? commitDate.slice(0, 10).split('-').map(Number).join('.') : pkgVersion,
    commit,
    builtAt: new Date().toISOString(),
    repoUrl: remote ? `https://github.com/${remote[1]}` : '',
    changes,
  }
}

/** Dev stand-in for the Worker's /ica/* routes (same code, see worker.js). */
function icaDevProxy(): Plugin {
  return {
    name: 'ica-dev-proxy',
    configureServer(server) {
      server.middlewares.use('/ica-api', async (req, res) => {
        const url = new URL('http://localhost/ica' + (req.url ?? ''))
        const { status, body } = await handleIca(url)
        res.statusCode = status
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.end(JSON.stringify(body))
      })
    },
  }
}

/** Dev stand-in for the recipe-proxy Worker (which only allows the prod origin). */
function devFetchProxy(): Plugin {
  return {
    name: 'dev-fetch-proxy',
    configureServer(server) {
      server.middlewares.use('/__proxy', async (req, res) => {
        const target = new URL(req.url ?? '', 'http://x').searchParams.get('url')
        if (!target || !/^https:\/\//.test(target)) {
          res.statusCode = 400
          res.end('Missing or non-https url')
          return
        }
        try {
          const upstream = await fetch(target, {
            headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MatplaneringRecipeFetcher/1.0)' },
            redirect: 'follow',
          })
          res.statusCode = upstream.status
          res.setHeader('content-type', upstream.headers.get('content-type') || 'text/plain')
          res.end(Buffer.from(await upstream.arrayBuffer()))
        } catch (e) {
          res.statusCode = 502
          res.end(String(e))
        }
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), icaDevProxy(), devFetchProxy()],
  base: '/Matplanering/',
  define: {
    __APP_INFO__: JSON.stringify(readAppInfo()),
  },
  server: {
    // Mathem's search API sends no CORS headers; prod goes through the recipe-proxy Worker.
    proxy: {
      '/mathem-api': {
        target: 'https://www.mathem.se',
        changeOrigin: true,
        rewrite: path => path.replace(/^\/mathem-api/, ''),
      },
      // Willys refuses requests carrying another site's Origin, so drop it.
      '/willys-api': {
        target: 'https://www.willys.se',
        changeOrigin: true,
        rewrite: path => path.replace(/^\/willys-api/, ''),
        configure: proxy => proxy.on('proxyReq', req => { req.removeHeader('origin'); req.removeHeader('referer') }),
      },
    },
  },
})
