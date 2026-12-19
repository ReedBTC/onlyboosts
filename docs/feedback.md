# Member Feedback

*Started 2026-12-18 on branch `feedback`, at Reed's request: "a really nice
range of options of ways that you would like to leave us feedback ... we want
to listen to what you want." On 2026-12-19 it was reframed twice: first as an
interview ("lead with, hey, I want to get to know you"), which Reed then found
"too forward", and then as a survey ("something that says like, I really want
your opinion about this"), the questions leading and every other way to reach
him below them, all of it "from Reed directly". This is the design record;
`CLAUDE.md` carries one line pointing here.*

## What It Is

A page, `/feedback`, titled Your Opinion of OnlyBoosts, and a nav button,
📋 Survey, inviting the site's own users to it. **The page speaks in Reed's
first person throughout** ("I", never "we"): the cards, the privacy line ("read
only by me"), the thank-you lines and the inbox's public lines. Reed reads what
arrives on `/feedback-inbox`.

In page order:

| Way | Where it goes |
|---|---|
| The Survey (leads the page, open on its first question) | the private store |
| Book a Call | the private store, from times Reed offers |
| Type Your Feedback | the private store |
| Record a Voice Note (up to ten minutes) | the recording to blossom.onlyboosts.social, its link to the private store |
| Send Me an Email | `mailto:reedbtc@protonmail.com`, shown on the page (Reed's choice, 2026-12-18) |
| Message Me on Nostr | a NIP-17 private message to Reed's key, written in the widget's window; his npub and Copy npub beside it |

Never Reed's personal account email; the protonmail address is the one he
gave for this page.

## Who Is Invited

**The invitation is limited; the form is not.** Reed's rule: the feature is
for the site's own users, meaning members who have sent at least one boost
from OnlyBoosts. `GET /api/feedback/eligible?pubkey=` answers that from D1
(`client_id = 'onlyboosts'`, one indexed read), and only an invited member
sees the nav button. The site's boost bot never counts (an anonymous boost
made here names no member to invite), and the store's readers always do, so
Reed sees what members see. On 2026-12-18 the rule covered 14 keys: Reed, the
bot and 12 members.

Anyone signed in who reaches `/feedback` by its address may still send; a
signature and a daily limit hold the form, and the page is `noindex` and out
of the sitemap.

**No sign-in is counted.** Reed asked whether the site could invite members
who have logged in some number of times. It cannot know that today: signing
in happens between the browser and the member's signer, and nothing reaches
the site. A server-side count would be a new record of who visits and when,
which the site has never kept; a count kept only in the browser would never
reach us but would only know that one browser. Reed leaned against knowing
("maybe I shouldn't know that"), so neither is built, and the boost rule
stands until he decides otherwise. The only things stored are, per pubkey and in that browser
alone, whether the member is invited and whether they have opened the page.

## The Button

Labelled **📋 Survey** (aria-label "Take my survey"; the clipboard alone where
it is the icon). It was Share Feedback, which Reed found too generic, then
Schedule Interview, which was too big and too forward; both on 2026-12-19.
The pill is narrower than Share Feedback was (measured below). `partials/nav.html` carries `<a class="nav-feedback" hidden data-feedback-button>`
on every page; `assets/js/feedback-nudge.js` (loaded by `nav.js`) reveals it.
Who is looking is a verb, so the button is never visible in server-rendered
HTML, which matters doubly now that the homepage is one shared KV copy.

The movement Reed asked for ("not a pop-up ... some movement at the top of
the screen"): the pill rises in when revealed, and a light glint sweeps across
it every few seconds, with the glyph nodding, until the member has opened
`/feedback` once; then it rests for good. `prefers-reduced-motion` turns all
of it off. Under 1200px wide it is the round icon alone; on a phone it takes
the top row's slack ahead of About (one row from 360px up, measured in
Chromium with a signed-in account button). From 761 to 940px it relies on
the bar's own fix for that band (branch `nav-overflow`: tighter gaps and the
account control as its avatar, merged into this branch): with it the icon
fits at every width measured, 761 to 980, signed in with a short or a long
name. From 941 to 960px, while the icon shows, the account control is its
avatar there too (a `:has()` rule), because a long name beside the icon ran
9px past the edge at 941. **`nav-overflow` must reach main with or before
this branch**; without it the icon widens an overflow the bar already had.

The invitation is asked once per member: a yes is kept in the browser for
good (`onlyboosts:feedback:eligible:<pubkey>`), a no for the rest of the UTC
day; the endpoint itself caches a yes for a day and a no for ten minutes.

## The Store

**Feedback is private, and nothing publishes it.** The bug report is a kind 1
note that becomes a public GitHub issue; feedback is the opposite by design.

- A send is a POST to `/api/feedback`, signed with NIP-98 HTTP auth (kind
  27235: the exact URL, the method and the body's sha256), checked by
  `functions/_shared/nip98.js`: signature, a ±5 minute clock window, and each
  event id good once (remembered 15 minutes).
- The widget signs it (`login-widget/src/lib/feedback.js`). Kind 27235 is in
  `SIGNER_PERM_KINDS`, so a remote signer is asked for it, and NOT in
  `SITE_SIGN_KINDS`, so the page's `signEvent` refuses it: a script on the page
  can ask the widget to send or read feedback, never mint a signature to call
  anything else as the member. Existing remote-signer sessions were not
  granted the kind; Amber and similar signers ask on the first send.
- Entries live in KV (`FEEDBACK_KV` when bound, else `SIGN_RATELIMIT`, the one
  namespace this project binds) under `feedback:entry:<13-digit ms>:<16 of the
  event id>`, with no expiry: `{ v, id, pubkey, ts, type, answers, text, voice,
  host }`. `host` tells a preview's test send from production's.
- Not D1: D1 is the public index the collector owns, and feedback is neither.
- Ten sends per member per UTC day, all kinds together.
- The answer sheet is cleaned against `assets/js/feedback-questions.js` (a
  two-sided module the page and the endpoint share): unknown questions and
  options are dropped, never refused.
- Neither answer carries a CORS origin, both are `no-store`, and the service
  worker leaves `/api/feedback` alone (`isPrivateFeedbackRequest`).

**Readers** are Reed's key (`_` in `/.well-known/nostr.json`) and the site's
(`onlyboosts`), `FEEDBACK_READERS` in `functions/_shared/feedback.js`. A signed
GET from either gets every entry, newest first; anyone else gets 403.
`/feedback-inbox` draws it: a tally per question, then each entry with the
member's `/booster` link, the answers, the text and a player for a voice note.

## The Voice Note

The boost form's recorder (`VoiceRecorder.jsx`) in its own window
(`FeedbackVoiceModal.jsx`), **ten minutes at most** (Reed, 2026-12-19: "up to
10 minutes for this particular voice note"). The maximum is the recorder's
`maxSeconds` prop; the boost form passes none and keeps `VOICE_MAX_SECONDS`,
3:00. Ten minutes of the recorder's 64 kbps MP3 is about 4.8 MB, far under the
server's 50 MB cap, and the endpoint takes 1 to 600 seconds. The recording is uploaded
under the member's key to **blossom.onlyboosts.social**, the site's own Blossom
server (Reed, 2026-12-18: not Primal), and only its link goes to the store;
the endpoint refuses a link to any other host. `uploadBlob` takes a `server`
for this; every other upload, the voice boost's included, still goes to
Primal. The form says that the file is on OnlyBoosts' own server, that anyone
holding the link could play it, and that I (Reed) can delete it.

The server takes audio only from the keys it lists: the 12 invited members,
OB-back's rule on the relay VPS, **live since the evening of 2026-12-18** on
Reed's go. Any other key is
refused with a 401 whose `X-Reason` says "not authorized", which the form shows
as "Voice notes are not open to your account yet."; a 413 is "too large", a
timeout (60 seconds) says so, and anything else names the status. The page's
CSP already allows the host (`connect-src` and `media-src` both take
`https:`), so no policy changed.

## Calls

Reed, 2026-12-18: "they just book a time and a way for me to contact them ...
then I'll just email them a meeting invite for the time that they picked." No
outside calendar.

- **The times offered** are one KV value, `feedback:slots`, a list of `{ start
  (ISO UTC), minutes }`. A reader edits it on `/feedback-inbox` (add a time in
  their own zone with `datetime-local`, remove one, Save Times), sent as a
  NIP-98-signed `PUT /api/feedback/slots`, readers only, cleaned to one entry
  per start, 10 to 180 minutes, in order.
- **The open times** are `GET /api/feedback/slots`, public and `no-store`: the
  offered times ahead of now that nobody has booked, and nothing about who
  booked any. The page draws them in the viewer's own zone, named.
- **A booking** is a POST of `{ type: 'call', call: { start, mode: 'video' |
  'audio', email }, text? }`. The time must be offered, ahead and not taken
  (`feedback:booked:<start>`, kept until a week after the call); a taken one
  is a 409, "Someone just took that time", and the page reloads the list. The
  entry carries the email address, which is used only for the invitation.
- **KV has no transaction**: two members booking the same time in the same
  moment at different Cloudflare locations could both be told yes. The
  read-back after the mark narrows it; both bookings reach the inbox either
  way, so Reed sees the clash.
- **The inbox** opens on Upcoming Calls (time in the reader's zone, length,
  video or audio, the email as a `mailto:`, the member's page, the note), then
  the slot editor.

## Message Me on Nostr (NIP-17)

Reed, 2026-12-19: "a button that opens up a modal ... that will send me a DM
... if they don't have NIP17 relays ... would you like to add one?"

- **The construction** (`login-widget/src/lib/nip17.js`, NIP-17 over NIP-59): a
  kind 14 rumor (unsigned, the member's pubkey, `p` = Reed, the text) sealed in
  a kind 13 signed by the member, its content NIP-44 encrypted by the member's
  signer to the recipient, then wrapped in a kind 1059 from a one-time key,
  NIP-44 to the recipient. Seal and wrap carry a random created_at up to two
  days back. A seal from a signer that signed as someone else, or added tags,
  is refused before anything is wrapped.
- **⚠️ The recipient is locked**: `DM_RECIPIENT` is Reed's key and `sendToReed`
  takes no recipient. Nothing that sends is on `window.LBLogin`; the page's
  `openNostrMessage()` opens the window, and the member's signer is reached
  only from the widget after they type and press Send. A page script cannot
  message anyone as the member.
- **Delivery**: to Reed's kind 10050 relays, read live from purplepag.es and a
  few large relays; failing those, his 10002 write relays (the window says
  so); failing every read, the relays his 10050 named on 2026-05-05. Success is
  one of his relays accepting. The member's own copy (a second seal and wrap,
  to themselves) goes to their 10050 relays, so their messages app shows what
  they sent; its failure is reported, never fatal. Every publish is bounded (8
  seconds a relay), and a relay that asks for NIP-42 auth is answered with the
  wrap's one-time key, never the member's.
- **⚠️ A member's 10050 is never written over.** Their list is read from their
  10002 relays plus purplepag.es, and "none" is concluded only when every relay
  asked has answered (the favorites lesson). Only then does the window say
  that they have no relays for private messages, so Reed cannot reply on
  Nostr, and offer to add some: relay.0xchat.com, auth.nostr1.com and nos.lol
  ticked, relay.primal.net offered, the exact event shown before they choose,
  and Add and Send or Send Without Adding. The list goes to their 10002 write
  relays plus purplepag.es. A list that exists, or could not be checked, is
  never offered, and `sendToReed` refuses an `addRelays` in any state but
  "none" (test-feedback pins it, red when the guard is removed).
- **relay.onlyboosts.social is not a DM relay** and is never offered or used:
  its policy refuses kind 1059, and strfry 1.1.3 cannot keep a reader out of
  someone else's messages.
- **The signer**: kinds 13 and 10050 are in `SIGNER_PERM_KINDS` and not in
  `SITE_SIGN_KINDS`; `signerPerms()` names `nip44_encrypt` for a remote signer.
  A member approves up to five steps: two encryptions and two seals (Reed's
  copy and their own), and the relay list when they add one.

## The Questions

Nine, in `assets/js/feedback-questions.js`, marked as draft copy for Reed. One
at a time, each skippable: what members use the site for, where they listen,
where they boost from, whether the site is easy to find one's way around, how
it feels on a phone, which of eight possible features they would use, what
they like most, what frustrates them, and whether we may contact them. The ids
are what is stored and tallied, so labels can be reworded freely and ids never
reused.

## Before Main

1. **Reed reviews the nine questions on the preview** ("Lead with them; I'll
   review"). They are still the first draft in
   `assets/js/feedback-questions.js`; reword labels freely, never reuse an id.
2. A real test from a member's signer: one survey, one booking, one voice note
   and one Nostr message to his apps. None has been sent.

## What Reed Still Has To Give

1. The times he offers for calls, entered on `/feedback-inbox`.
