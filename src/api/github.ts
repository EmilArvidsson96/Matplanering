/** GitHub data API — goes through a Cloudflare Worker (cloudflare/github-proxy/),
 *  which holds the GitHub token as a secret and proxies GET/PUT to the Contents
 *  API on the private matplanering-data repo. No token ships to the client. */

const PROXY_ENDPOINT = 'https://matplanering-github.emil-arvidsson.workers.dev'

async function call(method: string, path: string, body?: unknown) {
  return fetch(`${PROXY_ENDPOINT}/contents/${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
}

export interface GHFile {
  content: string
  sha: string
}

export async function getFile(path: string): Promise<GHFile | null> {
  const res = await call('GET', path)
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`GET ${path} failed: ${res.status}`)
  const data = await res.json()
  const content = decodeURIComponent(
    escape(atob(data.content.replace(/\n/g, '')))
  )
  return { content, sha: data.sha as string }
}

export async function saveFile(
  path: string,
  content: string,
  sha: string | undefined,
  message: string,
): Promise<string> {
  const encoded = btoa(unescape(encodeURIComponent(content)))
  const bodyObj: Record<string, unknown> = { message, content: encoded }
  if (sha) bodyObj.sha = sha

  let res = await call('PUT', path, bodyObj)

  // 409 or 422 = SHA mismatch. Fetch current SHA and retry once.
  if (res.status === 409 || res.status === 422) {
    const head = await call('GET', path)
    if (head.ok) {
      const headData = await head.json()
      bodyObj.sha = headData.sha as string
      res = await call('PUT', path, bodyObj)
    }
  }

  if (!res.ok) {
    let detail = res.status.toString()
    try { detail += ' — ' + ((await res.json() as Record<string, unknown>).message ?? '') } catch { /* ignore */ }
    throw new Error(`PUT ${path} failed: ${detail}`)
  }
  const data = await res.json()
  return (data as { content: { sha: string } }).content.sha
}
