// Proxies src/api/github.ts's getFile()/saveFile() to GitHub's Contents API on
// the PRIVATE matplanering-data repo, with the GitHub token attached here
// instead of shipped to the client.
//
// The app used to call api.github.com directly with a token baked in via
// Vite's import.meta.env.VITE_GITHUB_TOKEN — but Vite inlines that into the
// shipped JS, so the token (which needs Contents:write on a private repo) was
// readable by anyone who opened dev tools on the public GitHub Pages site.
// This Worker holds the token as a secret instead and forwards only GET/PUT
// on the known data paths, same approach as cloudflare/report-worker/.

const REPO = 'EmilArvidsson96/matplanering-data'
const ALLOWED_ORIGIN = 'https://emilarvidsson96.github.io'
// Base64 content + JSON wrapping adds ~35% on top of GitHub's own 1 MB
// per-file limit on the Contents API.
const MAX_BODY_BYTES = 1_500_000

// Only the paths the app actually reads/writes (see src/hooks/useAutoSave.ts,
// useWeekLoader.ts, src/store/productSync.ts) — not an open proxy to
// arbitrary paths in the data repo.
const ALLOWED_PATH = /^(weeks\/[A-Za-z0-9_-]+\.json|library\.json|settings\.json|game\.json|products\/[A-Za-z0-9_-]+\.json)$/

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: corsHeaders() })
    if (request.method !== 'GET' && request.method !== 'PUT') return json({ error: 'Method not allowed' }, 405)

    // CORS only stops browsers reading the response; this also rejects casual
    // cross-site calls (not a hard security boundary — headers can be spoofed).
    if (request.headers.get('Origin') !== ALLOWED_ORIGIN) return json({ error: 'Forbidden origin' }, 403)

    if (!env.GITHUB_TOKEN) return json({ error: 'Worker saknar GITHUB_TOKEN-secret' }, 500)

    const url = new URL(request.url)
    const path = url.pathname.startsWith('/contents/') ? url.pathname.slice('/contents/'.length) : ''
    if (!path || !ALLOWED_PATH.test(path)) return json({ error: 'Unknown path' }, 404)

    if (request.method === 'PUT' && Number(request.headers.get('Content-Length') ?? '0') > MAX_BODY_BYTES) {
      return json({ error: 'Payload too large' }, 413)
    }

    const init = {
      method: request.method,
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: 'application/vnd.github.v3+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'matplanering-github-proxy',
      },
    }
    if (request.method === 'PUT') init.body = await request.text()

    const ghRes = await fetch(`https://api.github.com/repos/${REPO}/contents/${path}`, init)
    const body = await ghRes.text()
    return new Response(body, {
      status: ghRes.status,
      headers: { 'Content-Type': 'application/json', ...corsHeaders() },
    })
  },
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders() },
  })
}
