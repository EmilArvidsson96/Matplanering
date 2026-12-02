/**
 * Shares the product index between devices through matplanering-data, one
 * file per store: products/mathem.json, products/willys.json and
 * products/ica-<store>.json.
 *
 * The local index (localStorage) is still what the app reads, so nothing
 * waits for GitHub. At start each file is read in the background and merged
 * in: the newest answer per product wins, and new prices reach the rows like
 * any other refresh. A file is saved only when this device has products or
 * searches it lacks or has different, at most every 10 minutes, and the file
 * is read and merged again right before saving so another device's newer
 * prices aren't overwritten.
 */
import { getFile, saveFile } from '../api/github'
import { onIndex, type IndexData, type IndexedProduct, type ProductIndex } from '../api/productIndex'

const SAVE_EVERY = 10 * 60_000
/** Let a matching job finish before the first save. */
const FIRST_SAVE_DELAY = 30_000
const MAX_PRODUCTS = 1500
const MAX_QUERIES = 400
/** GitHub's contents API (api/github.ts) only returns files up to 1 MB. */
const MAX_BYTES = 900_000

type Data = IndexData<IndexedProduct>

interface SharedFile {
  name: string
  path: string
  index: ProductIndex<IndexedProduct>
  sha?: string
  /** What the file held when last read or saved. */
  remote: Data
  lastSave: number
  timer?: ReturnType<typeof setTimeout>
}

const empty = (): Data => ({ products: {}, queries: {} })
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

let started = false

/** Start sharing every product index (call once, after login). */
export function startProductSync() {
  if (started) return
  started = true
  onIndex((name, index) => { void follow(name, index) })
}

async function follow(name: string, index: ProductIndex<IndexedProduct>) {
  const f: SharedFile = { name, path: `products/${name}.json`, index, remote: empty(), lastSave: 0 }
  try {
    await pull(f)
  } catch (e) {
    // No token, offline or a broken file: this device keeps its own index.
    console.warn(`Produktindex: kunde inte läsa ${f.path}`, e)
    return
  }
  index.watch(() => schedule(f))
  if (differs(f.remote, shared(f).data)) schedule(f)
}

/** Read the file and merge it into the local index. */
async function pull(f: SharedFile) {
  const file = await getFile(f.path)
  if (!file) { f.sha = undefined; f.remote = empty(); return }
  const remote = JSON.parse(file.content) as Data
  f.sha = file.sha
  f.remote = remote?.products && remote.queries ? remote : empty()
  f.index.merge(f.remote)
}

/** The newest part of the local index that fits in the file. */
function shared(f: SharedFile): { data: Data; json: string } {
  let max = MAX_PRODUCTS
  for (;;) {
    const data = f.index.exportData(max, MAX_QUERIES)
    const json = JSON.stringify(data)
    if (max <= 100 || new TextEncoder().encode(json).length <= MAX_BYTES) return { data, json }
    max = Math.floor(max * 0.75)
  }
}

/** This device has products or searches the file lacks or has different (timestamps alone don't count). */
function differs(remote: Data, mine: Data): boolean {
  for (const [key, v] of Object.entries(mine.products)) {
    const r = remote.products[key]
    if (!r || !same(r.p, v.p)) return true
  }
  for (const [key, v] of Object.entries(mine.queries)) {
    const r = remote.queries[key]
    if (!r || !same(r.ids, v.ids)) return true
  }
  return false
}

function schedule(f: SharedFile) {
  if (f.timer) return
  const wait = Math.max(FIRST_SAVE_DELAY, f.lastSave + SAVE_EVERY - Date.now())
  f.timer = setTimeout(() => {
    f.timer = undefined
    void push(f)
  }, wait)
}

async function push(f: SharedFile) {
  try {
    // Another device may have saved meanwhile: take its newer answers first.
    await pull(f)
    const { data, json } = shared(f)
    if (!differs(f.remote, data)) return
    f.sha = await saveFile(f.path, json, f.sha, `Produktindex ${f.name}`)
    f.remote = data
    f.lastSave = Date.now()
  } catch (e) {
    console.warn(`Produktindex: kunde inte spara ${f.path}`, e)
    f.lastSave = Date.now()
    schedule(f)
  }
}
