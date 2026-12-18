/* The guided questions on /feedback, and the one rule that cleans an answer
 * sheet before it is stored.
 *
 * ⚠️ DRAFT COPY FOR REED. Every prompt and option below is a first draft
 * written for him to cut, reword or reorder (docs/feedback.md). Edit the
 * `prompt`, `hint` and `label` strings freely.
 *
 * ⚠️ THE IDS ARE WHAT IS STORED, AND THEY ARE FROZEN ONCE ANSWERS EXIST. A
 * stored sheet names questions and options by `id`, and the inbox tallies by
 * id, so a reworded label keeps its history and a renamed id starts a new
 * one. Retire an option by deleting it (old answers naming it are still
 * shown in the inbox, under the bare id); never reuse an id for a different
 * meaning.
 *
 * ⚠️ TWO-SIDED (docs/two-sided-modules.md): the page imports this to draw the
 * questions and `functions/api/feedback/index.js` imports it to refuse
 * anything the page could not have sent. No DOM, no clock, no fetch.
 */

/** The longest answer a free-text question keeps, in characters. */
export const ANSWER_TEXT_MAX = 2000

const YES_NO = Object.freeze([
  Object.freeze({ id: 'yes', label: 'Yes' }),
  Object.freeze({ id: 'no', label: 'No' }),
])

function q(id, type, prompt, options = null, hint = '') {
  return Object.freeze({ id, type, prompt, hint, options: options ? Object.freeze(options.map((o) => Object.freeze(o))) : null })
}

/* Types: `one` (pick one), `many` (pick any), `yesno` (Yes / No), `text`
 * (an optional written answer). Every question may be skipped. */
export const FEEDBACK_QUESTIONS = Object.freeze([
  q('use', 'many', 'What do you use OnlyBoosts for?', [
    { id: 'find-podcasts', label: 'Finding new podcasts' },
    { id: 'find-music', label: 'Finding new music' },
    { id: 'boost', label: 'Boosting shows and songs' },
    { id: 'charts', label: 'Following the charts' },
    { id: 'others', label: 'Seeing what other listeners boost' },
    { id: 'own', label: 'Looking up my own boosts and stats' },
    { id: 'hpw', label: '#40HPW' },
    { id: 'other', label: 'Something else' },
  ], 'Choose any that apply.'),
  q('listen', 'many', 'Where do you usually listen?', [
    { id: 'fountain', label: 'Fountain' },
    { id: 'podverse', label: 'Podverse' },
    { id: 'curiocaster', label: 'CurioCaster' },
    { id: 'castamatic', label: 'Castamatic' },
    { id: 'podcastguru', label: 'Podcast Guru' },
    { id: 'boostmebitch', label: 'BoostMeBitch' },
    { id: 'lnbeats', label: 'LN Beats' },
    { id: 'wavlake', label: 'Wavlake' },
    { id: 'onlyboosts', label: 'On OnlyBoosts itself' },
    { id: 'other', label: 'Somewhere else' },
  ], 'Choose any that apply.'),
  q('boost-from', 'one', 'Where do you usually send your boosts from?', [
    { id: 'app', label: 'My podcast or music app' },
    { id: 'onlyboosts', label: 'OnlyBoosts' },
    { id: 'both', label: 'Both, about equally' },
    { id: 'rarely', label: 'I rarely boost' },
  ]),
  q('navigate', 'one', 'Is the site easy to find your way around?', [
    { id: 'yes', label: 'Yes' },
    { id: 'mostly', label: 'Mostly' },
    { id: 'no', label: 'Not really' },
  ]),
  q('phone', 'one', 'How does the site feel on your phone?', [
    { id: 'fast', label: 'Fast' },
    { id: 'fine', label: 'Fine' },
    { id: 'slow', label: 'Slow' },
    { id: 'none', label: 'I don’t use it on my phone' },
  ]),
  q('want', 'many', 'Which of these would you use?', [
    { id: 'playlists', label: 'Playlists of songs' },
    { id: 'make-playlists', label: 'Making and sharing your own playlists' },
    { id: 'mobile-app', label: 'A mobile app' },
    { id: 'notify', label: 'Notifications when shows you follow are boosted' },
    { id: 'replies', label: 'Replies and conversations on boosts' },
    { id: 'digest', label: 'A weekly digest of the charts' },
    { id: 'live', label: 'Live shows and live boosts' },
    { id: 'my-stats', label: 'More stats about your own boosting' },
  ], 'Choose any that apply.'),
  q('like', 'text', 'What do you like most about OnlyBoosts?'),
  q('missing', 'text', 'What frustrates you, or what is missing?'),
  q('contact', 'yesno', 'May we contact you about your answers?', YES_NO, 'We would send you a message on Nostr.'),
])

const BY_ID = new Map(FEEDBACK_QUESTIONS.map((x) => [x.id, x]))

/** The question with this id, or null. */
export function questionById(id) {
  return BY_ID.get(id) || null
}

/** An option's label, or the bare id for one since retired. */
export function optionLabel(question, id) {
  const o = question?.options?.find((x) => x.id === id)
  return o ? o.label : String(id)
}

/**
 * Keep only what the page could have sent: known question ids, known option
 * ids in the question's own order, trimmed text within ANSWER_TEXT_MAX.
 * Anything else is dropped, never refused, so an answer sheet drawn from an
 * older copy of this file still lands with what it got right. Empty answers
 * are dropped too; a sheet with nothing left is the caller's to refuse.
 */
export function cleanAnswers(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const question of FEEDBACK_QUESTIONS) {
    if (!Object.prototype.hasOwnProperty.call(raw, question.id)) continue
    const v = raw[question.id]
    if (question.type === 'text') {
      if (typeof v !== 'string') continue
      const t = v.trim().slice(0, ANSWER_TEXT_MAX)
      if (t) out[question.id] = t
    } else if (question.type === 'many') {
      if (!Array.isArray(v)) continue
      const picked = new Set(v.filter((x) => typeof x === 'string'))
      const kept = question.options.map((o) => o.id).filter((id) => picked.has(id))
      if (kept.length) out[question.id] = kept
    } else {
      if (typeof v !== 'string') continue
      if (question.options.some((o) => o.id === v)) out[question.id] = v
    }
  }
  return out
}
