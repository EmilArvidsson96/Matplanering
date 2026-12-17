# GitHub data proxy Worker (Cloudflare)

Proxies `getFile()`/`saveFile()` from `src/api/github.ts` to GitHub's Contents
API for the **private** `matplanering-data` repo (`weeks/*.json`,
`library.json`, `settings.json`, `game.json`, `products/*.json`).

Why a Worker: the app is a static site, and reading/writing those files needs
a GitHub token with **Contents: Read and write** on a private repo. A token in
the client bundle (`VITE_*`) is inlined into the shipped JS by Vite and is
readable by anyone who opens dev tools on the public GitHub Pages site — this
used to be exactly how `VITE_GITHUB_TOKEN` was shipped, and it's a much bigger
exposure than a write-only `Issues` token, since it can read and overwrite
every file in the data repo. The token now lives here as a Worker secret
instead, and only ever leaves here as the `Authorization` header on the call
to GitHub. Same setup as `cloudflare/report-worker/`.

## One-time setup (dashboard, no CLI needed)

1. **GitHub token** — fine-grained personal access token:
   https://github.com/settings/personal-access-tokens/new
   - Repository access: **Only select repositories** → `matplanering-data`
   - Permissions: **Contents → Read and write**. Nothing else.
   - Copy the token (`github_pat_…`).
2. **Create the Worker** — https://dash.cloudflare.com → **Workers & Pages** →
   **Create** → **Create Worker** → name it **`matplanering-github`** (the app
   expects `https://matplanering-github.emil-arvidsson.workers.dev`) → **Deploy**.
3. **Edit code** → replace everything with `worker.js` from this folder → **Deploy**.
4. **Settings → Variables and Secrets → Add** → type **Secret**, name
   `GITHUB_TOKEN`, paste the token → **Deploy**.

The endpoint is set as `PROXY_ENDPOINT` in `src/api/github.ts`; change it
there if you name the Worker differently.

## Migrating off the old client-side token

`VITE_GITHUB_TOKEN` is no longer read by the client once this Worker is live.

- Remove the `VITE_GITHUB_TOKEN` secret from the repo's GitHub Actions
  secrets (Settings → Secrets and variables → Actions).
- **Revoke the old token** at
  https://github.com/settings/personal-access-tokens — it shipped in the
  public site's JS bundle for as long as it was in use, so treat it as
  compromised rather than just unused.

## Notes

- `ALLOWED_ORIGIN` is `https://emilarvidsson96.github.io`. Requests from any
  other origin (including `localhost` dev) get 403, so test on the deployed
  site.
- Only `GET`/`PUT` on the exact file paths the app uses are forwarded
  (`ALLOWED_PATH` in `worker.js`) — this is not a general-purpose GitHub API
  proxy, so a leaked Worker URL can't be used to read or write arbitrary paths
  in the data repo.
- Rotate the token by generating a new one, replacing the secret, and
  revoking the old one.
