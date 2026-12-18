/**
 * Leave a Voice Note, from /feedback (docs/feedback.md).
 *
 * The boost form's recorder (VoiceRecorder.jsx) with a Send button: the clip
 * goes to blossom.primal.net under the member's own key, exactly as a voice
 * boost's does (uploadBlob), and then its link is sent to the site's private
 * feedback store (lib/feedback.js). Nothing is uploaded until Send.
 *
 * ⚠️ THE FORM SAYS WHERE THE RECORDING GOES. Primal's Blossom is a public
 * host: the link is unguessable, but anyone holding it can play the file,
 * and nothing there can be deleted. Reed may move this to
 * blossom.onlyboosts.social; until then the sentence stays.
 *
 * Close is ✕ only once a clip exists, as on the bug report: a stray Escape
 * must not discard a recording.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { lockBodyScroll, unlockBodyScroll } from '../lib/scrollLock.js'
import { uploadBlob } from '../lib/blossom.js'
import { postFeedback } from '../lib/feedback.js'
import { voiceClipHash } from '../lib/voiceMessage.js'
import VoiceRecorder from './VoiceRecorder.jsx'

const NOTE_MAX = 1000

function feedbackVoiceFilename() {
  return `onlyboosts-feedback-${new Date().toISOString().slice(0, 10)}.mp3`
}

export default function FeedbackVoiceModal({ onClose, onSent }) {
  const [clip, setClipState] = useState(null)
  const clipRef = useRef(null)
  const [busy, setBusy] = useState(false)
  const [phase, setPhase] = useState('idle')   // 'idle' | 'uploading' | 'sending' | 'done'
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const cancelledRef = useRef(false)
  const working = phase === 'uploading' || phase === 'sending'

  const setClip = useCallback((next) => {
    const prev = clipRef.current
    if (prev?.url && prev.url !== next?.url) URL.revokeObjectURL(prev.url)
    clipRef.current = next
    setClipState(next)
  }, [])

  useEffect(() => {
    lockBodyScroll()
    return () => {
      cancelledRef.current = true
      unlockBodyScroll()
      if (clipRef.current?.url) URL.revokeObjectURL(clipRef.current.url)
    }
  }, [])

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      if (!clipRef.current && !working && !busy) onClose?.()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [working, busy, onClose])

  async function send() {
    const c = clipRef.current
    if (!c || working || busy) return
    setError('')
    setPhase('uploading')
    try {
      const up = await uploadBlob(c.blob, { content: 'Upload voice feedback', isCancelled: () => cancelledRef.current })
      if (voiceClipHash(up.url) !== up.sha256) throw new Error('The file host answered with an unexpected address.')
      if (cancelledRef.current) return
      setPhase('sending')
      await postFeedback({ type: 'voice', voice: { url: up.url, seconds: Math.max(1, Math.round(c.seconds || 0)) }, text: note.trim() })
      if (cancelledRef.current) return
      setPhase('done')
      onSent?.()
    } catch (e) {
      if (cancelledRef.current) return
      setPhase('idle')
      setError(e?.message === 'cancelled' ? '' : (e?.message || 'Could not send. Try again in a moment.'))
    }
  }

  const sendLabel = phase === 'uploading' ? 'Uploading…' : phase === 'sending' ? 'Sending…' : 'Send Voice Note'

  return (
    <>
      <div className="fixed inset-0 bg-[var(--scrim,rgba(11,58,82,0.55))] z-[80]" aria-hidden="true" />
      <div className="fixed inset-0 z-[81] flex items-center justify-center p-4 sm:p-6" role="dialog" aria-label="Leave a voice note">
        <div className="bg-[var(--modal-bg,#f4fafd)] border border-[var(--modal-line,#b9d4e6)] rounded-lg w-full max-w-md flex flex-col max-h-[90vh] shadow-[0_24px_60px_-12px_rgba(11,58,82,0.28)]">
          <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--modal-line,#b9d4e6)] shrink-0">
            <h2 className="text-base font-semibold text-[var(--ink,#0f2733)] font-[family-name:var(--font-display,'Playfair_Display',Georgia,serif)]">Leave a Voice Note</h2>
            <button
              onClick={onClose}
              disabled={working}
              className="text-[var(--muted,#5a7488)] hover:text-[var(--ink,#0f2733)] transition-colors text-lg leading-none disabled:opacity-30"
              aria-label="Close"
            >
              ✕
            </button>
          </div>

          {phase === 'done' ? (
            <div className="px-4 py-8 text-center space-y-4">
              <p className="text-sm text-[var(--ink,#0f2733)] font-medium">Thank you. Your voice note was sent.</p>
              <button
                onClick={onClose}
                className="px-4 py-2 rounded-lg bg-[var(--modal-field,#ffffff)] hover:bg-[var(--modal-inset,#e6f1f9)] text-sm text-[var(--ink,#0f2733)] transition-colors"
              >
                Done
              </button>
            </div>
          ) : (
            <div className="flex flex-col flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3">
              <p className="text-sm text-[var(--ink,#0f2733)] leading-snug">
                Record up to three minutes, listen back, then send it.
              </p>
              <VoiceRecorder
                clip={clip}
                onChange={(next) => { setClip(next); setError('') }}
                filename={feedbackVoiceFilename()}
                disabled={working}
                onBusyChange={setBusy}
              />
              <label className="block">
                <span className="block text-xs text-[var(--muted,#5a7488)] mb-1">Add a line of text (optional)</span>
                <textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value.slice(0, NOTE_MAX))}
                  rows={2}
                  disabled={working}
                  className="w-full bg-[var(--modal-field,#ffffff)] border border-[var(--modal-line,#b9d4e6)] rounded-lg px-3 py-2 text-sm text-[var(--ink,#0f2733)] resize-y focus:outline-none focus:border-[var(--brand,#00aff0)] focus:ring-2 focus:ring-[var(--brand-ring,rgba(0,175,240,0.32))]"
                />
              </label>
              <p className="text-[11px] text-[var(--muted,#5a7488)] leading-snug">
                Your recording is uploaded to blossom.primal.net, a public file host, and only its link is sent to us. Anyone with the link can play it, and it cannot be deleted afterward.
              </p>
              {error && <p className="text-[12px] text-[var(--danger,#b3261e)]">{error}</p>}
              <div className="flex justify-end pt-1">
                <button
                  onClick={send}
                  disabled={!clip || working || busy}
                  className="px-4 py-2 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] text-white text-sm font-semibold transition-colors disabled:opacity-40"
                >
                  {sendLabel}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  )
}
