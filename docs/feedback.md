# Member Feedback

*Started 2026-12-18 on branch `feedback`, at Reed's request: "a really nice
range of options of ways that you would like to leave us feedback ... we want
to listen to what you want." This is the design record; `CLAUDE.md` carries
one line pointing here.*

## What It Is

A page, `/feedback`, offering several ways to tell OnlyBoosts what works, what
does not and what to build next, and a button in the nav bar inviting the
site's own users to it. Reed reads what arrives on `/feedback-inbox`.

| Way | Where it goes | State |
|---|---|---|
| Answer a Few Questions | the private store | built |
| Type Your Feedback | the private store | built |
| Leave a Voice Note | the recording to blossom.primal.net, its link to the private store | built |
| Send Us an Email | a `mailto:` link | hidden until Reed gives an address |
| Message Us on Nostr | a link to an npub | hidden until Reed names the npub |
| Book a Call With Reed | a booking page | hidden until Reed gives the link |

The last three are static cards in `feedback.html`, shipped `hidden`; the
comment above them says how to turn each on. They are never given Reed's
personal account email.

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

`partials/nav.html` carries `<a class="nav-feedback" hidden data-feedback-button>`
on every page; `assets/js/feedback-nudge.js` (loaded by `nav.js`) reveals it.
Who is looking is a verb, so the button is never visible in server-rendered
HTML, which matters doubly now that the homepage is one shared KV copy.

The movement Reed asked for ("not a pop-up ... some movement at the top of
the screen"): the pill rises in when revealed, and a light glint sweeps across
it every few seconds, with the glyph nodding, until the member has opened
`/feedback` once; then it rests for good. `prefers-reduced-motion` turns all
of it off. Under 1200px wide it is the round icon alone; on a phone it takes
the top row's slack ahead of About (one row from 360px up, measured in
Chromium with a signed-in account button). **From 761 to 890px it is not
shown**: the desktop bar is already full there (the search at its 29px floor),
and below about 842px a signed-in member's account button already runs past
the right edge, a gap of the bar's own that the icon would widen.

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
(`FeedbackVoiceModal.jsx`), three minutes at most. The recording is uploaded
under the member's key to **blossom.primal.net**, as a voice boost's is, and
only its link goes to the store. That host is public: the link is
unguessable, but anyone holding it can play the file, and nothing there can be
deleted. The form says so in those words. Moving it to
`blossom.onlyboosts.social` is Reed's call.

## The Questions

Nine, in `assets/js/feedback-questions.js`, marked as draft copy for Reed. One
at a time, each skippable: what members use the site for, where they listen,
where they boost from, whether the site is easy to find one's way around, how
it feels on a phone, which of eight possible features they would use, what
they like most, what frustrates them, and whether we may contact them. The ids
are what is stored and tallied, so labels can be reworded freely and ids never
reused.

## What Reed Still Has To Give

1. An email address for Send Us an Email (not his personal account).
2. Which npub receives Nostr messages (his own, or the site's, if someone
   reads its messages).
3. A booking link for Book a Call With Reed (Cal.com, Calendly or similar).
4. His edit of the nine questions and the page's copy.
5. Whether the voice notes should move to `blossom.onlyboosts.social`.
6. Whether the invitation should widen beyond the 12 members who have boosted
   from the site.
