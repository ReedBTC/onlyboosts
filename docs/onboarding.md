# Onboarding: The Nostr Account Created Here, And Its Backup

Begun 2026-11-28 on branch `onboarding`. This is the authority for the Nostr
account OnlyBoosts creates for a newcomer; `boost-login.md` (Phase 9, parked
2026-08-23) holds the original reasoning as working notes.

## Scope And Assumptions

Until this branch the site only logged in an existing Nostr identity
(extension, pasted nsec, NIP-46). A visitor with none could boost, but the note
went out under the site's bot key and they had no profile, no page and no
favorites. Reed reopened the decision on 2026-11-28 and chose to build the
onboarding in the site rather than link out (he tried nstart.me and did not
like it), following Sidecar (`dmnyc/sidecar`).

Built: create a Nostr account (name, photo, bio, a password-locked backup, a
wallet to connect, the apps it works in), log in with that backup (pasted or
from Google Drive), and the account menu's backup and sign-out. Not built
yet: the starter wallet, a Spark wallet for a newcomer with none (decided
2026-11-28, below; Reed had first held the wallet back, then took it on), and
camera scanning of the backup sheet's QR.

**The existing login's behaviour is out of scope** (Reed, 2026-11-28: "our
existing login with Amber and stuff... has been working so well... I don't
want to mess that up"). Later the same day he asked for its layout to change
(below); every way in still behaves as it did.

## The Vocabulary: Nostr, Named

The first preview hid Nostr (the August rule: "call them accounts and
backups"). Reed reversed that for the sign-up the same day: the member must
know they are getting a Nostr account and a private key that other apps log in
with, "not a password", or the account's portability reads as a strange
cross-site login. So the copy says **Nostr account** and **Nostr secret key
(nsec)**, explains once that it is a private key, not a password (it cannot be
reset or changed, whoever holds it is you, OnlyBoosts keeps no copy), and ends
on the other apps it works in. It still avoids jargon that means nothing to a
newcomer: relays, NIP numbers, kinds, bunkers. The boost modal's own copy
("From / Your name", "Log in", "Private Boost") was not part of the revision.

## The Login Modal

Reed, 2026-11-28, reviewing it on his phone: Nostr Connect is how nearly
everyone logs in, and a newcomer had to scroll a long way to reach the sign-up.
So, from the top:

1. **Nostr Connect.** On a phone, the Open in Signer App button, the waiting
   line and the "didn't see your approval" retry, then two closed drawers:
   **Other options** (copy the connection link; paste a bunker string) and
   **Troubleshooting** (which signer the link opens; the Amber notes, which
   point at the bunker URL under Other options). On a desktop, the Scan QR and
   Paste string tabs as before; they were already compact.
2. **The extension**, on a desktop always and on a phone only when one is
   there.
3. **Paste your nsec**, a closed drawer.
4. After an "or" rule, the sign-up card: **Don't have an account?**, a
   **Create an account** button, and **Made one here before? Log in with your
   backup**.

**The card does not say Nostr** (Reed, the same day). On the login screen it
reads like any site's sign-up; the onboarding names the Nostr account from its
first step on. Reed's reasoning for the card's place: most people pressing Log
in already have a Nostr login, and a newcomer creates an account once and logs
in every time after. `test-onboarding.mjs` pins the order, the closed drawers
and the card's wording.

## The Flow

The order is Sidecar's: the profile comes before the backup so the sheet
carries the name. Five steps.

1. **Create Your Nostr Account.** A name, required; prefilled from the boost
   modal's "From" field when the sign-up started at that modal's Log in.
2. **Add a Photo.** Optional. Centre-cropped to 512px and re-encoded as JPEG in
   a canvas (`squareImage.js`), which also strips EXIF and with it any GPS
   position, then uploaded to `blossom.primal.net` signed by the new key.
3. **About You.** Optional bio, 300 characters, and **a Lightning address**
   (Reed, 2026-12-12), optional, published as `lud16`: trimmed, a
   `lightning:` prefix dropped, lower-cased (`cleanLud16`). A mistyped one
   holds "Create account" and says so once the field is left, never while it
   is half typed. "Create account" is pressed here.
4. **Save Your Secret Key.** What the key is (a private key, not a password;
   it can't be reset; OnlyBoosts keeps no copy), then **Copy secret key** and
   Show, with one line: copy it into your password manager, or write it down.
   Then **Keep Your Key in a Signer App**, chosen by device. Kept short enough
   to scroll on a phone; the card's height is capped so only the card
   scrolls, never the overlay behind it. The account menu's "Back up your
   Nostr key" opens this same screen.

   **⚠️ THE PLAIN KEY IS THE DEFAULT AND NO FILE OF IT IS EVER OFFERED**
   (Reed, 2026-12-09, reversing his 2026-11-28 password-locked default). Adam
   (Pod Monster) tested the sign-up on an iPhone and did not know what an
   ncryptsec was or what to write down where. Asked what the popular apps do,
   the answer was the plain key: Damus tells you to copy it into a password
   manager; few apps read a locked key (Amethyst, Amber, Formstr; Boost Me
   Bitch refuses one). A downloaded plain key, though, is a secret left in a
   phone's Downloads folder and forgotten, so the plain key is copied or
   shown and never saved as a file. A sample password-locked PDF (AES-256,
   opens in any PDF reader) was tried the same day on Windows and Android
   and worked, and was set aside: its password check is far quicker to guess
   against than NIP-49's, and the default no longer needs a file.

   **Lock It With a Password (advanced)**, folded closed under the default:
   NIP-49, explained in one paragraph (what it is; it opens on OnlyBoosts,
   Amethyst and Amber; other apps want the plain key, which "Back up your
   Nostr key" in the account menu copies). A password of at least 8
   characters, typed twice, then the locked sheet (PDF), Google Drive (when
   configured; locked keys only) and Copy locked key. This is the only thing
   on the screen that makes a file.

   **⚠️ A COPY IS NOT A BACKUP** (the Coordinator's finding of 2026-12-10;
   Reed, 2026-12-12). Copy puts the key on the clipboard, which the next copy
   overwrites, so Copy alone no longer marks the account backed up (which
   silences the menu's reminder and the sign-out warning). Copying or showing
   a key brings up **I've saved it** beside that key, and the same press
   stands in for "Stay and back up" in the skip warning once a key was
   taken. That press, the locked sheet and Drive are the three things that
   set `backedUpAt`.

5. **Connect a Wallet.** A newcomer is here to boost, and a boost needs a
   wallet (Reed, 2026-11-28). **First and open, in the accent-bordered box:
   Connect a Standalone Wallet** (Reed, 2026-11-29, after trying it on his
   phone): the browser extension when there is one, a Nostr Wallet Connect
   string otherwise, through the same `wallet.js` facade as the account menu
   (the new account's signer is already on the NDK, so the connection is
   encrypted to the account and kept like any other), and **Wallets you can
   connect**, a full-width row with a strip of their icons (`AppRows.jsx`,
   also in Connect Wallet and the nudge bar's "Why?"), in Reed's two
   groups and order (2026-12-12, `WALLET_GROUPS` in `lib/nostrApps.js`):
   Alby Hub under **"Run a Node: Most Compatible"** (it keysends), and
   Minibits, Cashu.me, Primal, Coinos and Rizful under **"No Node Solutions:
   Less Compatible"**, with his line: "These will not pay keysend splits
   (still commonly used by podcasters and musicians), but can connect to other
   Nostr apps and are available for Lightning payments." The headings before
   were "Pays Every Split", which Reed said is not true, and "Quick to Start".
   None of that group keysends (Coinos on Reed's word, 2026-12-12). The step's
   lead and the folded starter wallet's lines are Reed's words too ("easy to
   set up but is not easy to use outside of OnlyBoosts"; "a standalone
   Lightning wallet with Nostr Wallet Connect (NWC) is the recommended good
   practice"), as are Connect Wallet's and the starter wallet window's.
   **Folded under it: the starter wallet** (below). Skippable; Back returns to the backup step, and
   skipping the backup still lands here.

   **The words: "standalone wallet", never "a wallet of your own"** (Reed): the
   starter wallet is the member's own too. What makes the other kind better is
   that it works with every app, Minibits included, where the starter wallet
   lives in this site. Paying every split is a separate claim, made only of
   one's own node or Alby Hub.

Then **Your Nostr Account Is Ready**: two checked lines (the boosts go out
under this account; it logs in to other apps that support Nostr; Reed asked
for lines, not a paragraph), the apps it works in drawn as an app store's
rows, and the site's sign-in lands. Skipping the backup, by its button or by the X on either backup
step, asks once and says what is lost.

**The account exists from the Create press and not before.** Until then the key
lives only in the component and signs nothing but the photo upload; closing the
modal discards it. After the press the key is kept, the session is saved and the
profile is published, so closing on a backup step finishes the sign-up.
`setUser` waits for the modal to close, so the imported-podcasts offer, the
feeds and any queued action react after the member has seen the backup steps.

**What the account publishes**: a kind 0 with only the filled fields (`name`
and `display_name` from the one name field), and a kind 10002 listing
`nos.lol`, `relay.ditto.pub` and `relay.primal.net` for read and write and
`relay.fountain.fm` for write (`ACCOUNT_RELAYS`, chosen from the measured table
in `docs/relay-sets.md`). Both go to the publish set. An event no relay
acknowledges waits in `lb_local_unpublished_v1` and is offered again on each
page load that restores the account. No kind 3 is published; nobody is
followed on the member's behalf.

## The Optional Password Lock

The default from 2026-11-28 to 2026-12-09 (Reed's "password protected"); since
2026-12-09 the advanced option under the copied plain key (Save Your Secret
Key, above). The lock is NIP-49 (`ncryptsec`, scrypt at log_n 16,
XChaCha20-Poly1305), via `nostr-tools/nip49`; Sidecar prints the same format.
Measured on this machine: about 0.33 s to lock and the same to open; a phone
takes a second or two, so the step yields a frame for its spinner. A locked
key is 162 characters. The onboarding opens the lock once with the password
before offering it, so a backup that does not open is never handed out.

The trade, stated on the step: a locked sheet or file is useless to whoever
finds it, and a forgotten password loses it for good. Login takes a locked key
or a plain one, so a member who saved a locked backup while it was the default
is never stranded.

## Where The Key Lives In The Browser

A session method, `local`: `{ method, pubkey, npub }` in `lb_nostr_session`, and
the key in `lib/localAccount.js` under the same browser lock as the NIP-46
phone fix (`secretAtRest.js`): AES-GCM under a non-extractable WebCrypto key in
IndexedDB, ciphertext in localStorage at `lb_local_key_v1:<pubkey>`, one slot
per account. A dump of either store is useless on its own; a script running
live on the origin can unwrap it. That is the trade any login that survives a
page load makes on a website, and the NIP-46 secret already carries it. When
the browser refuses the lock (an old WebView, a private window that refuses
IndexedDB) the key lasts the tab in sessionStorage and the backup steps say so.

**⚠️ Only an explicit, confirmed sign-out removes the key.** `forgetAccountKey`
has one caller, `api.logout()`, which the account menu reaches only after a
second press that says whether a backup exists. A restore that cannot read the
key answers `permanent` (a toast: log in with your backup) only when the key is
truly gone: no copy (`missing`), a lost lock (`no-key`) or a copy that does not
open (`bad`). Storage that failed this once (`error`) is `transient`.
`clearSession` and the forced logout never touch the key.

**An account created here is never signed out for a storage failure, and its
retries stop.** Every other kind of session is signed out after two failed
restores in a page load (`MAX_STUB_RESTORE_ATTEMPTS`). An account created here
is exempt, since its key cannot be typed back in by a member with no backup;
at the same count its queued actions are dropped, the counter resets, and a
toast says to try again or reload, so a press gets two tries (three when it
lands during the page-load restore, which is not counted) and never a loop
(`drainAfterTransient`; the exemption alone cycled through storage opens until
a reload, Coordinator's review, 2026-11-29).

**The lock's own fix, 2026-11-28.** `wrappingKey` used to await `generateKey`
between its IndexedDB get and put. The spec lets a transaction commit once a
turn of the event loop passes with no pending request, so the put could land on
a finished transaction. Chromium tolerated it (measured: a fresh profile stored
and reopened the key); Safari was not measured. The candidate key is now made
before the transaction opens. This also covers the NIP-46 phone sign-in.

## The Backup Sheet

`lib/backupSheet.js` writes the PDF by hand: PDF 1.4 with the standard
Helvetica, Helvetica-Bold and Courier, ruled lines, and the QR as vector
rectangles read off the QR the modal already renders (qrcode.react's SVG path,
error correction M). No PDF library, because the bundle loads on every page and
this is the one file that ever holds a member's key. Every string is folded to
ASCII; a name with nothing left after folding prints as "your account".

Two variants. **Locked** (the default): the ncryptsec in six lines of three
nine-character groups, "opens only with your backup password, which is not on
this sheet", and caveats about keeping the password apart. **Plain**: the nsec
in three lines of three sevens, and "anyone holding this sheet can use the
account". Both carry how to log back in, a paragraph naming the other apps and
signer apps the key works in, and the public address. Measured 2026-11-28: both
QRs decode (OpenCV) to exactly the printed key. Nothing is uploaded; the PDF is
built in memory and downloaded.

## Signer Apps And Other Apps

`lib/nostrApps.js`, every link opened on 2026-11-28.

| Device (from the user agent) | Signers, in order |
|---|---|
| Android | Amber, on its Zapstore page (no longer on Google Play, which answered 404), then Zapstore's own download for anyone who must install the store first (Reed's pick) |
| iPhone, iPad | Clave (clave.casa; a TestFlight beta, and the copy says so), then Primal. Reed: lead with Clave |
| Chrome, Brave, Edge | Sidecar (Chrome Web Store), nos2x, Coaster (Sidecar's maker, a smaller signer for several accounts; Reed, 2026-12-29) |
| Firefox | Sidecar (Mozilla's add-on store), nos2x-fox, Coaster (Sidecar was left out 2026-12-12 to 2026-12-29 while it was off that store; its developer reported it back, 1.22.2, onlyboosts#7) |
| Desktop Safari | Sidecar for Chrome and nos2x-fox for Firefox, since Safari has neither |

Every app the onboarding names, the signers included, is a row like an app
store's (Reed, 2026-11-28): a rounded-square icon, the name, what it is
(website, Android app, Firefox add-on), a line on what it does, and an Open or
Get button. The icons are 168px PNGs in `assets/apps/`, each taken that day
from the app's own site or source repository and flattened onto its own
ground; nos2x and nos2x-fox, whose marks have no ground, sit on white. CSS
rounds the corners.

**Boost Me Bitch is set apart, under a pill reading Kind 10333 Compatible**,
in a card with the accent border, because it is how Reed uses the site:
favorite on OnlyBoosts, play and boost in Boost Me Bitch. The pill names the
protocol the apps share, the event the PC 2.0 Favorites spec defines
(`docs/favorites.md`), not a role. Two labels came before it the same day:
Companion App, which Reed withdrew because he had never agreed it with Chad,
and Other PC 2.0 Favorites Apps, which read as people's favorite apps. Reed
asked for something technical and short that says the apps share a common
language; a protocol name also lets any app that implements the list join.
StableKraft also reads and writes the list and is not on it yet. The card
lists what the pairing gives (the
favorites are already there; it plays podcasts and music and boosts as you
listen; its boosts show on OnlyBoosts, which indexes them as `boostmebitch`)
and says to log in there with a signer app, since its website takes no pasted
key. **On Android only, Boost Me Buddy sits beside it**: the same player as an
Android app (package `com.boostmebuddy`, a Trusted Web Activity around
boostmebuddy.com), linked to its Zapstore page. Boost Me Bitch itself has no
store listing; its APK ships from GitHub releases alone (BMB's
`docs/android.md`).

**Other Apps With Nostr Login**, Reed's order: **V4V Music** (website; its login
method was not verified, it is closed source), **Fountain** (iPhone and Android;
imports a key in its Nostr settings), **Primal** (iPhone, Android and web).

## Log In With A Backup

From the login modal's card, the sign-up's first step, and the sheet's
instructions. The key is read however it arrives (grouped, uppercased,
`nostr:`); a locked key asks for its password; the account's profile is shown
for confirmation; on "Log in" the key is kept under the lock like a created
account and marked backed up. **This persists a pasted key**, where the login
modal's existing "Login with Key" still holds one in memory only.

## Google Drive

`lib/googleDrive.js`, modelled on BMB's (`lib/nostr/drive-backup.ts`, itself
ported from Wisp). The browser asks Google for a short-lived token for one
scope, `drive.appdata`, and writes one small file to the account's hidden
per-app folder: `{ v: 1, ncryptsec, savedAt }` under an opaque name. Only a
locked key is ever written; the plain key is refused before any request. The
restore lists the folder, asks for the password, and offers every account that
password opens.

**⚠️ The folder belongs to the Google Cloud project, not the domain.** A backup
saved through OnlyBoosts can be restored only through OnlyBoosts; Boost Me
Bitch's Google sign-in cannot see it. It is a recovery route for this site, not
a way to carry the account elsewhere; the key itself does that. (Sharing BMB's
OAuth client would make one backup serve both sites, at the cost of the
consent screen saying "BoostMeBitch"; that is Chad's project and was not
pursued.)

**⚠️ It is off until `GOOGLE_CLIENT_ID` in `googleDrive.js` is set**; every
Drive button reads `driveConfigured()`. **Turning it on also means adding
`https://accounts.google.com/gsi/` to `script-src` on every page** (the eight
shells and the five edge-rendered pages), and only that path: the whole host
was there until 2026-12-16 and was dropped on Chad's security review (M1),
because public CSP-bypass lists name JSONP endpoints on it.
`test-onboarding.mjs` fails if the client id and the policies disagree. The
share card frames keep their own stricter policy.

**Setup, Reed's to do** (BMB's `docs/ops.md` has the measured path):

1. In Google Cloud Console, a project for OnlyBoosts; the Google Auth Platform
   (consent screen) with the app name, logo, home page and privacy policy URL.
2. Data Access: add the scope `.../auth/drive.appdata`. It is non-sensitive
   (BMB, 2026-07-29), so only brand verification applies: no security review.
3. Clients: a Web application client. Authorized JavaScript origins
   `https://onlyboosts.social`, `https://preview.onlyboosts.social`,
   `http://localhost:8788`. No redirect URIs.
4. While unverified, add test users (the Audience page) or publish; Google's
   brand verification wants a privacy policy page on the domain, linked from
   the homepage, and a homepage line saying what the Google access is for.
   `/privacy` was written on 2026-12-12 and carries Google's Limited Use
   statement; it waits on branch `google-drive` (Reed, the same day: the page
   describes the Drive backup, so it ships with it), with its footer link and
   sitemap entry.
5. Put the client id in `GOOGLE_CLIENT_ID`, rebuild the widget.

## The Nudge Bar

Reed, 2026-12-12: the onboarding's advice (a signer app for the key, a
standalone wallet for the sats) is lost on anyone who never sees it, or who
moves on from it. So one slim line sits **above** the site's bar on every page
(`NudgeBar.jsx`, rules in `lib/nudges.js`), in the page's flow, so it scrolls
away and the bar stays the only sticky thing. **The shape is the account
notice Slack, Discord and Gmail use** (Reed, the same day, with a screenshot,
after a first version under the bar read too large): a brand-tinted strip, an
info mark, one sentence, then **"Why? · Not now"** inline. The sentence names
what to consider, in Reed's words of the second round (the same day): *"You
logged in by pasting your secret key; consider using a signer app"*, *"Your
secret key is saved in this browser; consider using a signer app"* for an
account created here, and *"You are boosting from the starter wallet;
consider using a standalone wallet"*. "Not now" sits beside "Why?" because at
the strip's far end it was too far away to dismiss easily. The tint is the
accent at low strength, so it stays in the palette in both themes; the text is
`--ink`, because `--brand-dd` as text fails on the dark ground. "Why?" opens a
window that explains why and then shows how; its opening paragraphs are
Reed's words.

- **A key this website holds** gets "Why?": the signer apps for the
  device from `signersFor`, and three steps. **Every such account is nudged,
  however it began** (Reed, 2026-12-12: "everyone, if you put your NSEC into
  the website, you should get it, no matter where you created it"); until
  then an account created here was left out. The words follow where the key
  is (`keyHeld` in `lib/nudges.js`):
  - **pasted** (an nsec pasted at login: a key-held signer on a session not
    saved as `local`): the tab holds it and it is pasted again each visit;
    the steps are get a signer, import the same nsec, sign out and log in
    with Nostr Connect or the extension.
  - **saved** (an account created here, the session saved as `local`): this
    browser keeps the key; the steps are get a signer, copy the key from the
    account menu and import it, then sign out, **which removes the key from
    this browser** (the menu's own sign-out confirms first and says whether
    a backup exists), and log in with the signer.
- **The starter wallet paying** (the account menu's own test for "Switch to a
  standalone wallet") gets Reed's paragraph, three steps, the wallet groups
  Connect Wallet shows (`WalletGroups`) and "Connect a standalone wallet",
  which opens the existing Connect Wallet and its retire-and-move. The first
  version led with the keysend measurement (58% of a boost's sats on the top
  40 podcasts go to node splits); Reed's words replaced it, and the keysend
  point now rides the "No Node Solutions" group's line.

One line at a time, the key first, **centred** in the strip (Reed, round
three). "Not now" hides that line for that account for 7 days
(`NUDGE_SNOOZE_DAYS`, this browser only), then it returns. The menu's
35,000-sat line is unchanged.

**⚠️ BOTH LINES STAY IN THE ACCOUNT MENU FOR GOOD** (Reed, 2026-12-12: "at any
moment, if they're ready, they can have an easy way"), whatever "Not now"
said, stacked in one tinted band under Edit profile, the key line first and
the wallet line under it (Reed, round five: "stacked up where you have the
nsec warning"; round four had put the wallet line in the Lightning Wallet
section). Each is its own sentence with its own "Why?". Same words, same
window: the nudge host owns that window
(`NudgeHowWindow`, opened by `openNudgeHow`), so it opens from the menu even
while the bar is put off.

## The Account Menu

For a `local` account only: a Nostr Key Backup section (backup saved, or "Not
backed up" in the warning colour) and a button that opens the protect and save
steps; and a two-press sign-out whose first press says what signing out costs,
with "Back up first" when there is no backup.

For any signed-in member: **Edit profile**, under the pill.

## Edit Profile

Reed, 2026-12-12: "we should also offer them the ability to edit their profile
after their account is setup." The onboarding's four fields on one screen
(name, photo, bio, Lightning address), for any signed-in member, from the
account menu (`ProfileEditModal.jsx`, rules in `lib/profileEdit.js`). The kind
0 is the member's whole public profile and every Nostr app they use writes it,
so:

- **Only what the member changed is written.** The newest kind 0 found (the
  read pool, the member's write relays and the publish set, plus a sign-up's
  kind 0 still queued) is the base. Every field the form does not edit
  (banner, website, nip05, lud06, anything another app added) and the event's
  tags go back out as they were, and a field the form edits is written only if
  its value moved. A new name becomes `display_name`; `name` follows only where
  it equalled the old display name or was missing, since elsewhere it is often
  a handle. A bio written elsewhere longer than the sign-up's 300 characters is
  never cut by opening it here. The replacement is dated one second past the
  base when the clock is behind it.
- **⚠️ The read waits for the member's own write relays** (the Coordinator's
  check, 2026-12-13). NDK ends a read once two relays and half of those
  connected have answered, and the write relays added a moment before are
  usually still connecting, so a newer profile kept only there (an edit made
  in another app) was missed and Save wrote older fields back over it.
  `fetchLatestProfile` now ends when every relay has answered, or when NDK's
  quorum is in and each write relay has answered, or at 8 seconds.
- **An existing Lightning address the rule refuses never holds Save.** Only an
  address typed here is checked; an LNURL or host:port someone keeps in
  `lud16` stays as it was while the other fields save.
- **Nothing goes out over a profile that could not be found** unless the
  member presses "Start a new profile", under a line saying it replaces a
  profile kept in another app. A relay that did not answer looks exactly like
  a profile that does not exist.
- The photo uploads as the onboarding's does, signed by the session's signer.
  The save needs at least one relay to accept it, then updates the menu and
  the cached pill, and for an account created here its saved name, photo and
  bio, and drops a sign-up kind 0 still queued.

## The Starter Wallet

A Spark wallet this site opens for any signed-in account: folded under the
standalone wallet on the onboarding's wallet step, and in the Connect Wallet
modal, plainly for an account created here and after "a standalone wallet is
better: it works with every app you use" for anyone else (Reed, 2026-11-29:
"available, but discouraged"). Built 2026-11-28/29
(`lib/starterWallet.js`, `lib/nostrSelf.js`, `src/spark-entry.js`,
`components/StarterWalletPanel.jsx`, `StarterWalletModal.jsx`). Reed's
decisions:

- **Spark, as Boost Me Bitch does it** (`@buildonspark/spark-sdk`), rather
  than Sidecar's Rizful: the sats stay with the member, and neither can
  keysend, so that does not separate them.
- **It is the wallet saved on the account, shared with Boost Me Bitch.** The
  words live at BMB's backup address (kind 30078, `d`
  `boostmebitch:wallet:spark`, NIP-44 to self, the bare words), and they are
  chosen in BMB's order (`wordsPlan`): this device's copy; **the wallet saved
  on Nostr**, so a wallet made on BMB opens here; when this site holds the key
  (an account created here, or a pasted nsec), the key's derivation (BMB's:
  HMAC-SHA256 keyed `bmb-spark-wallet`, the first 16 bytes as 12 words, opened
  at the SDK's default account, 1 on mainnet); otherwise new words. The 12
  words also open it in Primal and Blitz.
- **The backup is replaceable, and a wrong publish destroys a funded one.**
  New or derived words are written only when `nos.lol` and `relay.primal.net`
  both answered and neither held a backup (`TRUST_RELAYS`: BMB writes there
  every time, and both store this kind; "any two relays answered" let a
  timeout at the one holding a funded backup read as none). **New words count
  as saved only when both of those took the backup** (`landedWhereRead`): the
  publish set also reaches relays nobody reads it from, and a backup taken only
  there looked saved while the next device found nothing and made a second
  wallet. A publish that misses either is sent again, the same signed event,
  straight to the one that missed with a 10 s wait (`ensureWhereRead`; primal
  is outside NDK's pool and its cold connect from a phone misses NDK's 2.5 s),
  and only then refused. A backup found, or left unchanged by a restamp, is
  sent to both the same way, best-effort, so one sitting only on ditto or
  damus is healed. A socket that drops before its relay answers is dialled
  once more inside the deadline (primal answered 101, 502, 101 in a row on
  2026-11-29), for reads and sends alike. New words not saved are refused rather than handed out; a
  saved backup is only ever republished with its own content.
- **Any account, a signer prompt only on a press.** Where the site does not
  hold the key, reading or writing the backup goes to the signer (NIP-44 only,
  never the NIP-04 fallback the NWC blob allows: other apps read it). So it is
  never opened unasked: Connect Wallet offers "Open the starter wallet saved
  on Nostr", and once opened, this device keeps the words under the browser
  lock (`secretAtRest.js#storeTextAt`, the Nostr Connect secret's trade) so a
  page load asks nothing. A sign-out drops this device's copy and record.
- **Saved on Nostr, never "on Boost Me Bitch"** (Reed, 2026-11-29): the
  account is where it lives, and any app following BMB's lead may write it.
- **Named a starter wallet throughout**: for getting going, with a move to a
  standalone wallet expected. A nudge to move the sats appears at **35,000
  sats**; nothing is capped.
- **Not in Firefox**, accepted: one of Spark's three operators
  (`2.spark.flashnet.xyz`) sends a CORS header Firefox refuses (BMB #304).

Limits it carries, stated before it was built: no keysend (the measurement in
`docs/money-paths.md`); 0.25% plus routing per Lightning send, free to receive
(Spark's docs); no send-max in the SDK, so emptying it means paying an invoice
for the balance less the estimated fee.

**The SDK is its own file, and it is large.** The widget is one IIFE with
every dynamic import inlined, so the SDK is a fourth build target,
`assets/widgets/spark-wallet.js` (`vite.spark.config.js`, an ES module), which
`starterWallet.js` imports at runtime with the widget's own `?v=` (read off
the widget's script tag), only when a starter wallet opens. Measured
2026-11-28: **6.9 MB, 2.8 MB gzipped**, nearly all of it two WASM signing
modules the SDK inlines as base64 (BMB's docs say 153 KB gzipped, which leaves
them out). It is the same SDK BMB ships; the cost lands only on a member who
uses a starter wallet, and the service worker caches it on first use (it is
not precached). **Each site version is a new URL**, so a starter wallet
downloads it again after a deploy; a name hashed from the chunk's own content
would spare that, and is the step to take if it starts to matter. In headless Chromium against the live
operators it opened a fresh wallet in 1.3 s and returned a mainnet invoice.

**What the wallet does**: open or make it (the words above, marked active,
the retired tag cleared); add sats (an invoice and its QR, polled until paid,
then a large check and "Received N sats" in its place, since Reed found the
small line under a QR still on screen too easy to miss); move sats out
(everything to the wallet that now pays, through NWC `make_invoice` or WebLN
`makeInvoice`; or to a pasted Lightning address; or pay a pasted invoice);
leave a leftover behind (a balance less than the fee to move it offers "Leave
these N sats behind", which drops the account menu's line and leaves the sats
in the wallet, still saved on Nostr; Reed, 2026-11-29, after three sats would
not move); show the 12 words on a press; and the nudge at 35,000 sats in the
panel and the account menu.

### Replacing It Without It Coming Back

Reed's requirement, from Boost Me Bitch: there the starter wallet kept
loading at login after he had replaced it with his own NWC wallet. The cause,
read in BMB's code on 2026-11-28: the "do not restore" mark
(`bmb:spark:opted_out:<npub>`) lives in one browser's storage, while the
wallet comes back from the account's backup on the relays. Any other browser,
a cleared one, or a phone restores it at sign-in, and with no NWC connection
on that device it pays. The rules here:

1. **Retired is a tag on the wallet's own backup**, `["status","retired"]`,
   never a mark in one browser (2026-11-29; it replaced a separate
   `onlyboosts:wallet:starter` event the day before). Every device and every
   app that reads the backup sees it, and it is plain, so checking it decrypts
   nothing and asks no signer. Retiring republishes the backup with the same
   content and the tag; reactivating republishes it without. The newer of the
   backup and this device's record wins; **a payment waits for this session's
   read** (up to 6 s), so a wallet retired elsewhere never pays here. The read
   runs at login wherever this site holds the key (an account created here, or
   a pasted nsec), so the wallet saved on Nostr is in the account menu at once,
   and when Connect Wallet opens for anyone else (Reed, 2026-11-29: a wallet
   made on his phone was not found after he pasted the nsec on his desktop;
   only Connect Wallet read it). The leftover balance stays on the device: a balance does
   not belong on a public relay.
2. **One wallet pays.** Connecting another wallet while the starter wallet is
   in use starts the switch; it never leaves two live.
3. **The switch moves the sats first.** One button, "Move N sats to your new
   wallet": when the new connection grants `make_invoice`, the new wallet is
   asked for an invoice for the balance less the fee estimate and the starter
   wallet pays it; otherwise a Lightning address or an invoice is pasted.
4. **A balance is never hidden.** Sats left behind (a remainder, or a move
   that failed) keep a line in the account menu, "Starter wallet: N sats
   left", until it is empty.
5. **Nothing is deleted.** The backup stays on the relays (retired, not
   removed), and for an account created here the key derives it again;
   "Reopen starter wallet" stays in Connect Wallet.
6. **Boost Me Bitch does not read the tag yet.** Its "do not restore" mark is
   still per browser, so a starter wallet retired here can still open there.
   **The request to Chad** (Reed, 2026-11-29): keep that mark on Nostr, as
   this same `["status","retired"]` tag on the backup, written when a Spark
   wallet is replaced or disconnected and honoured at login.

**The way off it is in the account menu** (Reed, 2026-11-29, after moving a
BMB Spark wallet here and finding no obvious way to replace it): while the
starter wallet pays, the menu offers "Add or move sats", **"Back up starter
wallet"** and **"Switch to a standalone wallet"**, which opens Connect Wallet
with a line saying the starter wallet will hand over. The backup (Reed,
2026-11-29: he made one, looked for a backup step and found the words only at
the bottom of "Add or move sats") says the wallet is saved, encrypted, on the
account, and offers its 12 words as the copy that does not depend on Nostr; it
is also under the wallet in the sign-up's wallet step, once one is made. A wallet saved on Nostr is offered at the top
of Connect Wallet in a filled card, "Use the wallet saved on Nostr", the same
words for a saved Spark wallet and a saved connection string (the connection
string first when both are there, as BMB prefers NWC).

Connecting a standalone wallet retires an active starter wallet inside
`wallet.connectNwc` / `connectWebln`, and the Connect Wallet modal then shows
the move screen instead of closing. "Disconnect wallet" on the starter wallet
retires it the same way, after a second press that says what happens: it
stops paying, its sats stay in it, saved on Nostr, and Connect Wallet can
reopen it (Reed, 2026-11-29: one press, and it was simply gone). A retired one opened in the background reads its
balance, so the leftover line is a number.

## A Wallet Connection Saved on Nostr

Boost Me Bitch can save an NWC connection string to the account (opt-in there:
"Encrypt & back up this connection to Nostr"; kind 30078, `d`
`boostmebitch:wallet:nwc`, NIP-44 to self, `{ uri }`, newer ones as `bmb1.` +
base64url). **This site reads it and never writes one** (Reed, 2026-11-29: a
connection kept on the account goes wherever the key goes, so a compromised
key takes the wallet too; here a connection stays on its device). Taking one
that is already there gives an attacker nothing new. `lib/nwcBackup.js`:

- When this browser has no wallet and the site holds the key, page warm-up
  takes it (`wallet.takeSavedConnection`, unattended), connects it and keeps
  it on the device like any connection. With a signer, it would prompt at
  page load, so Connect Wallet offers **"Use the wallet saved on Nostr"**
  instead.
- BMB's empty event ("removed") is honoured.
- **A disconnect here is not undone by the next load.** The backup is still on
  the relays, so the device records that it declined that backup and takes it
  again only when the backup changes, or on a press. A forced logout (a broken
  session) records nothing: it is not someone turning the wallet down.
- It never runs over a wallet this device has, an extension, or an active
  starter wallet. **The account's starter-wallet read finishes first** (it
  starts at login where the key is held, and was still running when the take
  began): an active starter wallet wins, a read still running at the bound
  takes nothing (one that failed outright has finished, and the take goes
  ahead), and the unattended connect never retires anything, since retiring
  signs a publish and only a press may (Coordinator's review, 2026-11-29). The
  other way round, a read that lands after another wallet is on this device
  never makes the starter wallet active here; it is offered as saved on Nostr
  instead (`setOtherWalletCheck`), so a wallet never active on this device is
  not retired by connecting another one here.

## Open Questions

- Whether the existing "Login with Key" should also offer to stay logged in.
  Today a pasted nsec there lasts one page.
- The starter wallet (decided above, not built).
- Camera scanning of the sheet's QR on the restore screen.
- A `/privacy` page, which Google's verification needs before Drive is public:
  written, waiting with the Drive work on branch `google-drive`.
