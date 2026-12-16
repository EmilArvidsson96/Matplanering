import { useRef, useState } from 'react'
import { ClipboardPaste, Loader2 } from 'lucide-react'
import { parseRecipeText, type RecipeFetchResult } from '../../utils/recipeFetcher'

/**
 * Paste a recipe: copied from a page the app may not fetch (ICA), from a
 * book or a message. Reading starts as soon as something is pasted; the
 * clipboard's markup is used when it has it (lists and headings survive a
 * copy), otherwise the text.
 */
export default function RecipePasteBox({ url, onParsed, hint, autoFocus, bg = 'bg-white' }: {
  /** The recipe's link, if any: rules learned for that site apply to the pasted markup too. */
  url?: string
  onParsed: (r: RecipeFetchResult) => void
  hint?: string
  autoFocus?: boolean
  /** Field background (white on the canvas, canvas on a white card). */
  bg?: string
}) {
  const [text, setText] = useState('')
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle')
  const [error, setError] = useState('')
  const html = useRef<string | undefined>(undefined)
  const pasting = useRef(false)

  async function read(t = text) {
    if (!t.trim()) return
    setState('loading')
    setError('')
    try {
      const r = await parseRecipeText(t, html.current, url?.trim() || undefined)
      setState('idle')
      setText('')
      html.current = undefined
      onParsed(r)
    } catch (e) {
      setState('error')
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="space-y-2">
      {hint && <p className="text-sm text-ink-soft">{hint}</p>}
      <textarea
        aria-label="Inklistrat recept"
        autoFocus={autoFocus}
        value={text}
        rows={5}
        onPaste={e => {
          html.current = e.clipboardData.getData('text/html') || undefined
          pasting.current = true
          const pasted = e.clipboardData.getData('text/plain')
          // Read what was pasted right away (into an empty box: the paste is the whole recipe).
          if (!text.trim() && pasted.trim()) setTimeout(() => read(pasted), 0)
        }}
        onChange={e => {
          // Typed changes: the copied markup no longer matches the text.
          if (!pasting.current) html.current = undefined
          pasting.current = false
          setText(e.target.value)
          if (state === 'error') setState('idle')
        }}
        placeholder="Klistra in receptet här. Hela sidan går bra: appen plockar ut ingredienser och steg."
        className={`w-full rounded-3xl ${bg} px-4 py-3 text-base text-ink placeholder:text-ink-faint resize-y focus:outline-none focus:ring-2 focus:ring-brand-300`}
      />
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => read()}
          disabled={!text.trim() || state === 'loading'}
          className="h-10 px-4 rounded-full bg-mint text-mint-ink font-semibold text-sm disabled:opacity-40 inline-flex items-center gap-2"
        >
          {state === 'loading' ? <Loader2 className="w-4 h-4 animate-spin" /> : <ClipboardPaste className="w-4 h-4" />}
          {state === 'loading' ? 'Läser receptet…' : 'Läs in receptet'}
        </button>
      </div>
      {state === 'error' && <p role="alert" className="text-sm text-red-700 whitespace-pre-line">{error}</p>}
    </div>
  )
}
