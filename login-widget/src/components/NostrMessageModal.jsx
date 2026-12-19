/**
 * Message Me on Nostr, from /feedback (docs/feedback.md): the member writes
 * Reed one private message, sent as NIP-17 by lib/nip17.js.
 *
 * The host (index.jsx) passes two closures and nothing else: `inspect()`,
 * which reads where to deliver, and `send(text, addRelays, inspected)`, which
 * builds and publishes. The recipient is fixed inside lib/nip17.js; this
 * window cannot address anyone else.
 *
 * A member with no relays for private messages (their kind 10050, confirmed
 * absent on every relay asked) is told that Reed cannot reply to them on
 * Nostr and offered a short list to add, with exactly what would be
 * published shown before they choose. A member whose list exists, or could
 * not be checked, is never offered one: nothing is published over a list
 * that exists or might.
 *
 * Close is ✕ only once something is typed, as on the bug report.
 */
import { useEffect, useMemo, useState } from 'react'
import { lockBodyScroll, unlockBodyScroll } from '../lib/scrollLock.js'
import { MESSAGE_MAX, SUGGESTED_DM_RELAYS, KIND_DM_RELAYS } from '../lib/nip17.js'

const btnPrimary = 'px-4 py-2 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] text-white text-sm font-semibold transition-colors disabled:opacity-40'
const btnQuiet = 'px-4 py-2 rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-field,#ffffff)] hover:bg-[var(--modal-inset,#e6f1f9)] text-sm text-[var(--ink,#0f2733)] transition-colors disabled:opacity-40'

const REED_NOTE = {
  '10002': 'I have no relays listed for private messages right now, so this goes to my general relays.',
  known: 'I could not read my relay lists just now, so this goes to the relays I last listed for private messages.',
}

export default function NostrMessageModal({ inspect, send, onClose }) {
  const [phase, setPhase] = useState('checking')   // 'checking' | 'ready' | 'sending' | 'done'
  const [inspected, setInspected] = useState(null)
  const [checkError, setCheckError] = useState('')
  const [text, setText] = useState('')
  const [picks, setPicks] = useState(() => new Set(SUGGESTED_DM_RELAYS.filter((r) => r.checked).map((r) => r.url)))
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const sending = phase === 'sending'
  const state = inspected?.mine?.state || 'unknown'
  const chosen = useMemo(() => SUGGESTED_DM_RELAYS.map((r) => r.url).filter((u) => picks.has(u)), [picks])
  const preview = useMemo(() => JSON.stringify({ kind: KIND_DM_RELAYS, tags: chosen.map((u) => ['relay', u]), content: '' }, null, 1), [chosen])

  useEffect(() => {
    lockBodyScroll()
    return () => unlockBodyScroll()
  }, [])

  useEffect(() => {
    let live = true
    inspect()
      .then((r) => { if (live) { setInspected(r); setPhase('ready') } })
      .catch((e) => { if (live) { setCheckError(e?.message || 'Could not reach the relays.'); setPhase('ready') } })
    return () => { live = false }
  }, [inspect])

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      if (!text.trim() && !sending) onClose?.()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [text, sending, onClose])

  async function go(addRelays) {
    if (sending || !inspected) return
    if (!text.trim()) { setError('Write a message first.'); return }
    setError('')
    setPhase('sending')
    try {
      setResult(await send(text, addRelays, inspected))
      setPhase('done')
    } catch (e) {
      setPhase('ready')
      setError(e?.message || 'Could not send. Try again in a moment.')
    }
  }

  function toggle(url) {
    setPicks((prev) => {
      const next = new Set(prev)
      next.has(url) ? next.delete(url) : next.add(url)
      return next
    })
  }

  return (
    <>
      <div className="fixed inset-0 bg-[var(--scrim,rgba(11,58,82,0.55))] z-[80]" aria-hidden="true" />
      <div className="fixed inset-0 z-[81] flex items-center justify-center p-4 sm:p-6" role="dialog" aria-label="Message me on Nostr">
        <div className="bg-[var(--modal-bg,#f4fafd)] border border-[var(--modal-line,#b9d4e6)] rounded-lg w-full max-w-lg flex flex-col max-h-[90vh] shadow-[0_24px_60px_-12px_rgba(11,58,82,0.28)]">
          <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--modal-line,#b9d4e6)] shrink-0">
            <h2 className="text-base font-semibold text-[var(--ink,#0f2733)] font-[family-name:var(--font-display,'Playfair_Display',Georgia,serif)]">Message Me on Nostr</h2>
            <button onClick={onClose} disabled={sending} className="text-[var(--muted,#5a7488)] hover:text-[var(--ink,#0f2733)] transition-colors text-lg leading-none disabled:opacity-30" aria-label="Close">✕</button>
          </div>

          {phase === 'done' ? (
            <div className="px-4 py-6 space-y-3 text-sm text-[var(--ink,#0f2733)] leading-snug">
              <p className="font-medium">Sent. I will read it in my Nostr messages.</p>
              {result?.added && <p className="text-[var(--muted,#5a7488)]">Your relays for private messages are now {result.added.join(', ')}.</p>}
              {result?.copy === 'saved' && <p className="text-[var(--muted,#5a7488)]">A copy is in your own messages too.</p>}
              {result?.copy === 'failed' && <p className="text-[var(--muted,#5a7488)]">Your own copy could not be saved to your relays, so it may not appear in your messages app.</p>}
              {result?.copy === 'skipped' && <p className="text-[var(--muted,#5a7488)]">With no relays for private messages, your own copy was not saved, and I cannot reply to you on Nostr.</p>}
              <div className="pt-2"><button onClick={onClose} className={btnQuiet}>Done</button></div>
            </div>
          ) : (
            <div className="flex flex-col flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3">
              <p className="text-sm text-[var(--ink,#0f2733)] leading-snug">
                This sends me a private message on Nostr from your account, encrypted so that only I can read it. I can reply from any Nostr messages app.
              </p>
              <label className="block">
                <span className="block text-xs text-[var(--muted,#5a7488)] mb-1">Your message</span>
                <textarea
                  value={text}
                  onChange={(e) => { setText(e.target.value.slice(0, MESSAGE_MAX)); if (error) setError('') }}
                  rows={6}
                  disabled={sending}
                  className="w-full bg-[var(--modal-field,#ffffff)] border border-[var(--modal-line,#b9d4e6)] rounded-lg px-3 py-2 text-sm text-[var(--ink,#0f2733)] resize-y focus:outline-none focus:border-[var(--brand,#00aff0)] focus:ring-2 focus:ring-[var(--brand-ring,rgba(0,175,240,0.32))]"
                />
              </label>

              {phase === 'checking' && <p className="text-xs text-[var(--muted,#5a7488)]">Checking where to deliver it…</p>}
              {checkError && <p className="text-xs text-[var(--danger,#b3261e)]">{checkError}</p>}
              {inspected && REED_NOTE[inspected.reed.source] && <p className="text-xs text-[var(--muted,#5a7488)]">{REED_NOTE[inspected.reed.source]}</p>}

              {inspected && state === 'none' && (
                <div className="rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-inset,#e6f1f9)] p-3 space-y-2">
                  <p className="text-sm text-[var(--ink,#0f2733)] leading-snug">You have no relays for private messages, so I cannot reply to you on Nostr. Would you like to add some?</p>
                  <div className="space-y-1">
                    {SUGGESTED_DM_RELAYS.map((r) => (
                      <label key={r.url} className="flex items-center gap-2 text-sm text-[var(--ink,#0f2733)]">
                        <input type="checkbox" checked={picks.has(r.url)} onChange={() => toggle(r.url)} disabled={sending} />
                        <code className="text-xs">{r.url}</code>
                      </label>
                    ))}
                  </div>
                  <p className="text-[11px] text-[var(--muted,#5a7488)] leading-snug">
                    Adding publishes this one list, signed by you, to {inspected.mine.writeRelays.join(', ')}:
                  </p>
                  <pre className="text-[11px] leading-snug whitespace-pre-wrap break-all bg-[var(--modal-field,#ffffff)] border border-[var(--modal-line,#b9d4e6)] rounded p-2 m-0">{preview}</pre>
                </div>
              )}
              {inspected && state === 'unknown' && (
                <p className="text-xs text-[var(--muted,#5a7488)] leading-snug">I could not confirm whether you have relays for private messages, so none will be added. If you have none, I cannot reply to you on Nostr.</p>
              )}

              {sending && <p className="text-xs text-[var(--muted,#5a7488)]">Sending. Your signer may ask you to approve a few steps.</p>}
              {error && <p className="text-[12px] text-[var(--danger,#b3261e)]">{error}</p>}

              <div className="flex flex-wrap justify-end gap-2 pt-1">
                {state === 'none' ? (
                  <>
                    <button onClick={() => go(null)} disabled={!inspected || sending} className={btnQuiet}>Send Without Adding</button>
                    <button onClick={() => go(chosen)} disabled={!inspected || sending || !chosen.length} className={btnPrimary}>Add and Send</button>
                  </>
                ) : (
                  <button onClick={() => go(null)} disabled={!inspected || sending} className={btnPrimary}>Send</button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  )
}
