/**
 * Edit Profile: the name, photo, bio and Lightning address of any signed-in
 * member, from the account menu (Reed, 2026-12-12). lib/profileEdit.js holds
 * the rules: the newest kind 0 found is the base, only what the member moved
 * is written, and nothing goes out over a profile that could not be found
 * unless the member chose to start a new one.
 *
 * The fields are the onboarding's (OnboardingModal, the name, photo and About
 * You steps), on one screen. The photo uploads the way the onboarding's does,
 * signed by the session's own signer.
 */
import { useEffect, useRef, useState } from 'react'
import { NDKEvent } from '@nostr-dev-kit/ndk'
import { getNDK, connectAndWait, ensureUserWriteRelays, publishRelaySet, signWithTimeout, PUBLISH_RELAYS, isUnreadRelay, ackedWhereRead } from '../lib/ndk.js'
import { fetchLatestProfile, newestEvent, parseProfile, formFromContent, editCaps, mergeProfile, createdAtFor } from '../lib/profileEdit.js'
import { cleanName, cleanLud16, profileContent, unpublishedFor } from '../lib/localAccount.js'
import { uploadToBlossom } from '../lib/blossom.js'
import { squareAvatar } from '../lib/squareImage.js'
import { lockBodyScroll, unlockBodyScroll } from '../lib/scrollLock.js'
import { useModalTransition } from '../lib/useModalTransition.js'
import { withTimeout } from '../lib/utils.js'
import ReportLink from './ReportLink.jsx'

const inputClass = 'w-full px-4 py-3 rounded-lg bg-[var(--modal-field,#ffffff)] border border-[var(--modal-line,#b9d4e6)] text-[var(--ink,#0f2733)] placeholder-[var(--muted,#5a7488)] focus:outline-none focus:border-[var(--brand,#00aff0)] focus:ring-2 focus:ring-[var(--brand-ring,rgba(0,175,240,0.32))]'
const primaryClass = 'py-3 px-4 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold transition-colors'
const ghostClass = 'py-3 px-4 rounded-lg bg-transparent border border-[var(--modal-line,#b9d4e6)] text-[var(--ink,#0f2733)] font-medium hover:bg-[var(--modal-inset,#e6f1f9)] transition-colors disabled:opacity-40'
const linkClass = 'bg-transparent p-0 text-sm text-[var(--brand-dd,#0a6fa8)] underline underline-offset-2 hover:text-[var(--brand-ddd,#095e90)]'
const labelClass = 'block text-sm text-[var(--muted,#5a7488)]'
const EMPTY = { name: '', picture: '', about: '', lud16: '' }

/**
 * @param {object} p
 * @param {string} p.pubkey
 * @param {object|null} p.localMeta  a created-here account's saved name, picture and about
 * @param {(content: object, changed: string[]) => void} p.onSaved
 * @param {() => void} p.onClose
 */
export default function ProfileEditModal({ pubkey, localMeta = null, onSaved, onClose }) {
  const { visible, requestClose } = useModalTransition(onClose)
  // 'loading' | 'missing' | 'form' | 'saving'
  const [phase, setPhase] = useState('loading')
  const [base, setBase] = useState(null)          // { content, tags, created_at }
  const [fresh, setFresh] = useState(false)        // no profile was found; the member chose to start one
  const [initial, setInitial] = useState(EMPTY)
  const [form, setForm] = useState(EMPTY)
  const [preview, setPreview] = useState('')
  const [uploading, setUploading] = useState(false)
  const [lud16Left, setLud16Left] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const fileRef = useRef(null)
  const aliveRef = useRef(true)

  useEffect(() => {
    lockBodyScroll()
    return () => { aliveRef.current = false; unlockBodyScroll() }
  }, [])
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && phase !== 'saving' && !uploading) requestClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [requestClose, phase, uploading])

  // Find the newest profile: the relays this form would write to, and any
  // kind 0 a created account still has queued from its first publish.
  useEffect(() => {
    let live = true
    ;(async () => {
      setPhase('loading')
      setError('')
      const ndk = getNDK()
      await connectAndWait(ndk).catch(() => {})
      const writeRelays = await ensureUserWriteRelays(ndk, pubkey).catch(() => [])
      const urls = new Set(PUBLISH_RELAYS)
      for (const u of ndk.pool?.relays?.keys() || []) if (typeof u === 'string' && /^wss:\/\//i.test(u)) urls.add(u)
      // Not asked of OnlyBoosts' own relay: it holds no profiles yet, and a
      // fast empty answer would count toward the read's quorum (ndk.js).
      for (const u of [...urls]) if (isUnreadRelay(u)) urls.delete(u)
      // The member's own write relays are waited for: a newer profile from
      // another app may live only there (fetchLatestProfile's header).
      const { event } = await fetchLatestProfile(ndk, pubkey, [...urls], { mustHear: writeRelays || [] })
      const queued = unpublishedFor(pubkey).filter((e) => e.kind === 0)
      const best = newestEvent([event, ...queued].filter(Boolean))
      const content = best ? parseProfile(best) : null
      if (!live || !aliveRef.current) return
      if (best && content) {
        const f = formFromContent(content)
        setBase({ content, tags: Array.isArray(best.tags) ? best.tags : [], created_at: best.created_at })
        setInitial(f)
        setForm(f)
        setPhase('form')
      } else {
        setPhase('missing')
      }
    })()
    return () => { live = false }
  }, [pubkey, attempt])

  function startNew() {
    // An empty base, with nothing "unchanged": every filled field is written.
    // A created account's own saved fields fill the form; anyone else's is blank.
    setBase({ content: {}, tags: [], created_at: 0 })
    setInitial(EMPTY)
    setForm(localMeta ? formFromContent(profileContent(localMeta)) : EMPTY)
    setFresh(true)
    setPhase('form')
  }

  const caps = editCaps(initial)
  // Only an address the member typed here is held to the rule (the
  // Coordinator's check, 2026-12-13): a profile whose existing lud16 the rule
  // refuses (an LNURL, host:port, a non-ASCII domain) still saves its other
  // fields, and mergeProfile leaves that lud16 exactly as it was.
  const lud16Bad = form.lud16 !== initial.lud16 && cleanLud16(form.lud16) === null
  const nameEmptied = !cleanName(form.name, caps.name) && !!initial.name
  let merged = { content: null, changed: [] }
  try { merged = mergeProfile(base?.content, initial, form) } catch {}
  const canSave = phase === 'form' && !uploading && !lud16Bad && !nameEmptied && merged.changed.length > 0
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  async function onPickPhoto(e) {
    const file = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!file) return
    setError('')
    setUploading(true)
    try {
      const prepared = await squareAvatar(file)
      if (aliveRef.current) setPreview(prepared.preview)
      const url = await withTimeout(uploadToBlossom(prepared.file), 45000)
      if (!url || !/^https:\/\//.test(url)) throw new Error('The upload did not return a link.')
      if (aliveRef.current) setForm((f) => ({ ...f, picture: url }))
    } catch (err) {
      if (!aliveRef.current) return
      setPreview('')
      const msg = err?.message || ''
      setError(/not an image|could not be|Try a/.test(msg) ? msg : 'The photo did not upload. Check your connection and try again.')
    } finally {
      if (aliveRef.current) setUploading(false)
    }
  }

  async function save() {
    if (!canSave) return
    setError('')
    setPhase('saving')
    try {
      const ndk = getNDK()
      const ev = new NDKEvent(ndk, {
        kind: 0,
        content: JSON.stringify(merged.content),
        tags: base?.tags || [],
        created_at: createdAtFor(base?.created_at),
      })
      await signWithTimeout(ev)
      const acks = await withTimeout(ev.publish(publishRelaySet(ndk)), 15000)
      if (!ackedWhereRead(acks)) throw new Error('No relay accepted the change. Check your connection and try again.')
      onSaved(merged.content, merged.changed)
      requestClose()
    } catch (err) {
      if (!aliveRef.current) return
      const msg = err?.message || ''
      setError(/reject|denied|cancel/i.test(msg)
        ? 'Your signer declined the change, so nothing was saved.'
        : msg || 'The profile did not save. Try again.')
      setPhase('form')
    }
  }

  const shownPicture = preview || form.picture
  const initialLetter = (Array.from(cleanName(form.name))[0] || '?').toUpperCase()

  return (
    <>
      <div
        className={`fixed inset-0 bg-[var(--scrim,rgba(11,58,82,0.55))] z-[78] transition-opacity duration-200 ${visible ? 'opacity-100' : 'opacity-0'}`}
        onClick={() => { if (phase !== 'saving' && !uploading) requestClose() }}
        aria-hidden="true"
      />
      <div className="fixed inset-0 z-[79] flex items-start sm:items-center justify-center p-3 pt-16 sm:p-4 pointer-events-none" role="dialog" aria-modal="true" aria-label="Edit Profile">
        <div className={`pointer-events-auto bg-[var(--modal-bg,#f4fafd)] border border-[var(--modal-line,#b9d4e6)] rounded-lg w-full max-w-md flex flex-col max-h-[calc(100dvh-4.75rem)] sm:max-h-[calc(100dvh-2rem)] shadow-[0_24px_60px_-12px_rgba(11,58,82,0.28),0_0_0_1px_rgba(11,58,82,0.06)] transition-[opacity,transform] duration-200 ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'}`}>
          <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-[var(--modal-line,#b9d4e6)]">
            <h2 className="text-base font-semibold text-[var(--ink,#0f2733)] font-[family-name:var(--font-display,'Playfair_Display',Georgia,serif)]">Edit Profile</h2>
            <button
              type="button"
              onClick={requestClose}
              disabled={phase === 'saving' || uploading}
              className="bg-transparent text-[var(--muted,#5a7488)] hover:text-[var(--ink,#0f2733)] transition-colors text-lg leading-none disabled:opacity-40"
              aria-label="Close"
            >
              ✕
            </button>
          </div>

          <div className="px-4 sm:px-6 py-5 space-y-4 overflow-y-auto overscroll-contain">
            {phase === 'loading' && (
              <div className="py-8 flex flex-col items-center gap-3 text-center" aria-live="polite">
                <span className="w-7 h-7 rounded-full border-2 border-[var(--brand,#00aff0)] border-t-transparent animate-spin" />
                <p className="text-sm text-[var(--ink,#0f2733)]">Finding your current profile…</p>
              </div>
            )}

            {phase === 'missing' && (
              <div className="space-y-3">
                <p className="text-sm text-[var(--ink,#0f2733)] leading-relaxed">
                  Your current profile was not found on the relays OnlyBoosts asked. It may be on relays that
                  did not answer.
                </p>
                <button type="button" onClick={() => setAttempt((n) => n + 1)} className={`${primaryClass} w-full`}>Try again</button>
                <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed">
                  If this account has never had a profile, you can start one. If it has one in another Nostr
                  app, starting a new one here replaces it.
                </p>
                <button type="button" onClick={startNew} className={`${ghostClass} w-full text-sm`}>Start a new profile</button>
              </div>
            )}

            {(phase === 'form' || phase === 'saving') && (
              <>
                <div className="flex items-center gap-4">
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    disabled={uploading || phase === 'saving'}
                    className="relative rounded-full bg-transparent p-0"
                    aria-label={shownPicture ? 'Change photo' : 'Choose a photo'}
                  >
                    <span
                      className="inline-flex items-center justify-center rounded-full overflow-hidden bg-[var(--modal-inset,#e6f1f9)] border border-[var(--modal-line,#b9d4e6)] text-[var(--brand-dd,#0a6fa8)] font-semibold shrink-0"
                      style={{ width: 72, height: 72, fontSize: 29 }}
                      aria-hidden="true"
                    >
                      {shownPicture
                        ? <img src={shownPicture} alt="" referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                        : initialLetter}
                    </span>
                    {uploading && (
                      <span className="absolute inset-0 rounded-full bg-[rgba(11,58,82,0.45)] flex items-center justify-center">
                        <span className="w-6 h-6 rounded-full border-2 border-white border-t-transparent animate-spin" />
                      </span>
                    )}
                  </button>
                  <div className="space-y-1 min-w-0">
                    <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading || phase === 'saving'} className={linkClass}>
                      {uploading ? 'Uploading…' : shownPicture ? 'Change photo' : 'Choose a photo'}
                    </button>
                    <p className="text-xs text-[var(--muted,#5a7488)]">JPG, PNG or GIF. It is cropped to a square.</p>
                    {shownPicture && !uploading && (
                      <button type="button" onClick={() => { setPreview(''); setForm((f) => ({ ...f, picture: '' })) }} className="bg-transparent p-0 text-xs text-[var(--muted,#5a7488)] underline underline-offset-2">Remove</button>
                    )}
                  </div>
                  <input ref={fileRef} type="file" accept="image/*" onChange={onPickPhoto} className="hidden" />
                </div>

                <div className="space-y-1">
                  <label htmlFor="ob-edit-name" className={labelClass}>Name</label>
                  <input id="ob-edit-name" type="text" value={form.name} maxLength={caps.name} onChange={set('name')} autoComplete="nickname" className={inputClass} />
                  {nameEmptied && <p className="text-xs text-[var(--danger,#b3261e)]">Your profile needs a name.</p>}
                </div>

                <div className="space-y-1">
                  <label htmlFor="ob-edit-about" className={labelClass}>Bio</label>
                  <textarea id="ob-edit-about" value={form.about} maxLength={caps.about} rows={3} onChange={set('about')} className={`${inputClass} resize-none text-sm`} />
                  <p className="text-[11px] text-[var(--muted,#5a7488)] text-right">{form.about.length} / {caps.about}</p>
                </div>

                <div className="space-y-1">
                  <label htmlFor="ob-edit-lud16" className={labelClass}>Lightning address</label>
                  <input
                    id="ob-edit-lud16"
                    type="text"
                    inputMode="email"
                    value={form.lud16}
                    maxLength={320}
                    onChange={set('lud16')}
                    onBlur={() => setLud16Left(true)}
                    placeholder="name@wallet.com"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-invalid={lud16Bad && lud16Left}
                    className={inputClass}
                  />
                  {lud16Bad && lud16Left ? (
                    <p className="text-xs text-[var(--danger,#b3261e)]">That is not a Lightning address; it looks like an email address, such as name@wallet.com.</p>
                  ) : (
                    <p className="text-[11px] text-[var(--muted,#5a7488)] leading-snug">People can send you sats to it from other Nostr apps. Your wallet shows it.</p>
                  )}
                </div>

                <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed">
                  {fresh
                    ? 'This creates your public Nostr profile. Every Nostr app shows it.'
                    : 'This is your public Nostr profile, so every Nostr app shows the change. Anything else in it, such as a banner or website set in another app, stays as it is.'}
                </p>
                {error && <p className="text-sm text-[var(--danger,#b3261e)]" role="alert">{error}<ReportLink message={error} where="Edit profile" /></p>}
                <div className="flex gap-3">
                  <button type="button" onClick={requestClose} disabled={phase === 'saving' || uploading} className={ghostClass}>Cancel</button>
                  <button type="button" onClick={save} disabled={!canSave} className={`${primaryClass} flex-1`}>
                    {phase === 'saving' ? 'Saving…' : 'Save profile'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </>
  )
}
