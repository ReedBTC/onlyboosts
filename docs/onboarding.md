# Onboarding: Sign-Up, The Created Account, And Its Backup

Begun 2026-11-28 on branch `onboarding`. This is the authority for the account
OnlyBoosts creates for a newcomer; `boost-login.md` (Phase 9, parked 2026-08-23)
holds the original reasoning as working notes.

## Scope And Assumptions

Until this branch the site only logged in an existing Nostr identity
(extension, pasted nsec, NIP-46). A visitor with none could boost, but the note
went out under the site's bot key and they had no profile, no page and no
favorites. Reed reopened the decision on 2026-11-28, chose to build the
onboarding in the site rather than link out (he tried nstart.me and did not
like it), and named Sidecar (`dmnyc/sidecar`) as the flow he liked.

What is built: sign-up (name, photo, bio, backup, done), log in with a backup,
and the account menu's backup and sign-out. What is deliberately not built yet:
the wallet step Sidecar ends on (Reed: "let's hold off on the wallet"), and
camera scanning of the backup sheet's QR.

## The Vocabulary Rule

User-facing copy says **sign up, log in, account, backup**. Never nsec, npub,
key, relay or signer (`no-nostr-vocabulary-for-newcomers`). Two deliberate
exceptions: the restore screen says the code "starts with nsec1", because that
is literally what is printed; and the backup sheet's footnote says the account
is a Nostr account whose code other apps call an "nsec", for the reader who
later meets another Nostr app. The login modal's existing three methods keep
their own names; the sign-up card above them does not use them.

## The Flow

The order is Sidecar's: the profile comes before the backup so the sheet
carries the name.

1. **Create Your Account.** A name, required. Prefilled from the boost modal's
   "From" field when the sign-up started at that modal's Log in button.
2. **Add a Photo.** Optional. Centre-cropped to 512px and re-encoded as JPEG in
   a canvas (`squareImage.js`), which also strips EXIF and with it any GPS
   position, then uploaded to `blossom.primal.net` signed by the new key.
3. **About You.** Optional bio, 300 characters. "Create account" is pressed here.
4. **Save Your Backup.** Download the backup sheet (a one-page PDF), copy the
   code, or show it with its QR. Skipping asks once more and says what is lost.
5. **Welcome to OnlyBoosts.** Then the site's sign-in lands.

**The account exists from the Create press and not before.** Until then the key
lives only in the component and signs nothing but the photo upload; closing the
modal discards it. After the press the key is kept, the session is saved and
the profile is published, so closing at the backup step finishes the sign-up.
`setUser` waits for the modal to close, so the imported-podcasts offer, the
feeds and any queued action react after the member has seen the backup step.

**What the account publishes**: a kind 0 with only the filled fields (`name`
and `display_name` from the one name field), and a kind 10002 listing
`nos.lol`, `relay.ditto.pub` and `relay.primal.net` for read and write and
`relay.fountain.fm` for write (`ACCOUNT_RELAYS`, chosen from the measured table
in `docs/relay-sets.md`). Both go to the publish set. An event no relay
acknowledges waits in `lb_local_unpublished_v1` and is offered again on each
page load that restores the account. No kind 3 is published; nobody is
followed on the member's behalf.

## Where The Key Lives

A new session method, `local`: `{ method, pubkey, npub }` in `lb_nostr_session`,
and the key in `lib/localAccount.js` under the same browser lock as the NIP-46
phone fix (`secretAtRest.js`): AES-GCM under a non-extractable WebCrypto key in
IndexedDB, ciphertext in localStorage at `lb_local_key_v1:<pubkey>`, one slot
per account. A dump of either store is useless on its own; a script running
live on the origin can unwrap it. That is the trade any login that survives a
page load makes on a website, and it is the same class of exposure the NIP-46
secret already carries. When the browser refuses the lock (an old WebView, a
private window that refuses IndexedDB) the key lasts the tab in sessionStorage
and the backup step says so.

**⚠️ Only an explicit, confirmed sign-out removes the key.** For this method the
key is the account, so `forgetAccountKey` has one caller, `api.logout()`, which
the account menu reaches only after a second press that says whether a backup
exists. A restore that cannot read the key answers `permanent` (signing the
member out with "Log in with your backup to get it back") only when the key is
truly gone: no copy (`missing`), a lost lock (`no-key`) or a copy that does not
open (`bad`). Storage that failed this once (`error`) is `transient`, and the
account is intact on the next page load. `clearSession` and the forced logout
never touch the key.

**The lock's own fix, 2026-11-28.** `wrappingKey` used to await `generateKey`
between its IndexedDB get and put. The spec lets a transaction commit once a
turn of the event loop passes with no pending request, so the put could land on
a finished transaction. Chromium tolerated it (measured: a fresh profile stored
and reopened the key); Safari was not measured. The candidate key is now made
before the transaction opens. This also covers the NIP-46 phone sign-in, which
uses the same function.

## The Backup Sheet

`lib/backupSheet.js` writes the PDF by hand: PDF 1.4 with the standard
Helvetica, Helvetica-Bold and Courier, ruled lines, and the QR as vector
rectangles read off the QR the modal already renders (qrcode.react's SVG path).
No PDF library, because the bundle loads on every page and this is the one file
that ever holds a member's key. Every string is folded to ASCII; a name with
nothing left after folding prints as "your account". The QR uses error
correction level M. Measured 2026-11-28: the rendered sheet's QR decodes (OpenCV)
to exactly the printed code.

The sheet carries the name, the date, the QR, the code in seven-character
groups, how to log back in, three plain cautions, and the public address in
small type. Nothing is uploaded; the PDF is built in memory and downloaded.

## Log In With A Backup

From the login modal ("Made one here before? Log in with your backup"), the
sign-up's first step, and the sheet's instructions. The code is read however it
arrives (grouped, uppercased, `nostr:`), the account's profile is shown for
confirmation, and on "Log in" it is kept under the lock like a created account
and marked backed up. **This persists a pasted key**, where the login modal's
existing "Login with Key" still holds one in memory only; see Open Questions.

## The Account Menu

For a `local` account only: an Account Backup section (backup saved, or "Not
backed up" in the warning colour with the cost) and a button that reopens the
backup step; and a two-press sign-out whose first press says what signing out
costs, with "Back up first" when there is no backup.

## Open Questions

- Whether the existing "Login with Key" should also offer to stay logged in,
  now that the same storage exists. Today a pasted nsec there lasts one page.
- The wallet step, last, per Reed. Sidecar uses Rizful; BMB uses Spark.
- Whether the nav gets its own Sign up beside Log in, or the login modal's
  card is enough.
- Camera scanning of the sheet's QR on the restore screen (BarcodeDetector
  where it exists; a decoder library otherwise).
- A nudge on the nav pill while an account has no backup.
