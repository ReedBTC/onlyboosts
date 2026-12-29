# Money Paths

*Split out of `CLAUDE.md` on 2026-08-29, when that file passed its size budget.
This is the authority for the subject; `CLAUDE.md` keeps the rules a change would
break and points here for the arguments and the measurements. Nothing was rewritten
on the way across — `git log -S <symbol> -- CLAUDE.md` still finds any paragraph
that used to live there.*

---

### A Lightning Address With No CORS Headers Cannot Be Paid From A Browser

Both LNURL hops run in the page, and a cross-origin response carrying no
`Access-Control-Allow-Origin` is unreadable to JavaScript however healthy the
server is. **The leg therefore dies before an invoice is ever requested**, and it
surfaces as a generic fetch failure indistinguishable from the host being down:
the browser sends the request and then refuses to hand us the answer, so nothing
upstream logs anything either.

**⚠️ EVERY PROVIDER THIS SITE HAD MEASURED SENDS `*`, WHICH IS WHY IT WENT
UNSEEN.** getalby.com and fountain.fm carry 58 of the 63 lightning-address legs
across the top thirty shows. A **self-hosted** address generally sends nothing.
Measured 2026-08-21 on `spencer@bowlafterbowl.com`, 44% of that show's value
block: the metadata document, the keysend document and the invoice callback all
answer 200 with no access-control headers at all. Bowl After Bowl could not be
boosted from this site.

`functions/api/lnurl.js` is the way out and is a **fallback, not the route**.
Every leg still tries the recipient's own server first, so a host that works
today never touches our edge and a Pages outage cannot take down a boost path
that never needed us; verified, a working host makes two direct calls and zero
proxied ones. Four rules hold it together:

- **⚠️ It accepts a lightning address and NEVER a URL**, so a caller cannot steer
  the outbound fetch. The callback the recipient's own metadata returns is held
  to the same host rule the client applies (`callbackHostAllowed` in
  `login-widget/src/lib/callbackHost.js`: the address's own host or a subdomain,
  Wallet of Satoshi's API domain for its own addresses, and `getalby.com` for any
  domain, since Alby hosts addresses on members' own domains), which is restated
  in the Function because a Pages Function cannot import from `login-widget/src`.
  **The two copies must stay in step**; `scripts/test-lnurl-callback.mjs` runs
  both.
- **An upstream error is mirrored, not replaced.** `readErrorReason` prints the
  recipient's own explanation, which is often the only account a donor gets of
  why a leg failed; answering with our own wording would delete it.
- **A served 4xx is never retried through the proxy.** The server understood and
  refused, and asking again through our edge gets the same refusal.
- **The client remembers which hosts proved unreadable**, per session and never
  persisted. The metadata hop is prefetched on mount, but the invoice hop happens
  with the donor watching, and `fetchJsonCapped` retries once with a 1.2s
  backoff, so a doomed direct attempt costs a visible ~2.5s per leg.

It is excluded from every service-worker cache; see the money-endpoint note
under **What The Service Worker Caches**.

**The invoice must demand what the leg asked for**, and nothing checked this
before, on either path. The split decides a leg's share and the wallet pays
whatever the bolt11 says, so a server answering with a larger figure spent the
donor's sats with nothing here noticing. `bolt11AmountMsats` reads the amount out
of the human-readable part; **an unreadable amount is allowed through**, because
the check exists to catch a mismatch and refusing an encoding nobody anticipated
would break a working payment.

`FEED_GUID` in `boostagram.js` is deliberately `null` — OnlyBoosts is a client,
not a podcast, so it has no feed to claim. Inheriting LB's GUID would have
mis-tagged every share note as a Local Bitcoiners boost and polluted LB's own
collector, which filters on exactly that GUID.

Code edits, dry runs, and read-only inspection are fine without asking.
**Confirm with Reed before running anything that signs or publishes a Nostr
event, or that moves sats.** Published events can't be unpublished. **New bots
start with `DRY_RUN = True`.**

### ⚠️ A Payment We Cannot Confirm Is Not A Payment That Failed

**LUD-21 has no negative signal.** `settled: false` means *not settled at the
moment I asked*; an invoice still in flight and an invoice that will never land
answer byte-identically. `confirmInvoiceSettled` in `boostagram.js` therefore
returns **`'settled'` or `'unknown'` and nothing else**, and its two callers
(`externalBoost.js`, `payAllLegs.js`) may never derive a failure from it.

**This cost a recipient a double payment on 2026-08-19.** The function used to
return `'unsettled'` whenever the verify endpoint answered at least once, over a
poll window of **4 attempts 1500ms apart, so 4.5 seconds**. A leg to
`chadf@getalby.com` settled after that window closed, was reported FAILED with
"your wallet wasn't charged", was re-paid by the donor on that advice, and the
recipient received the money twice. Both attempts settled and both were reported
failed, because the inference was deterministic rather than a race.

**FAILED and UNCERTAIN are now different claims, and only one of them may be
re-paid.**

| | Means | Button |
|---|---|---|
| `FAILED` | the wallet never sent it: a pre-payment error, or a clean decline (`isCleanDecline`) | **Retry**, which re-pays |
| `UNCERTAIN` | an invoice was handed over and no settlement was observed | **Check again**, which only re-polls |
| `PAID` | a preimage, or verify said settled | — |

**⚠️ THERE IS NO RE-PAY PATH OUT OF UNCERTAIN, ANYWHERE, AND THAT IS DELIBERATE**
(Reed's call, 2026-08-19). `handleRetry` used to fall through to a re-pay on
`'unsettled'` with the comment "safe to re-pay"; it was not. A donor whose leg
genuinely did not land boosts again from the top, which is one deliberate act
rather than a button that quietly risks their money. `canRepayLeg` and
`canCheckLeg` in `ExternalBoostModal.jsx` are the split.

**`FAILED` has a second exit since 2026-11-11, and it closes the first.** A
split that failed again on Retry can be paid from another wallet by invoice;
see *One Split, Another Wallet*. Asking for that invoice ends Retry for the
split for good, since two wallets holding the means to pay one split is the
double payment this section exists to prevent. `UNCERTAIN` gains nothing
there: it is never re-paid, by either route.

**⚠️ AND AN UNCERTAIN SPLIT IS NOT REPORTED AS UNPAID EITHER, SINCE 2026-11-11**
(Reed's call). The heading of this section was applied to the Retry button
from the start and not to the note: an unconfirmed split was left off the
note's figure and counted against it in the "N of M splits paid" line, which
is a public statement that the split did not pay. On Reed's first boost on
the 90% floor a 150-sat split timed out in the wallet, the note went out as
183 of 333 sats with "4 of 5 splits paid", and his node showed the split
paid. Beside at least one confirmed split, an unconfirmed split now counts
toward the note's figure and its split count, and only a FAILED split takes
anything off either. *An Unconfirmed Split Counts*, under *The Note Says One
Number*, is the rule.

**The 90-second watcher is the other half.** Waiting 4.5s inline is right, since
the leg loop is sequential and a donor should not watch a spinner; so every
unconfirmed lnaddress leg keeps being polled *after* the run, to a **90s**
wall-clock budget (`WATCH_MS`, 3s interval), and flips itself to Paid if it
lands late. A donor-pressed re-check runs 30s (`RECHECK_MS`). Most unconfirmed
legs resolve with no decision from anybody, which is the point: the bug was a
screen asking the donor to decide on bad information. `deadlineMs` and `signal`
on `confirmInvoiceSettled` exist for this.

**Two consequences for the share note**, both from the same rule that the note
is a *final statement*: Share is **withheld while any leg is still being
checked**, and once the note is published every row's button **goes inert**,
because a leg that changed afterwards could not be reflected in an event that
cannot be edited. Since 2026-11-11 the watch is also what the note waits for
before it publishes itself beside an unconfirmed split, and a Retry that ends
unconfirmed gets a watch of its own (`handleRepay`), since the done-phase
watcher runs once.

The one true negative signal is bolt11 expiry, which provably ends an invoice.
LNURL invoices typically live an hour, far too long to hold a modal open for, so
it is not used. Do not reintroduce a shorter inference in its place.

**The wallet is the second source of truth, since 2026-09-04.** Everything above
reads the recipient's side, and two kinds of leg have nothing to read there: a
keysend, and an lnaddress leg whose provider returns no verify URL (Primal
returns none). Both were stranded on a real boost that day. A NIP-47 pay call
answers only when the wallet is done, and Alby Hub over LND is done when the
payment settles, so two outbound legs that took longer than the SDK's 60-second
reply window came back as `Nip47ReplyTimeoutError` while the node showed all
three paid; the third, a self-payment, answered in under a second on the same
connection. Both stranded legs rested on UNCERTAIN, the note reported one of
three splits, and nothing could ever correct it.

NIP-47 `lookup_invoice` takes a payment hash and answers for outgoing payments
too, and the widget holds the hash for every leg it pays: the invoice's own,
and for a keysend the hash of the preimage it generated (stamped onto the leg
*before* the pay call, so a lost reply still leaves something to look up).
`paymentLookup.js` is the pure half, `nwc.js#lookupPayment` the one wallet
call, and `externalBoost.js#confirmLegSettled` runs it beside LUD-21 under one
deadline, first definite answer winning. The leg loop asks it for eight seconds
inline; the 90-second watcher and Check again ask it for the rest. `canCheckLeg`
now admits any leg with a hash on an NWC wallet, which is what puts the watcher
in front of a keysend leg and makes the share note wait for it.

**⚠️ THE WALLET MAY SAY FAILED, AND IT IS THE ONLY PARTY THAT MAY.** An explicit
`state: "failed"` is the wallet stating the sats never left, which is the
standing a clean decline has, so the leg becomes FAILED and earns the Retry
that re-pays. That answer is read from that field alone: never inferred from a
missing `settled_at`, never from NOT_FOUND (a payment the wallet cannot find is
not one it proved it never made), never from an error. Everything short of the
two definite answers keeps the leg where it is. `scripts/test-payment-lookup.mjs`
is red on each of those inferences. The SDK's own `lookupInvoice()` is not
used: it validates the answer with `!!result.invoice`, and an outgoing keysend
has no invoice, so it would reject exactly the answer this exists to read.

**The 60-second wait did not move** (Reed's call: users are waiting too long
already). The lookup is what makes a short wait safe, since giving up on the
reply no longer means giving up on the leg. WebLN has no lookup call, so a
WebLN keysend with no reply is what it always was.

### What A Recipient's Server Says Is Shown To The Donor

`fetchJsonCappedOnce` threw `Request failed (${status})` and discarded the
response body. Measured on a real leg, 2026-08-19:
`intuitiveocelot66@zeuspay.com` answered the invoice request **HTTP 400** with
`{"success":false,"error":"Zaplocker payments are temporarily disabled. Check
back later."}`. The donor was shown `Request failed (400)` and pressed Retry
four times against a server that had already explained itself in plain English.

`readErrorReason` now reads that body, through the same bounded reader as any
other third-party response, and the leg prints **"Their Lightning provider said:
…"**. Three shapes, because LUD-06's `reason` is not what everyone sends:
`{status:'ERROR',reason}`, `{error}`, `{message}`. Capped at 2KB of body and 180
characters of message, control characters stripped; React escapes it at render.

**⚠️ A reason from the recipient's server is used VERBATIM and never passed
through `friendlyError`.** That function rewrites on keywords, so a provider
whose message happens to contain *declined* or *expired* would be reported to
the donor as **their own wallet** declining. That is a lie about whose fault it
is, and it sends them to check the wrong thing.

**A 4xx is never retried.** The server understood and refused; asking again
1.2s later gets the same answer and only delays the donor's first sight of the
reason. 5xx and network faults still get the retry.

**⚠️ ZEUS PAY ADDRESSES USE HODL INVOICES, AND THEY ARE THE CASE THE UNCERTAIN
RULE EXISTS FOR.** That endpoint's own metadata reads *"Hodl invoice will settle
when user comes online within 24hrs or you'll be refunded."* So a payment there
is **accepted and held**, not settled — LUD-21 will answer `settled: false` for
up to a day, and the payer's wallet may report a timeout. Under the pre-2026-08-19
code that is a guaranteed double payment: reported FAILED, offered a re-pay,
paid again, and both eventually settle. Under the current rule it is UNCERTAIN,
the 90s watcher gives up, and the only offer is **Check again**. Any
hodl-invoice recipient behaves this way **by design**, so this is a recurring
case and not an edge one.

### Waiting Is Not The Same Event As Giving Up

The unconfirmed-leg screen said both at once. A leg that returned no preimage
arrived carrying *"Don't re-send; it may already be on its way"* the instant the
pay run ended, under a heading reading *"Still checking the rest — don't re-send
them"*, in warning amber, and held that unchanged for the whole 90-second watch.
Every word was true. **Observed on a real boost on 2026-08-19**, a leg to a slow
provider settled after about a minute and the wait was the only part of the
boost that felt broken: it read as a fault, and as a *stuck* fault.

**⚠️ A SCREEN THAT CANNOT BE HURRIED AND NEVER CHANGES IS INDISTINGUISHABLE
FROM ONE THAT HAS STOPPED WORKING.** So the copy moves even though the state
does not. `CHECK_STAGES` in `ExternalBoostModal.jsx` escalates at 0, 15, 35 and
60 seconds, in patience rather than in alarm, and one line under the list
carries it however many legs are in flight.

**⚠️ THE LONGEST WAIT IS BEFORE THE WATCHER EVER STARTS, so `PAY_STAGES` is the
same ladder one state earlier.** Measured on a second real boost the same day,
four legs through one WebLN extension: `chadf@getalby.com` spent **45.5 seconds
inside the wallet's own `sendPayment`** while its siblings answered in 2.3s and
0.4s. The hang is in the wallet, and nothing here can hurry it, shorten it or
see progress inside it. `PAY_STAGES` times the paying leg from a `startedAt`
stamped in `externalBoost.js` where the wait actually is, at the moment the
wallet is handed the invoice; legs are sequential, so there is at most one. **Its
first stage is deliberately silent**, a normal leg paying in one to four seconds
and a reassurance that flashes up and vanishes making a fast boost look
eventful.

**⚠️ DO NOT SHORTEN THE WALLET ADAPTERS' TIMEOUTS TO MAKE THIS TIDIER** (90s for
WebLN, ~60s inside NWC's SDK). That leg took 45.5 seconds and then paid; a
tighter bound would have turned a successful payment into an UNCERTAIN one.

**The warning belongs at the end of the watch, not during it.** While the
watcher runs the donor has no decision to make, since an unconfirmed leg is
never offered a re-pay; when the watcher gives up, a decision arrives and the
give-up text it writes is where "check your wallet rather than re-sending"
lives. What the waiting copy must keep carrying is that **the sats may already
be moving**, because the double-pay risk on this screen was never a button. It
is a donor who closes the modal and boosts the episode again.

Three consequences a change would undo: a row suppresses its own message while
it is being watched, that message being the give-up message; the summary line
takes the sending phase's orange rather than a shortfall's amber while checking,
so the screen reads as continuous with the phase before it; and the escalating
line renders for **every** donor rather than only one who can share, an
anonymous booster being sat in front of the same spinner.

`externalBoost.js`'s UNCERTAIN string is the leg's **resting** message, not its
waiting message, and must not claim that checking is under way. What it serves
is the leg nothing is watching: a keysend, or a provider that returned no
verify URL.

### The Note's Format

Reed, 2026-12-28, after laying every format side by side (the site's notes, the
bot route, the Boostbot, OnlyBoosts Radio). One format for all three writers;
Radio (OB-app) and the Boostbot (OB-back) changed theirs to match. Blocks are
separated by one blank line and an empty block is left out:

```
⚡Boosted <n> sats 📱 via onlyboosts.social · <paid> of <total> splits paid
                                        (the count only on a note at the lesser figure)

👤 From <name>                          (only a bot-signed note with a typed name)

<message, plain, its own line breaks kept>
<GIF link>
<voice link>

🎵 <song> - <artist>                    (a song inside an episode whose split landed)
<link: the thing boosted>
nostr:nevent1…                          (the summary receipt, where there is one)
```

- **No banner, no "Just", no 🎙️ show line, no 🎵 line for a song boosted on its
  own.** The link's preview names the thing; the via line stays (Reed: "keep the
  platform that they're boosting on").
- **The link is the thing boosted**: the episode's or song's page as the surface
  gives it, and with no episode the show's, album's or playlist's own page
  (`noteLink` in the modal; never a synthetic `unknown:` guid). The boostagram's
  own link (`boostLink`) is unchanged.
- **A song inside an episode links the episode** and keeps one `🎵` line naming
  the song (Reed's pick between two drafts, "4B"), still only when its split landed.
- **An anonymous boost has no From line** (Reed). The default name still fills
  the boostagram's `sender_name`.
- **The splits count rides the headline** (Reed, 2026-12-29, after the first
  live test: "I like that it's on the same line"), with no warning sign: it
  explains an odd figure without reading as an error.
  The site's own cards print it the same quiet way beside the figure,
  "37⚡ (6 of 10 splits paid) via OnlyBoosts", read from the note's words by
  `splitsPaidOf` (`assets/js/nostr-text.js`), older notes' ⚠️ line included.
- **A donation** is `⚡Donated <n> sats to OnlyBoosts 📱 via onlyboosts.social`,
  the From and message blocks, then the site's address.
- **Tags are unchanged.**

**⚠️ THE ORACLE READS BOTH FORMATS, EACH BY ITS OWN GRAMMAR.** A visitor's cached
widget still sends the old note (banner, `⚡Just boosted`, `💬 "…"`, `🎙️`), so
`functions/api/sign-boost.js` keeps `fitFreeText`'s old grammar and adds
`fitNewFreeText`; `noteFormatOf` picks one by the first line, and the new boost
line is matched whole as line one, so nothing may precede it. In the new grammar
the tail is read from the end and has three line shapes (an `r` tag's link, the
receipt reference, a clipped 🎵 line before the link), so the one free span is
the message, bounded at 300 bytes as before. `stripOwnTemplate` in
`assets/js/nostr-text.js` reads both formats down to the From line and the message.

### The Share Note Reports What Settled

**⚠️ AMENDED 2026-11-11: THE NOTE REPORTS WHAT SETTLED, EXCEPT ABOVE A 90%
FLOOR, WHERE IT REPORTS THE AMOUNT THE DONOR TYPED.** *The Note Says One
Number*, the next section, is the rule and the reasoning. Everything in this
section still holds for the mechanics: the figure is derived from live leg
state at the moment of publishing, never declared in the form, and the screen
names it before anything is signed. Where a paragraph below says `paidSats`,
read "the note's figure". **Amended again the same day: "settled" in this
section means "not failed".** A split the wallet was handed and gave no
answer for counts beside at least one confirmed split; see *An Unconfirmed
Split Counts* in the next section.

A boost distributes across a value block and **any leg of it can fail**, so what
the donor typed and what recipients received are different numbers on every
partial. `buildExternalNoteTemplate` therefore takes `paidSats`, never the form
amount, and its `amount` tag carries the same figure. **⚠️ That tag is what this
site's own collector reads**, so an overstated note is not merely a wrong claim
on someone's feed; it is a wrong row in this index. It shipped that way until
2026-08-19.

**⚠️ THE INTENT IS DECLARED IN THE FORM AND THE FIGURES ARE NOT, and holding
those two apart is what keeps this honest.** This rule read "the share is a VERB
pressed on the done screen, not a checkbox ticked before paying" until Phase 2
shipped on 2026-08-21, and the half of it that was load-bearing is untouched:
**the settled total is unknown until every leg has run *and* the donor has
finished retrying**, an event cannot be edited, and a note published when the
first pass ends can never reflect a successful retry. So the figures are still
recomputed from live leg state at the moment of publishing, and the screen still
names the number the note will carry before it is signed.

What moved into the form is the **choice**: whether a note is posted at all, and
whose identity signs it. That is a decision about the donor rather than about
the outcome, and the done screen is the wrong place to ask it — see *The Boost
Modal Declares What Happens To The Note* below. **A pre-flight control over the
FIGURES is still the bug it always was**; a pre-flight control over the
*intent* is not the same object.

`legsTotal` **excludes SKIPPED legs**: a leg allocated zero sats by the split
was never attempted, and counting it would report a shortfall that never
happened. Where `legsPaid < legsTotal` the note adds one line, `⚠️ 2 of 3 splits
paid` — *splits* rather than *legs*, being the word the value spec and the
podcast apps use, and this line is read outside this codebase.

**⚠️ ONE BOOST PUBLISHES AT MOST ONE NOTE.** `shareState` latches at `shared`,
and a retry that lands afterwards does not republish. Two notes for one payment
would be two rows in the index, which is the same double-count the
OnlyBoosts-signs-it path has to avoid by never being offered alongside a
donor-signed note.

Withheld entirely when nothing paid, and **withheld entirely on an anonymous
boost** rather than shown disabled: signing with the donor's own npub would undo
the anonymity they chose one field up. A signed-out booster is served by the
site-signed path instead; see below.

**⚠️ THE LB PATH THAT USED TO SIT BESIDE THIS IS GONE, AND THE CONTRAST IS
STILL WORTH KNOWING.** `MultiLegBoostForm` signed its kind-1 *before* paying,
batched into one signer approval with the receipts, so its content was frozen
before any outcome was known — safe there only because the one surface using it
was the site tip, a single leg at 100% that cannot partial. It was deleted on
2026-08-23 along with the rest of the LB strip, so **there is now exactly one
publishing design on this fork** and the rule above is unconditional: the
figures are recomputed from live leg state at the moment of publishing.
`git show 75f88ef` has the presign-then-publish version if it is ever wanted.

### The Note Says One Number

`resolveNoteFigure` in `login-widget/src/lib/externalBoostagram.js`, since
2026-11-11 (Reed's calls, from member feedback on the partial note).

**The complaint.** A boost of 3,333 sats whose 1% split failed published a note
for 3,302 sats with "7 of 8 splits paid" under it. The figure was accurate and
members read it as a penalty: the number they chose is the point of the boost,
and a failure at somebody else's node took it away from them. Measured on
2026-11-11, 6 of the 24 notes this site published in the previous 60 days
carried the splits line: 3,302 (7 of 8), 330 (2 of 3), 330 (7 of 8), 1,111
(3 of 5), 1,100 (4 of 5) and 989 (3 of 5).

**The rule.** Where at least 90% of the sats the donor typed have settled, the
note may go out at the typed amount, and that is the default. Below 90% the
note says what settled, as it always has.

| Landed | The note's figure | The splits line |
|---|---|---|
| all of it | the typed amount (the two are one number) | none |
| 90% or more, the donor keeps the default | the typed amount | **none** |
| 90% or more, the donor picks the lesser total | what landed | "7 of 8 splits paid" |
| under 90% | what landed | "3 of 5 splits paid" |
| nothing confirmed | no note at all | |

"Landed" is confirmed sats plus, beside at least one confirmed split, the
sats of every split that is unconfirmed; the subsection below is that rule.
The function returns `landedSats` and `landedLegs`, and the screen, the note
and the floor all read those two.

#### An Unconfirmed Split Counts

*Reed's call, 2026-11-11, the evening the floor shipped to the preview.* His
first real boost on it was 333 sats to a show with five splits. Four
confirmed for 183 sats. The fifth, 150 sats, came back from the wallet as a
timeout; the split had nothing to check against, so the screen offered
neither Retry nor Check again, and the note was published as "183 sats" with
"4 of 5 splits paid". His node showed the 150 sats paid. His words: "we
better be damn sure that the thing failed if we're going to mark it as
failed", and where it cannot be known after a wait, count it.

The evidence is thin and it all points one way. Three wallet timeouts have
been followed to the node (two splits on 2026-09-04, one on 2026-11-11) and
all three had settled; the unconfirmed leg of 2026-08-19 settled as well. No
unconfirmed split followed up so far was a payment that did not happen. That
is four cases, not a rate.

| A split is | Because | On the note |
|---|---|---|
| confirmed | the wallet returned a preimage, the recipient's server said settled, or the wallet's lookup did | counts |
| failed | the wallet never sent it, or the wallet's lookup said `failed` | **the only state that reduces the figure or prints the splits line** |
| unconfirmed | it was handed to the wallet and nothing answered either way | counts, beside at least one confirmed split |

**⚠️ THE GUARD IS ONE CONFIRMED SPLIT.** A wallet that is offline or asleep
leaves every split unconfirmed, and a note for that boost would put sats on
the charts that never moved. One confirmed split is the evidence that the
wallet was reachable and paying during this boost. With none, nothing counts
and no note is offered, as before. The guard is deliberately not a majority
of the splits or half of the sats: Reed's own boost had 45% of its sats on
the one unconfirmed split, and a two-split show would fail either test on
its larger split.

**What follows from it:**

- **A boost with nothing failed publishes itself at the typed amount**, once
  the ninety-second watch has had its turn. The pre-signed note is used when
  there is one. The donor is not asked anything, because nothing they could
  press would change the answer: an unconfirmed split can never be retried.
- **A split with nothing to check is released at once.** A keysend through a
  browser-extension wallet, or a Lightning-address split whose provider
  publishes no verify URL on such a wallet, has no watch to wait for.
- **The watch can still find a failure.** If the wallet's lookup answers
  `failed` during it, the split becomes FAILED, the note is held, and the
  donor gets Retry and the choice of figure like any other partial.
- **The screen says "Boost sent!"**, not "Boost delivered!", which stays the
  word for a boost every split of which was seen to land. The unconfirmed
  row is calm: a muted tick and "Sent. Your wallet has not confirmed this
  one yet; it still counts toward your boost." The wallet's own error text
  is the row's tooltip. Check again stays where there is something to ask.
- **There is still no Retry on it.** The credit changed; the double-payment
  rule did not.

**⚠️ `watchSettled` IS WHAT HOLDS THE NOTE FOR THE WATCH, NOT `stillChecking`.**
The watcher marks what it is checking in an effect, and the auto-publish
effect runs in the same commit, so on the first render of the done phase
`stillChecking` is false for a boost that is about to be checked. That was
harmless while only an all-confirmed boost published itself.

**The cost, stated plainly.** An unconfirmed split that did in fact not pay
is now credited in a note that cannot be corrected, and counted on this
site's charts. A wallet that dies after its first split has the remaining
splits counted. Neither has been observed; the first would be found by a
recipient's Helipad disagreeing with the note. A single-split boost, or a
donation, that times out with nothing to check still gets no note, since
nothing confirmed; that case is open with Reed.

**⚠️ ONE FIGURE, IN ALL THREE PLACES A NOTE CARRIES ONE.** The body's
"⚡ 3,333 sats", the `amount` tag (millisats, the figure this site's collector
and `/api/v1/boosts/ingest` count) and the summary receipt the note quotes (the
figure Fountain draws) all carry the figure this function returns. Reed turned
down a second tag for the settled amount: another app meeting an unfamiliar
tag has to guess what it means, and two numbers on one boost is the confusion
the change exists to remove. So a full-credit boost is counted in full on this
site's charts, deliberately. The overstatement is bounded at one ninth of what
settled, and it only arises on a boost whose donor attempted the full amount.

**⚠️ THE SPLITS LINE AND THE FULL AMOUNT NEVER APPEAR TOGETHER.** A note that
claims the whole boost and then reports a split missing contradicts itself
(Reed's correction to the first proposal, which kept the line either way).
`short` in the function's answer is false whenever `full` is true, and the
modal passes `legsPaid: legsTotal` to the note builder in that case, which is
what suppresses the line. `scripts/test-sign-boost.mjs` is red if `short`
stops following `full`.

**The floor is integer arithmetic on sats**: `landed * 10 >= intended * 9`, so
900 of 1,000 qualifies and 899 does not, with no float to round. The intended
total is the sum of every leg that was attempted; `distributeSats` hands the
remainder back, so that sum is the amount typed, and a SKIPPED leg (allocated
zero) is in neither figure. `FULL_CREDIT_NUM` and `FULL_CREDIT_DEN` are the
only declaration of the threshold; the modal imports the function and carries
no copy of the comparison, which the test pins by text scan.

**Where the donor is asked, and where they are not.** A clean boost has one
number and publishes itself, unchanged. A partial already stops on the done
screen for a "Post to Nostr" press; above the floor that screen now shows two
choices, the typed amount first and selected, the settled total second, and
the line under them names the figure the note will carry before it is signed.
Below the floor there is no choice to show. Nothing about the figure is asked
in the form, which is the standing rule of the section above: the settled
total is unknown until every leg has run and the donor has finished retrying.

**What never gets full credit**: a boost where nothing was confirmed (no note
is offered unless the booster vouches for it, below), and a donation, which is one leg and so is either whole or
absent. The function takes `donation` and refuses regardless.

**The oracle needed no change.** `/api/sign-boost` validates a note's shape and
its cap, and both shapes of note pass it: the full-credit note is the same
note a clean boost of that amount produces. The typed amount is already bound
by the modal's cap, which is the oracle's cap, so the figure can never exceed
what the oracle signs. The test feeds both notes through the shipped validator.

**The other records of the boost already said the typed amount.** Every
split's boostagram carries `value_msat_total`, the whole boost as typed, so
Helipad and any relay bot reporting the full amount showed 3,333 while the
note said 3,302. A full-credit note agrees with them. The duplicate filter
matches a relay bot's note to the donor's on sats within 3%, so a note that
carries the bot's own figure is the easier case for it as well.

**The evidence is the connected wallet's own confirmation** (the Coordinator's
pre-merge sweep, 2026-11-12). A split paid from another wallet by QR is `PAID`
and counts toward the figure, but it is marked `viaQr` and does not make the
unconfirmed splits count: with the connected wallet quiet, one QR payment would
otherwise have lifted every unconfirmed split into a full-figure note.
`resolveNoteFigure` takes `walletPaidSats` for this; `test-sign-boost.mjs` pins
the sequence.

**Nothing moves a split while the note is being signed.** Retry, Check again and
the other-wallet offer are locked during `signing` as well as after `shared`,
and `handleShare` takes a last look at the figure after the signature: if a
background watch lowered it in the meantime, the note is not published and the
donor posts again on the figure the screen shows. A figure that only rose is
published as signed, since it under-reports and never over.

**The booster's own word, where the wallet gave none** (Reed's call,
2026-11-12). A boost with nothing the connected wallet confirmed got no note,
and for a boost of one split that is every timeout. His own setup shows why
the app cannot do better alone: the Sidecar browser extension as the wallet,
connected onward to his Alby Hub. To this app that is a WebLN wallet, which has
no call for asking afterwards whether a payment went through
(`lookupPayment: null` in `wallet.js`), so a split the extension never
answered for stays unconfirmed however long the watch runs. The booster can
open their wallet and look. Once the watch is over, the done screen offers one
button, "It went through in my wallet, post my boost" ("All N went through"
for several); the press sets `attested`, which `resolveNoteFigure` reads as
the same evidence one confirmed split would be. Nothing is paid and no split
changes status, so the no-re-pay rule on `UNCERTAIN` is untouched; a FAILED
split still comes off the figure; the note then takes the ordinary path
(publishing itself with nothing failed, stopping for the Post press beside a
failed split). It is not offered on a private boost, which has no note, nor
where the unconfirmed splits already count. Two things were considered and
not built the same day: a notice before paying when a recipient's address is
closed (Reed: not worth it), and posting automatically when the only failed
splits are ones the recipient's side refused (the booster's choice of figure
on a partial is the transparency, and an automatic post would make it for
them).

### Every Split Gets At Least One Sat

*Reed, 2026-12-27.* Until then `distributeSats` floored each share and handed
the remainder to the largest weights, so a split whose share came to less than
one sat was allocated zero and SKIPPED. The common case was a boost bot's 1% on
the show's side of a song: a 100-sat boost during a 95% song leaves the show 5
sats, and the bot's 1% of that is 0.05 sat. Reed: "I want that podcast to be
able to always have the split."

**The rule.** Every split whose share is under one sat is pinned at 1 sat. What
is left, the amount less one sat per pinned split, is divided by weight over the
rest, and the test repeats until none of the rest falls under a sat; the rest is
floored and the remainder handed to the largest weights as before. The legs
still sum to the amount typed, so a pre-signed note's identity (every attempted
leg pays, so `paidSats === totalSats`) holds. With no share under a sat the
answer is the old arithmetic to the sat (`test-song-boost.mjs` checks 4,000
random splits against the old function). A weight-zero split (the show's side
of a 100% song) still pays nothing.

**The minimum boost is one sat per split** where a show has more splits than
the site's 21 (`minBoostSats`): the modal refuses a smaller amount and says why.
Any other caller handed fewer sats than splits keeps the old rule.

**It should be noted** that the split is no longer exactly the publisher's
proportions when a split is pinned: the pinned sat comes out of the others by
weight. The legs are the publisher's own, none renamed, merged or dropped, so
the override rule above is untouched. A Lightning address whose `minSendable` is
above one sat cannot take a pinned sat; that split now shows as one its limits
rule out (`unpayable`, no Retry) where before it was skipped silently. A failed
1-sat split moves the note's figure only below the 90% floor, which a single sat
of 21 or more never reaches on its own.

### One Split, Another Wallet

`requestLegInvoice` in `externalBoost.js`, `QrPanel` and `handleQr` in
`ExternalBoostModal.jsx`, since 2026-11-11 (Reed's ask).

A split that failed, and failed again on Retry, can be paid from a different
wallet: the row offers "Pay this split from another wallet", which fetches a
fresh invoice for that split alone and shows it as a QR code with a copy
button and a `lightning:` link. The purpose is as much diagnostic as
corrective. A donor whose second wallet also cannot pay the split has learned
that the fault is at the recipient's end, and a donor whose second wallet
succeeds has completed the boost.

**⚠️ IT IS OFFERED OUT OF `FAILED` ONLY, NEVER OUT OF `UNCERTAIN`.** The
standing rule is unchanged: `FAILED` means the wallet never sent the sats, so
a second attempt cannot be a second payment. An unconfirmed split may already
have been paid, and an invoice for it in another wallet is the double payment
of 2026-08-19 with a QR code on it. The offer also waits for a Retry to have
failed (`retried` on the leg), since the connected wallet is the better path
while it still might work, and it disappears once the note has been posted.

**⚠️ RETRY AND THE INVOICE ARE MUTUALLY EXCLUSIVE, PERMANENTLY, PER SPLIT.**
Once an invoice for a split exists outside the modal, the connected wallet
must never pay that split again, because nothing can prove the invoice was not
paid. `canRepayLeg` is false for a leg holding a `qr`; `handleRepay` refuses
one; `handleQr` takes `qrLockRef` before it asks for the invoice and releases
it only if the request fails, so a Retry pressed during the fetch is refused
too. There is no way back to Retry, by design. `test-boost-modal-render.mjs`
pins each of those guards by text scan and is red without the `qr` test in
`canRepayLeg`.

**The invoice is the split's own, with its boost data.** `requestLegInvoice`
runs the same LNURL exchange the pay path runs: the same amount, the same
comment, and for a boost the same BoostBox descriptor in the comment, so the
recipient's Helipad shows the boost with its message, episode and the total as
typed whichever wallet pays it. It pays nothing itself. It refuses a recipient
that is not a Lightning address, an amount of zero, and an invoice whose
amount is not the one asked for.

**Credit depends on the recipient's provider, and then on the booster's
word.** The modal cannot see into a wallet it is not connected to, so the only
evidence of payment it can gather is the LUD-21 verify URL the provider
returned with the invoice. With one, the panel polls it for ten minutes
(`QR_WATCH_MS`, every five seconds), then offers "Check for payment"; when it
answers settled the split becomes Paid and the totals, the floor and the note
all move with it. A payment that completes the boost before the note is
posted publishes the note as a clean boost would. The wallet lookup is passed
as `null`; the connected wallet did not make this payment.

**⚠️ WHERE THE PAYMENT CANNOT BE SEEN, THE BOOSTER MAY SAY THEY PAID IT
(Reed's call, 2026-12-06).** Until then there was deliberately no "I paid it"
button, on the reasoning that a self-attested split is a figure the donor
typed. Reed paid a Primal split by QR, got no tick, and found the experience
bad enough to reverse it: "an honor system here for self-reporting once
you've paid it is probably fine", since other apps report every split paid
whether or not it was. So the panel offers **"I paid this invoice"**: beside
the invoice where the provider returns no verify URL (Primal returns none,
measured 2026-12-06 on `greyturkey26@primal.net`), and where it returns one
only after the watch has ended without seeing the payment, never while the
watch could still turn the row green on its own. The press (`handleSelfReport`)
pays nothing. It moves what a settled verify URL moves, the split to Paid with
`viaQr`, plus `selfReported`; so the row ticks with "You marked this paid from
another wallet" under it, the split counts in the note's figure, and a boost
it completes posts its note through the ordinary auto-publish (the label says
"I paid this invoice, post my boost" when it will). It holds the panel's own
limits: a `FAILED` split with an invoice on screen, and never once the note is
signing or posted. Two things it does not change: the split stays `viaQr`, so
it is still not evidence that the connected wallet was alive for splits it
never answered for (`walletPaidSats`); and a boost that holds one is "Boost
sent!", never "Boost delivered!", the word for a boost every split of which was
seen to land.

What the press puts on the record, stated plainly (the Coordinator's review,
2026-12-06): a self-reported split is in the note's figure, the `amount` tag
the collector indexes, and the summary receipt, which on the bot route the
site signs; so the charts count those sats on the booster's word. It also
counts toward the 90% full-credit line: 80% confirmed, 10% self-reported and
10% failed is a note for the full amount with no splits line. Both follow from
Reed's call and are the intended cost of it. The watch starts from the panel's
first paint, so the button never flashes on a watchable split, and a split
the verify URL then sees clears `selfReported`.

**What it cannot reach:**

- **A split that pays a node directly.** A keysend has no invoice, so there is
  nothing for another wallet to scan, and the row says so. A Lightning-address
  split that the keysend upgrade rerouted still qualifies, since the address
  is still there to ask (`recipient.type` stays `'lnaddress'`).
- **A split that never got an invoice from the recipient's side.** See *A
  Split The Recipient's Side Refused* below; the offer is not made.
- **An unconfirmed split**, for the reason above.
- **A boost whose note is already posted.** The note is final; a split paid
  afterwards would reach the recipient and change nothing on the record, so
  the offer is withdrawn rather than left to mislead.

Invoice expiry is not decoded; an expired invoice is refused by the paying
wallet, and the panel's ten-minute watch is shorter than the hour most
providers allow.

#### A Split The Recipient's Side Refused

Added 2026-11-11, the same day, on Reed's first live test of the offer. A
333-sat boost to Into The Doerfel-Verse paid six of seven splits; the seventh,
16 sats to `sirlibre@getalby.com`, showed a Retry, the sentence "This leg
accepts at most 0 sats.", and the other-wallet button, and pressing the button
changed nothing he could see. The cause was measured rather than inferred: that
address publishes `"minSendable":1000,"maxSendable":0`, and its callback
answers `{"status":"ERROR","reason":"The recipient's wallet is not properly
configured. Please reach out to the recipient to resolve this issue."}`. No
wallet can pay it. Retry and the other-wallet request both ran the same
pre-payment check against the same metadata, failed the same way, and wrote the
same sentence back over itself, which is a button that does nothing.

The offer's premise is that the connected wallet was handed an invoice and
declined it; only then can a second wallet do better. Three fields on the leg
now carry that distinction, and the modal reads them rather than the error
text:

| Field | Set by | Means |
|---|---|---|
| `noInvoice` | the pay run's catch, when the leg holds no payment hash | the split failed before any invoice was issued, so the recipient's side (or the network between) is where it stopped; **the other-wallet offer is not made** (`canQr`), since a second wallet would be refused the same invoice |
| `unpayable` | `sendableLimit`, through that catch: `'closed'`, `'min'` or `'max'` | the recipient's own published limits exclude this amount; **Retry is not offered either** (`canRepayLeg`), since no second attempt at the same amount can differ |
| `qrError` | `handleQr`'s catch | the other-wallet invoice request itself failed; printed on its own line under the button and **never written over `error`**, which is the connected wallet's account of the payment |

Both of the first two are reset at the start of every run, so they describe
one attempt and a Retry that gets its invoice sheds them.

`'closed'` is a maximum of zero or a maximum below the minimum: an address
that takes nothing at any amount. The donor is told that the recipient's
Lightning address is not accepting payments, that it is on the recipient's
side, and that their wallet was never asked to pay. `'min'` and `'max'` name
both figures (the limit and what the split came to). These sentences skip
`friendlyError`, which clips at 140 characters. The done screen's header
counts such splits apart from declined ones, so it no longer reads "Retry any
that were declined" over a split with no Retry.

**The split is still never dropped, merged or redistributed.** An unpayable
split is a `FAILED` split: it comes off the note's figure through
`resolveNoteFigure` like any other, and its share stays unsent.

**One correction rode along.** A Lightning-address split that the keysend
upgrade tried first, on an NWC wallet, is stamped with the keysend's payment
hash before the attempt. When the wallet cleanly declined the keysend and the
run fell back to the invoice, that hash stayed on the leg, so a refusal at the
invoice step was filed `UNCERTAIN` (the catch reads the hash as "something was
handed to the wallet"); since ob-v271 an unconfirmed split counts toward the
note. The hash and verify URL are now cleared before the invoice is asked for.
A clean decline is the wallet's statement that nothing was sent, which is what
makes clearing it safe.

**What is covered and what is not.** `test-payment-lookup.mjs` runs the shipped
`payExternalBoost` against a stand-in browser-extension wallet and pins which
failures set which field, including Reed's exact metadata.
`test-boost-modal-render.mjs` pins the modal's reading of them and the hash
clear by text scan; the stand-in wallet never stamps a keysend hash, so that
one fix has no behavioural test. Not built: a notice before paying when a
recipient's address is closed (the modal already holds the metadata), and
posting the note without a press when the only failed splits are ones nothing
can be done about.

### A Retried Split Belongs To The Same Boost

Fixed 2026-11-11, found while building the section above. Each split's
boostagram and BoostBox descriptor carry two facts about the whole boost: its
id (`boost_uuid`, the descriptor's `group`) and its total as typed
(`value_msat_total`). The first pass built them from the run's own context. A
**Retry rebuilt them from the split alone**, so a retried 33-sat split told
Helipad the whole boost was 33 sats, under a new id that tied it to nothing.

`startPay` now records `{ uuid, totalSats, totalWeight }` in `boostRef` once
per boost, and the first pass, every Retry and the other-wallet invoice all
pass it down (`boost` on `payExternalBoost` and `requestLegInvoice`). A caller
that passes none gets the old behaviour, a split standing alone, which is
right for the one-leg donation. `test-payment-lookup.mjs` reads the descriptor
`requestLegInvoice` posts and is red when the total is the split's own.

### The Login Is Not A Gate On The Wallet

A boost is a payment, and a payment needs no Nostr identity. `openExternalBoost`
therefore has **no Gate 1**: a visitor with no account connects a wallet and
boosts with it. The gates that remain are conditional on there *being* an
identity, and each still earns its place for a signed-in user; a stub cannot
unlock the encrypted NWC blob, and a signer that has switched accounts would
sign a payload claiming the wrong pubkey. They are skipped, never weakened.

**⚠️ A WALLET CONNECTED WITH NO LOGIN IS SESSION-ONLY, and that is structural.**
Both at-rest schemes are keyed to an identity: NWC stores the connection URI
encrypted to the user's own signer, and WebLN stores a per-pubkey enabled bit.
With no signer there is nothing to encrypt to, so the connection lives in memory
and dies with the page. **⚠️ Never "fix" this by writing a plaintext NWC URI to
localStorage** — that URI is a bearer credential with a spend budget.
`getStatus().sessionOnly` is how the UI says so, in the connect modal before the
paste and in the identity dropdown afterwards.

**⚠️ A session-only disconnect leaves the stored blob alone.** Any blob present
belongs to an account that is not signed in, and a signed-out visitor
disconnecting the wallet they pasted this page must not delete the saved wallet
of whoever uses this browser signed in. `nwc.disconnect()` reads the flag; the
same rule governs the WebLN wipe in `wallet.connectWebln`.

**The identity slot has a second logged-out form**: a wallet pill with the
dropdown behind it, because that wallet is real, spendable and theirs to
disconnect. A signed-out visitor with no wallet still gets the plain Sign in
pill.

**Signing in afterwards does not save the wallet retroactively.** Only the live
client is held, never the URI, so the dropdown offers **Reconnect to save it**
rather than a one-tap save that would fail silently. Keeping a session wallet
across a sign-in is safe on the same reasoning that makes it session-only: it
cannot survive a page load, so it cannot reach a different visitor.

**`boostAnonymously` in `ExternalBoostModal` is the single derivation the wire
sites read** (`sender_id` and `sender_name`, on the first pass and on a retry);
it is *not* the toggle, because the toggle alone would be right by accident.
Under a signed-in profile it is false; **off the profile, whether by pressing
Anon or by being signed out, the typed name decides it**, absent meaning
anonymous. **⚠️ It must not grow a second meaning** — whether a note publishes
and who signs it is `noteRoute` beside it, a separate derivation. BMB shipped
that promise broken twice by letting one expression carry both.

**The identity toggle is still withheld when there is no identity**, but what
replaced it is no longer a notice. That was right when both of the toggle's
buttons would have sent the same empty fields; a typed name is what gives the
signed-out case something to say. See *The Boost Modal Declares What Happens To
The Note*.

**⚠️ THE SITE TIP USED TO BE THE EXCEPTION AND IS NOT ANY MORE.**
`openShowBoost` → `BoostModal` → `MultiLegBoostForm` signed a kind-1 before
paying, so it needed a signer by construction — which meant the nav's Donate
button demanded a Nostr account long after the episode boosts stopped doing so.
It opens `openSiteDonation` instead, and the whole `openShowBoost` chain was
**deleted on 2026-08-23**, so the wrong call is no longer available to make.
`_ensureWalletForPay` (the merch checkout) keeps its gate.

**⚠️ A SIGN-OUT LEAVES NO WALLET CONNECTED, EVEN ONE STILL UNLOCKING.** Reed,
2026-11-29: he signed out and his NWC wallet stayed connected. The page-load
unlock (`nwc.ensureReady`) waits seconds on the wallet's getBalance, and one
still waiting when he signed out finished afterwards and put its client back,
under no one. Every teardown (`lockOnLogout`, `disconnect`) now bumps a
counter, and an unlock or connect that began before it closes its client
instead of keeping it. The saved connection stays at rest for the next
sign-in, as before. `test-wallet-signout.mjs` reproduces the race.

### The Signer Session Survives The Tab

A remote-signer login (Amber, nsec.app, any NIP-46 bunker) is stored as two
halves: the bunker pointer and the user's pubkey in localStorage, and the
local client's hex private key, which from the fork until 2026-10-29 lived in
sessionStorage only. The split was a deliberate defence: a dump of
localStorage could not reconnect to the bunker without the secret, and the
secret died with the tab.

**⚠️ THAT COST FELL ENTIRELY ON PHONES, AND IT SIGNED THE MEMBER OUT ON
EVERY RETURN.** A phone browser drops sessionStorage whenever it evicts the
tab, which is most of the time the site is not on screen. Every open then
found the record without its secret, `restoreSession` answered
`permanent`, and the boot path cleared the session and opened the login
modal unasked. Reed's report, 2026-10-29: "constantly asking me to log in,
bam, right in your face". The asset version bumps were suspected and are
not involved; localStorage is per origin and knows nothing of asset URLs.

**Since 2026-10-29 the secret has an at-rest copy** (`login-widget/src/lib/
secretAtRest.js`): AES-GCM under a key that WebCrypto generates
non-extractable and that IndexedDB holds, the one store a browser will keep
a `CryptoKey` in without ever handing its bytes to script; the ciphertext
sits in localStorage beside the record. `saveSession` writes it,
`clearSession` drops it, and `restoreSession` reads it only when the tab's
own copy is gone, re-seeding sessionStorage from it. What the wrapping buys
is stated plainly in the module header: a dump of either store is still
useless on its own, and a script running live on the origin can unwrap it,
which was already true of the sessionStorage copy for the life of the tab.
A browser that refuses either store (an old WebView, a private window)
leaves the behaviour exactly as it was. An extension login never had this
problem (its record holds no secret) and an nsec login is still never
persisted at all.

**⚠️ AND THE LOGIN MODAL OPENS BEHIND A TAP, NEVER ON PAGE LOAD.** The
same report asked for less insistence: a visitor who is not signed in can
read every chart and boost with a wallet, and Sign in is in the bar when
they want their recommendations or a signed note. `forceLogoutWithMessage`
takes `openLogin`; the ambient restore at boot passes `false` and shows a
toast ("Your sign-in ended. Use Sign in at the top when you need it."),
while the callers that reach it from a gesture (a boost or a wallet unlock
finding the session dead, a signer found on another account) still open the
modal. `test-session-secret.mjs` holds the codec, the wiring and the boot
path.

### The Boost Modal Declares What Happens To The Note

**Two controls in the form, four outcomes, and one automatic publish.** Shipped
2026-08-21; `boost-login.md` D12 through D15 carry the arguments.

**⚠️ ANONYMOUS AND PRIVATE ARE DIFFERENT ANSWERS TO DIFFERENT QUESTIONS.**
**Anonymous** is about whose name is on the boost: not the donor's Nostr
account, and optionally a name they type instead. **Private** is about whether a
note exists at all. So **an anonymous boost is still published**, by OnlyBoosts,
with no npub attached, which is the whole point: an anonymous booster still
counts in the feeds and the totals.

| Boost as | Note box | What happens |
|---|---|---|
| Yourself | unchecked | the donor's own npub signs it, on their press |
| Anon, name typed | unchecked | OnlyBoosts signs it, the name is a line of the body, published by itself on a clean boost |
| Anon, no name | unchecked | OnlyBoosts signs it with no name; the booster this index credits is the bot |
| Either | **checked** | nothing is published from any key, and the done screen says so |

**Signed out there is no "yourself" row and everything else is identical.** That
is the whole difference the login makes here.

**`usingProfile` (`signedIn && !anonymous`) is the one question everything
hangs off**, and the two ways it can be false behave identically. Two
derivations stand beside each other and neither may absorb the other:
`boostAnonymously` is the **boostagram's** answer and governs `sender_name` and
`sender_id` only; `noteRoute` (`'donor' | 'bot' | 'none'`) is who signs.
BMB shipped that promise broken twice by letting one expression carry both.
`signKindOneWithSite` in `login-widget/src/lib/siteSign.js` is the only
difference between the two publishing routes: both produce a signed event and
both publish it from the browser through the same relay set.

**⚠️ `'none'` IS REACHABLE ONLY THROUGH THE CHECKBOX.** Anon routes to the bot;
it does not suppress. The version that shipped for a few hours on 2026-08-21 had
Anon fall through to no note at all, reasoning from the true premise that the
donor's own npub must not sign it. That conclusion quietly cost an anonymous
booster their place in the index, which is the opposite of what this project is
for. **Reed's correction, same day.**

**⚠️ THE TWO ATTRIBUTION ROUTES ARE EXCLUSIVE AND THE FORM SHOWS IT.** The name
field is rendered when `!usingProfile` — so a signed-in donor who presses Anon
gets it too, since their position is identical to a signed-out one's. It is
**absent rather than disabled** while the profile is in use: a typed name beside
a signed-in identity would be a second identity claim on one note.

**⚠️ `sender_id` NEVER RIDES WITHOUT THE PROFILE BEHIND IT.** Recipient
aggregators resolve that pubkey to an avatar and a name, so carrying it on an
Anon boost would undo the anonymity in the one place the donor cannot see it.
That is the exact leak BMB shipped, twice.

**⚠️ THE CHECKBOX SUPPRESSES THE NOTE AND NOTHING ELSE, so its label carries
its own scope**: *Boost privately (no Nostr note)*, never a bare *Boost
privately*. The sats and the message still cross Lightning to the show's own
app, which is the half the word "privately" does not cover.

**⚠️ THE DONOR'S SIGNATURE IS TAKEN AT THE PRESS, NOT AFTER THE PAYMENT.**
Auto-publishing at the end put an approval dialog on screen up to a minute after
the donor thought they were finished, with nothing having asked for it. So the
donor route now **pre-signs**: `presignNote` runs inside `startPay`, before the
first leg, and the two prompts arrive back to back the way a checkout does.

**⚠️ AND IT DOES NOT REOPEN THE PHASE 0 BUG, BECAUSE OF ONE IDENTITY.**
`distributeSats` floors every leg then hands the remainder back a sat at a time,
so **the legs it will attempt sum to exactly the typed amount** (a leg allocated
zero is skipped and contributes zero). A note signed in advance for the full
amount, with no shortfall line, is therefore precisely correct in exactly one
case: every attempted leg pays. **The publish step re-checks that identity —
`pre.sats === paidSats && pre.legs === activeCount` — and discards the
pre-signed note if it does not hold**, falling back to the button, which signs
fresh against live leg state. Change the rounding in `distributeSats` and that
check is what catches it, not this paragraph.

Nothing about pre-signing is allowed to be fatal: a declined prompt, a signer
timeout or a dismissed extension all leave `presignedRef` null, the boost
proceeds regardless, and the done screen offers the press. **A boost must never
fail because a note could not be signed.**

**⚠️ A CLEAN BOOST PUBLISHES ITS NOTE BY ITSELF, ON BOTH ROUTES.** The press
survived on the donor path for one day, on the argument that a signer prompt has
to be asked for. Reed's correction, 2026-08-21: *"shouldn't the opt-in to share
be enough?"* It is. **The ask now happens in the form**, one field above the
amount, and leaving the private box unchecked *is* the request; asking again
afterwards puts the same question twice and reads as the first answer not having
counted.

It fires only when every active leg is `PAID` and nothing is being checked. A
shortfall or an `UNCERTAIN` leg is exactly the state in which a retry could
still change what the note should say, so those render the button **with a line
saying why** — without it the button appears at random rather than as a
decision. The withhold-while-checking rule is untouched and `shareState` still
latches at `shared`, so **one boost still publishes at most one note**.

**⚠️ ON THE DONOR ROUTE THE WAITING COPY IS AN INSTRUCTION, NOT A STATUS**:
*Approve this in your signer to post it to Nostr…* It is reached only when the
pre-sign did not happen or its figures no longer hold, so nothing was pressed
and the prompt arrives with no obvious cause.

**The form's other three controls**, all 2026-08-21 and all Reed's calls: the
amount **ships empty** with four presets (420 / 2100 / 3333 / 6969) rather than
prefilled at 1000, which is a number nobody chose and a donor in a hurry sends
by accident (**since 2026-12-12 the presets are the member's own**, Reed's
"users should be able to set their own": a small **Edit** beside "Amount
(sats)" for a signed-in member, one to twelve whole amounts from 21 to
5,000,000, the window's own `MIN_SATS` and `MAX_SATS`, kept in the account's
settings event so they follow the account and reach the OnlyBoosts app;
signed out, or never set, those four with 100 and 333 before them (Reed,
the same day: the little numbers take so much less room). The editor adds
one amount at a time and removes one with its ×, always smallest first, and
mentions the limit only when someone reaches it ("12 is the max. Remove one
to add another."), after a grid of twelve boxes did not suit him. **They are little numbers, not
buttons** (Reed, the same day, after trying four big buttons: "little numbers
that everybody knows are sat totals", as Wisp shows them): plain figures that
wrap, the picked one filled `--brand-dd` with white. A preset still only fills
the field, which still ships empty: `assets/js/boost-amounts.js`); the note checkbox reads **Private Boost** / *Do not share to
Nostr*; and the `From` field carries **five password-manager opt-out
attributes**, because `autoComplete="off"` is not one — LastPass ignores it
outright and was offering to fill it, and several managers match on the token in
the `id` before they read anything else.

**⚠️ THE LOGIN CONTROL IS ONE COMPONENT IN TWO SKINS**, `LoginButton.jsx`:
`nav` on the navy bar and `checkout` inside the boost modal. A visitor meets it
in the nav and again inside the modal, and if those read as two different things
the second is a stranger asking for an account at the moment they are about to
spend money. **It says "Log in" and shows the site's favicon, never the word
Nostr** — the same vocabulary rule the `From` field and `Private Boost` follow.
In the modal it is the **express-checkout shape**, offered under a divider
*below* the name field: an alternative, not a gate, because the boost works
without ever pressing it and putting it first would make an account look
required.

**⚠️ `nav-widget-boot.js`'s STATIC PLACEHOLDER AND `LoginButton`'s NAV SKIN MUST
MATCH TO THE PIXEL.** The React button replaces that element in place once the
1MB bundle lands, so any drift is a visible jump on every page load. The
placeholder's mark, word, padding, radius and type size are all pinned to it in
`nav.css` with a note saying so.

**(Until 2026-12-28; the new format has no banner, see The Note's Format. The oracle still accepts it from a cached widget.)** **⚠️ THE NOTE OPENS WITH A BANNER, AND THE ORACLE PINS THE EXACT URL.**
`BOOST_BANNER_URL` in `externalBoostagram.js` is a bare image URL on line one,
which is what Nostr clients render inline, so it is the note's picture rather
than a link in it. `functions/api/sign-boost.js` restates it as its own constant
and accepts the boost line, or a banner URL plus a newline plus the boost line,
and nothing else. The banners are `BOOST_BANNERS` there: the current one and,
since the 2026-12-05 rotation to the D5 mark, the previous nostr.build one,
which a cached widget can still send. Each is an exact constant. **The lazy version tests `/^⚡Just boosted /m` and
lets anything precede it**, which hands a caller a free paragraph of arbitrary
text at the top of a note published under our identity — a far better vehicle
for abuse than the boost line under it. The two copies must move together;
`scripts/test-sign-boost.mjs` feeds the validator from the shipped builder and
fails if they drift. **It is deliberately not an `r` tag**: `r` is the episode's
URL, which is what a client and this index both read as what the note is about.

**⚠️ A BLANK "From" IS REPLACED, NOT OMITTED** (in the boostagram; since 2026-12-28 the note itself has no From line for an anonymous boost). `DEFAULT_SENDER_NAME` is
`onlyboosts.social user`, and it fills the boostagram's `sender_name` only. An
empty one renders blank in one aggregator and "Unknown" in the next, so a boost
with nobody's name on it presents differently everywhere it lands; the default
makes it one consistent thing, and it names the **site** rather than a person,
so it discloses nothing the note's own author does not. Same call BMB makes.
**It reaches the note as well**, so every bot-signed note carries a `👤 From`
line whether or not anybody typed. That was scoped to the boostagram for a day
and the absence was the first thing Reed went looking for. Without it an
anonymous note is only the bot's own voice, which reads as *OnlyBoosts boosted
this* rather than *OnlyBoosts published this for somebody* — a different claim,
and the wrong one. It also keeps the note and the boostagram saying the same
string, which is what a podcaster can cross-check. The field is labelled `From`,
placeholders the default, and says *Left blank, boosts are sent as
"onlyboosts.social user"*.

**⚠️ THE TYPED NAME IS PROSE AND NOTHING ELSE** (`👤 From <name>`). It rides the
boostagram TLV, which is what the podcaster's Helipad reads, and it becomes one
line of the bot's own body. It must never become a `p` tag, an author claim or a
`proxy_for_pubkey`: nothing can verify that the person named authorised a note
signed by a key they do not hold. Same treatment the `chadf-boostbot` rows and
the LB show account get. `sanitizeSenderName` bounds it at 40 characters and
strips **newlines** (the body is read line by line) and the **mobile-phone
emoji** (`📱 via <App>` is the line `clients.py#_VIA_RE` fills `client_via`
from). `scripts/test-sign-boost.mjs` pins all of that against the shipped
builder.

**⚠️ SILENCE IS WHAT A FAILURE LOOKS LIKE**, so the suppressed case says out
loud that nothing was posted and that it was the donor's own choice. Without it
the screen a private boost ends on is identical to the screen a broken one would
end on. For the same reason **a failed sign is never allowed to read as a failed
boost**: the sats are gone before the note is attempted, so the offer is another
attempt at the note and never anything resembling unwinding a payment.

**⚠️ THE ORACLE'S AMOUNT CAP AND THE MODAL'S ARE THE SAME NUMBER, 5,000,000
SATS, AND KEEPING THEM EQUAL IS THE POINT.** They were 100k and 5M until
2026-08-21, so a large Anon or signed-out boost paid fine and could then not be
posted, with the endpoint's whole account of itself being `invalid amount`. The
100k figure rested on "above the cap the donor still has the donor-signed path",
and Anon routing here took that escape away. It was raised on Reed's call, on
the reasoning that **the index already accepts unauthenticated writes from the
whole of Nostr** — anyone may publish a fabricated boost note from a burner key
— so a cap changes what a fake looks like, never whether one is possible. What
contains this endpoint is D11's argument, not this number.

`SITE_SIGN_MAX_SATS` in `login-widget/src/lib/siteSign.js` restates
`MAX_AMOUNT_MSAT` in `functions/api/sign-boost.js`; a Function cannot import
from the widget source and the bundle cannot import from `functions/`, the same
split `CALLBACK_HOST_ALLOWLIST` lives with. **`scripts/test-sign-boost.mjs` is
what enforces the equality**, asserting that exactly that figure validates and
one msat more does not. Lower either copy and it fails.

### A Donation Is The Boost Flow With One Leg

**The Donate button on `/about#support` opens `ExternalBoostModal`** (it sat in
the nav bar on every page until 2026-11-26), driven by a synthetic
bundle of one `lnaddress` recipient at 100% to `RECIPIENT_LUD16`. A donor gets
everything a podcast boost gets: the wallet gate behind the press, the four note
outcomes, Anon, Private Boost, per-leg retry, the 90-second watcher, and the
site-signed note for someone with no account. Writing a parallel modal would
have meant two copies of a money path, and the copy exercised less is the one
that rots.

**⚠️ SINCE 2026-11-26 `nav-widget-boot.js` OWNS THAT BUTTON.** While Donate was in
the nav, the boot script's click handler governed only the press before the
bundle landed; `createRoot(boostEl)` then mounted `BoostApp` over
`#lb-boost-slot` and owned every press after, and wiring the boot script alone
once left Donate opening the login modal while every file anyone would grep said
otherwise. No page carries `#lb-boost-slot` now, so `BoostApp` never mounts and
the `/about` button (`[data-ob-donate]`, site markup styled by `.donate-btn`)
is never replaced: the boot script opens `openSiteDonation` on every press and
returns the button to rest after each. `BoostApp` stays in the bundle until the
next widget rebuild has a reason to drop it. `test-boost-modal-render.mjs` walks
`BoostApp` and the boot script and asserts both call `openSiteDonation` and
never `openShowBoost`, whose Gate 1 was a bare `api.requestLogin()`. **That assertion is kept although
`openShowBoost` no longer exists**: it is cheap, and it is what would catch a
future re-introduction of a login-gated flow behind the Donate button.

**⚠️ A DONATION NOTE IS NOT A BOOST NOTE, AND DROPPING THE NIP-73 TAGS IS NOT
ENOUGH TO MAKE THAT TRUE.** `classify.py` sets `is_boost` from **either** a `t`
tag in `{boostagram, value4value, boost}` **or** a positive `amount` tag. So
`buildDonationNoteTemplate` emits `t=donation`, `t=onlyboosts`, `client` and
`r`, and **no `amount` tag at all** — the figure lives in the text. Sats paid to
OnlyBoosts are not a podcast boost and must never be counted as one, which is
the decision `FEED_GUID = null` already records. The outer guard is `scan.py`,
which REQs `{kinds:[1], "#k": BOOST_FILTER_K}`, so a note with no `k` tag is
never fetched; the tag rules are the inner one.

**⚠️ SO THE ORACLE HAS TWO TEMPLATE FAMILIES AND THEY ARE DISJOINT.**
`validateBoostTemplate` **requires** `t=boostagram`, `t=value4value` and exactly
one `amount` — precisely what a donation must not have — so neither family is
reachable by relaxing the other. `validateTemplate` routes on the opening line
with **no fallback between them**: trying both and accepting either would turn
two strict shapes into one loose one. A donation carries no `amount` tag to cap,
so its headline is matched **whole** and the figure read back out of it.
`t` is an allowed tag name there, so a boost topic smuggled onto a donation is
refused **explicitly** rather than by the allowlist.

**A consequence to state plainly: site donations appear in no feed, no total and
no stat.** That is deliberate. If they should ever be counted, it is a different
tag design and a different decision.

### Getting A Boost Into Helipad

Helipad reads three tiers, and **it never reads Nostr at all** — it polls an LND
node (`LND_URL`, `LND_ADMINMACAROON`, `LND_TLSCERT`). The kind-1 note and its
tags are invisible to it.

| Tier | Source | Our path |
|---|---|---|
| 1 | boostagram TLV 7629169 on the HTLC | keysend legs, **and every lnaddress leg the upgrade can reach** |
| 2 | `rss::payment::boost <url>` in the invoice memo → HEAD → `x-rss-payment` | the lnaddress legs it cannot, via `/api/boostbox` |
| 3 | the memo verbatim | the bare message, which is what shipped before |

`functions/api/boostbox.js` stores the metadata with BoostBox
(podcast-namespace PR #734) and `buildLnurlComment` puts the returned URL in the
LNURL comment.

**⚠️ TIER ONE IS PREFERRED WHEREVER IT IS REACHABLE, AND THE REASON IS NOT
PERFORMANCE.** `parse_boost_from_invoice` reads the TLV in its **first** branch,
before any memo or metadata handling, so a keysend needs nothing switched on at
the podcaster's end; tier two is gated on Helipad's `fetch_metadata`, which
**defaults to false**, and puts a third party's service in the path of the
metadata. So the two are not alternatives of equal standing — tier two is the
answer for the legs tier one cannot have.

### A Node Address Is Not Always A Pubkey

**A value block's `type: "node"` recipient may carry the node's whole
connection string**, `<pubkey>@<host>:<port>`, the shape `lncli connect` takes,
because that is what a podcaster has to hand when they fill in
`<podcast:valueRecipient address>`, and Podcast Index relays it as published.
Handed to a wallet as the keysend destination it is refused outright. On
2026-09-04 Alby Hub answered `encoding/hex: invalid byte: '@'` on a 2,200-sat
leg to a `.onion:9735` address, three times across two retries; the show
received nothing while its 1% Podcast Index fee leg paid each time.

`keysendLookup.js#nodePubkeyOf` is the rule: the pubkey is the part before
the `@`, held to the same strict compressed-secp256k1 test the keysend
well-known lookup applies, lowercased. `payKeysendLeg` calls it before
anything is asked of a wallet, on both the NWC and the WebLN path, and an
address that yields no pubkey is a clean FAILED with the address quoted in the
reason: nothing is in flight, so the Retry it carries is safe, and it will
fail the same way, which is honest, since the block rather than the donor's
wallet is what is wrong. `leg.recipient.address` stays exactly as published;
only the destination handed to the wallet is trimmed.

### The Keysend Upgrade

`login-widget/src/lib/keysendLookup.js` + `functions/api/keysend.js`. Some
providers publish `/.well-known/keysend/<name>` beside the usual
`/.well-known/lnurlp/<name>`, naming the node pubkey and the custom record that
routes a payment to that account. Where one exists, `resolveKeysendUpgrade` in
`externalBoost.js` swaps the destination and the leg runs the keysend branch the
value block's own node recipients have always run. **The boostagram builder, the
TLV encoding, both wallet calls and the UNCERTAIN rules are untouched; the whole
of the feature is which destination the branch is handed.**

Measured over the top-30 shows' value blocks, 2026-08-21: 48 of 111 legs were
already keysend, 34 more upgrade, 25 are at `fountain.fm` and are deliberately
excluded, 4 publish no usable document. **Tier-one coverage goes from 48 legs to
82.**

**⚠️ AN INVOICE IS MORE RELIABLE AND A KEYSEND IS MORE INFORMATIVE, WHICH IS
THE WHOLE TRADE.** An invoice carries route hints and reaches a node behind
unannounced channels; a keysend to a bare pubkey has none. Measured 2026-08-22,
`podcastindex@getalby.com` names a node with **no public channel record at
all**, which is exactly the shape that fails.

**So an upgraded leg the wallet CLEANLY DECLINES is re-paid as an invoice on the
same leg**, automatically, and the donor never sees it. `FAILED` is the only
status that reaches that branch, and it can only have come from
`isCleanDecline` — this codebase's standing definition of *the payment never
left the wallet*, and already the test that puts a **Retry which re-pays** in
front of a donor. So the fallback is exactly as safe as a button that already
ships; the one thing new about it is that nobody had to press it. The descriptor
runs on the fallback path, so such a leg still reaches tier two.

**⚠️ THE CLASSIFIER HAS TO RECOGNISE THE WALLET'S OWN CODES, AND IT DID NOT.**
Observed on a real boost, 2026-08-22: an upgraded leg to
`podcastindex@getalby.com` came back `Nip47WalletError:
FAILURE_REASON_NO_ROUTE`, and `isCleanPaymentDecline` looks for `no route` —
one underscore, and the leg was classified **UNCERTAIN instead of FAILED**.
**UNCERTAIN is the one status with no way out**: the fallback is gated on
FAILED, Retry is gated on FAILED, and "Check again" needs a verify URL a
keysend has never had. The donor was left with a leg offering no action at all,
in the exact case the fallback was built for. `WALLET_CLEAN_FAILURE_RE` in
`externalBoost.js` closes it, and **what it leaves out is the whole of its
safety**: `FAILURE_REASON_TIMEOUT` is excluded because an HTLC in flight when
the clock expired can still settle, and `FAILURE_REASON_ERROR` says nothing
about settlement. **Only add a code whose meaning is that no HTLC survived.**
**⚠️ AND THE FIX WAS IN THE WRONG FILE FOR TWO DAYS.** `WALLET_CLEAN_FAILURE_RE`
was a local constant in `externalBoost.js`, with a note saying the same gap in
`payAllLegs.js` was left alone because nothing calls that path and its error runs
the safe way. That was true of `payAllLegs` and **missed the third reader**:
`payInvoiceVerified` in `index.jsx` is the live **zap** path, and there a
`FAILURE_REASON_NO_ROUTE` fell through to `confirmInvoiceSettled` — which can
only answer `settled` or `unknown`, so the result was always `uncertain`, and
`boost-actions.js` **withholds the manual-invoice fallback** on uncertain. A user
whose wallet provably never sent anything was left with no way to pay. The codes
now live in `utils.js#isCleanPaymentDecline`, which all three read; the
keysend-capability layer stays in `externalBoost.js`, being the one thing only
that path can see. `assets/js/boost-actions.js` carries a **hand-copy** for its
raw-WebLN branch, since the site cannot import from `login-widget/src`, and
`test-keysend-upgrade.mjs` pins both against drift.

**⚠️ AND `UNCERTAIN` MUST NEVER REACH THAT BRANCH.** An attempt was made and
nothing observable came back, so re-paying it on another rail is the 2026-08-19
double payment. There is no re-pay out of UNCERTAIN anywhere on this site and
this is not the exception. `test-keysend-upgrade.mjs` pins the branch's
condition literally, and pins `payLnaddressLeg` at **exactly two call sites** —
the ordinary route and this one. A third is a path nobody has argued for.

Everything else that could disqualify a leg is asked up front, before anything
is attempted:

- **⚠️ THE WALLET IS ASKED FIRST, AND THAT GATE IS WHAT KEEPS THE UPGRADE FROM
  COSTING A PAYMENT.** An lnaddress leg pays over BOLT11, which every rail
  speaks; a keysend leg does not — most WebLN extensions have no `keysend`
  method and an NWC connection is only as capable as the wallet behind it. So
  upgrading blindly converts 34 of 111 legs into legs that cannot be paid, in
  exchange for metadata. **The metadata is a courtesy to the recipient; the
  payment is the point.** `walletCanKeysend` answers off `window.webln.keysend`
  or the NWC service's `pay_keysend` capability, cached for the session, and
  **every uncertainty answers no** — a wallet that will not answer `get_info` is
  treated as incapable, because a missed upgrade costs metadata where a wrong
  yes costs the payment. It is asked before the address probe so an incapable
  wallet costs one lookup for the whole boost rather than one per leg.
- **⚠️ AND WHAT THE WALLET *SAID* OUTRANKS WHAT IT ADVERTISED.** A capability
  error out of a real attempt latches for the session (`noteKeysendUnsupported`),
  so no later leg is upgraded. The leg it just cost is `FAILED`, so it carries a
  Retry, and the retry re-enters with the latch set and pays over LNURL. **Both
  capability memos are dropped on `wallet.onChange`**: going from a capable
  wallet to one without it and keeping the old yes upgrades legs the new wallet
  cannot pay. The address cache is a fact about recipients and deliberately
  survives.
- **⚠️ `fountain.fm` IS EXCLUDED THOUGH IT QUALIFIES, and this is the largest
  single decision in the file** — 25 of the 111 legs. It has keysend, it
  publishes the document, the payment arrives and the sats land; it just never
  surfaces the TLV to the recipient, so the upgrade fires and the metadata is
  discarded at the far end. The LUD-21 comment is the only channel Fountain
  shows, which is the channel `/api/boostbox` already fills. **Do not "correct"
  this by testing whether the host serves the well-known: it does, and that is
  the trap.** Nothing observable from our side separates a provider that renders
  the TLV from one that drops it. Membership in `LNURL_ONLY_DOMAINS` is
  knowledge about the provider, never a probe.
- **⚠️ THE EXCLUSION IS MATCHED EXACT-OR-PARENT, NEVER `endsWith`.** A bare
  suffix test also matches `notfountain.fm`, which hands anyone who can register
  a hostname the ability to strip the inline boostagram off other people's
  payments. The value block is attacker-authored text.
- **⚠️ THE PUBKEY IS VALIDATED STRICTLY** (`/^0[23][0-9a-f]{64}$/`), because
  there is no second chance. `primal.net` answers the probe **HTTP 200 with its
  SPA's HTML** — three legs of the measured corpus — so a status check alone
  reads them as upgradeable.
- **⚠️ THE ROUTING PAIR IS TAKEN WHOLE OR NOT AT ALL.** `customKey` and
  `customValue` address a sub-account on a shared node, so a key from one entry
  paired with a value from another pays a stranger and the payment still
  succeeds. The upgraded destination is built **field by field and never spread
  from the original recipient**, for the same reason one level up: a value
  block's own pair routes to an account on the node *it* named, which is not
  this node.

**⚠️ `/api/keysend` IS THE ROUTE, NOT A FALLBACK, WHICH IS THE OPPOSITE OF
`/api/lnurl`.** LNURL is browser-facing by design and those endpoints almost all
send CORS headers, so that proxy exists for the minority that do not. The
keysend well-known is a **server-to-server convention** and providers generally
send none, so a direct browser fetch is blocked for a *healthy* endpoint and the
client's catch reads that as "publishes no keysend document" — silently
downgrading every leg. That is exactly how BMB's own upgrade never fired. There
is no direct attempt before it.

**A non-2xx is the ordinary case here**, which is why that Function does not
share `/api/lnurl`'s helpers: mirroring the upstream status and surfacing the
recipient's own words is right where a donor is owed an explanation, and wrong
where the leg pays over LNURL either way. **Everything that is not a usable
document is one 404 with one reason.** The document comes back **verbatim** so
`keysendLookup.js` is the single parser. **It is not rate limited, deliberately**
— `/api/lnurl` is the same shape and carries no counter either; `/api/boostbox`
has one because it *writes*, under our key, to a third party.

**⚠️ THE LEG'S IDENTITY DOES NOT CHANGE, ONLY ITS DESTINATION.** `leg.recipient`
stays exactly as the value block published it — the lightning address is what
the donor sees, what a retry is issued against, what the boostagram credits, and
what the fallback pays. `leg.keysendUpgrade` / `leg.keysendFellBack` and a
`→keysend` or `→keysend→invoice` marker in the console line are the only trace,
and they exist because which rail a leg took is the first thing anyone debugging
a podcaster's missing row needs to know.

**⚠️ THE RSS `type` AND THE WELL-KNOWN ARE NOT IN CONFLICT, which is the frame
this decision turned on** (Reed's question, 2026-08-22). A publisher writing
`type="lnaddress"` and the provider publishing a keysend document *for that same
address* are not two claims to arbitrate between; the provider is naming a
second door to the same account, complete with the `customKey` / `customValue`
that routes to it. So the question was never whose declaration wins — it was
which door is more reliable, and the fallback is what stops us having to answer
that in advance for every recipient.

**Still unverified: a real upgraded leg reaching a real Helipad.** The wallet
gate, the exclusion and the parser are all covered by the test; the end-to-end
path has not been run with sats. **⚠️ And a self-paid leg cannot verify it** —
see the note above on an invoice that never settles.

**⚠️ IT PROXIES BECAUSE OF THE KEY, NOT BECAUSE OF CORS**, which is the opposite
of `/api/lnurl`. tardbox answers with `access-control-allow-origin: *`, so the
browser could call it directly; it must not, because a shared key in a 1MB
public bundle is one anyone can write records under our name with.
`BOOSTBOX_API_KEY` is a secret binding on Preview **and** Production, and Pages
binds at deploy time so a new secret needs a redeploy.

**⚠️ `feed_title` AND `item_title`, NEVER `podcast` AND `episode`.** Helipad
deserializes an `RssPayment` of exactly nine fields — `action`, `app_name`,
`feed_title`, `item_title`, `message`, `remote_feed_guid`, `remote_item_guid`,
`sender_name`, `value_msat_total` — and drops the rest. `podcast`/`episode` are
the **boostagram TLV's** names for the same two facts; sending those stored them
faithfully and rendered a podcaster's row with a sender, a total and no show.
The guids go in **twice** for the same reason: the plain pair drives BoostBox's
own page, the `remote_` pair is the only guid Helipad reads.

**⚠️ THE DESCRIPTOR IS WHOLE OR ABSENT.** Truncation cuts from the right with
the URL on the left, so `${desc} ${msg}`.slice() shortens the URL into a dead
link having spent the whole 255-character allowance on it.

**⚠️ AND A MISSING DESCRIPTOR IS NEVER FATAL.** Every failure — no key, no KV,
rate limit, timeout, upstream refusal — resolves to the bare message. It also
**warns to the console**, because the only other symptom is a row in somebody
else's Helipad. `sender_id` is deliberately never sent, so an anonymous boost
cannot leak a pubkey to a recipient's aggregator through this channel, and the
descriptor is skipped entirely on a site donation.

**⚠️ A SELF-PAID LEG NEVER SETTLES, AND IT IS NOT A BUG IN ANY OF THIS.** Where
the donor is also a split recipient, that leg is their own hub paying an address
it hosts; it can be credited internally with no HTLC, leaving the LND invoice
`OPEN` forever, so nothing reaches Helipad's stream. Measured 2026-08-22: the
memo was intact on the node and the invoice was never settled. **It costs an
ordinary donor nothing** — they are not a recipient of the show they boost — but
it means this phase cannot be verified on such a leg, by keysend or by
descriptor.

### A Split The Wallet Cannot Reach Is Said Before Send

A split addressed to a node is paid by keysend, and a wallet that cannot
keysend cannot pay it. Measured 2026-11-28 on the one-year chart, through
`/api/value`: on the top 40 podcasts, 58% of a boost by sats goes to node
addresses and 17 of 39 blocks pay nodes only (This Week in Bitcoin, the top
show, is 98% node); on the top 40 music feeds, 31%, with 14 node-only. The
wallets a newcomer can get in a minute (Spark-based ones such as Primal's,
Rizful, the Cashu wallets) cannot keysend. Alby Hub can.

So the boost modal says it before the press (Reed, 2026-11-28), above the
Boost button: "Your wallet can't pay N of M splits (X% of this boost): they go
to node addresses, which need a wallet that can keysend, such as Alby Hub. The
rest will be sent." **Only a wallet that has said no is named**:
`walletCaps.js#keysendSupportOf` reads the NWC wallet's `get_info` method list
and answers `'no'` only on a non-empty list without `pay_keysend`; a wallet
that listed nothing is `'unknown'` and still attempts the keysend. A WebLN
extension is `'no'` only without a `keysend` function, never `'yes'` (the
Alby extension defines it whatever the account behind it can do; BMB found
that live). The share is each node split's weight over the block's total,
the same arithmetic `distributeSats` pays by. **Nothing about the payment
changes**: the node legs are still attempted and fail cleanly, as before.
`test-keysend-upgrade.mjs` pins the tri-state and the note's place.

### The Starter Wallet Pays Last, And Only What Spark Says Was Paid

The starter wallet (`lib/starterWallet.js`, `docs/onboarding.md`) is the third
payer in `wallet.js`, after NWC and the extension, and pays only while the
account's state says active. Its `payInvoice` starts the send and then reads
the SSP's send request until it is decided:

- **Paid** only on `LIGHTNING_PAYMENT_SUCCEEDED`, `PREIMAGE_PROVIDED` or
  `TRANSFER_COMPLETED`.
- **Failed**, with a message `isCleanPaymentDecline` reads as clean, only on a
  status that says the Lightning payment failed: `LIGHTNING_PAYMENT_FAILED`,
  `USER_TRANSFER_VALIDATION_FAILED` and the three swap-return states.
- **Unconfirmed** for everything else at the 60 s deadline, **including
  `TRANSFER_FAILED` and `PREIMAGE_PROVIDING_FAILED`**, either of which can
  follow a payment that reached the recipient. `lookupPayment` asks the SSP
  again by the request id this session recorded against the invoice's hash.
- Of the SDK's own errors, only three are thrown before anything moves and
  are worded as clean: not enough balance, a fee above the cap (the SDK checks
  its estimate first), and an invoice with no amount. "Failed to contact SSP"
  comes after the swap and stays unconfirmed.

A node split is refused in `payKeysendLeg` before its WebLN branch, so a
starter-wallet member with an extension installed never pays a node split from
the extension by surprise; the boost modal has already said, before Send, which
splits the starter wallet cannot reach. `test-starter-wallet.mjs` pins every
status the installed SDK names.

### The Wallet Gate Is Behind The Boost Button

**Compose first, pay second.** `openExternalBoost` ran the wallet gate before
the modal ever mounted, so a visitor who pressed Boost was asked to paste an NWC
connection string before seeing what they were boosting or what it would cost.
It now lives in `handleBoost`, where the connect modal arrives at the moment its
purpose is obvious, and the form says one more step is coming rather than
springing a second modal on the reader.

**⚠️ IT COSTS NOTHING TO PRESERVE, AND THE REASON IS Z-INDEX.**
`WalletConnectModal` is `z-[78/79]` and `LoginModal` is `z-[80]`, both already
above the boost modal's `z-[70/71]`. So the boost modal **stays mounted
underneath with its state intact**; there is no draft to save and restore, and
the LNURL prefetch that runs on mount gets the whole detour as extra runway.

**⚠️ THE RESUME IS THE MODAL'S OWN `wallet.onChange` SUBSCRIPTION, NEVER A
`pendingAction`.** That queue re-enters an api method from the top, and
re-entering `openExternalBoost` with the modal already open would mount a second
one over the first. `api.requestWalletForBoost` therefore queues nothing and its
promise is deliberately **not** the resume signal — a second path into
`startPay` is a second way to pay twice. It keeps everything else the retired
gate did: the at-rest restore first, so a returning visitor with a saved blob
never sees the connect modal; and `handleWalletGateFailure`'s distinction
between "no wallet" and "a remembered extension that stalled", since a slow
extension must not be told it has no wallet.

**⚠️ `remembered` IS NOT `connected`, AND MOVING THE GATE IS WHAT MADE THAT
VISIBLE.** `connected` means a live client; a saved NWC blob or an enabled
extension reports `remembered` and engages on the first press. The old gate ran
that unlock *before* the modal mounted, so the modal only ever saw a connected
wallet. Now it opens first — and the form's wallet hint told a returning user
with the identity dot showing green that they had no wallet. They are one press
from paying, so the line is withheld for `remembered` entirely. **Any new copy
about wallet state has to test both.**

**⚠️ A REMEMBERED WALLET THAT STAYS SILENT IS NOT A DEAD END** (2026-12-23,
onlyboosts#6). A listener's saved connection (a phone wallet) opened, and the
wallet behind it never answered; the gate said so in a toast and stopped, and
pressing Boost again asked the same wallet again, so they boosted the episode
from another app. Now `requestWalletForBoost` says nothing for a remembered wallet and
returns false, and the modal keeps the reason (`walletMessages.js`) above its
Boost button with **Connect a different wallet** ("and this boost sends
itself"), which opens the connect modal over it. A wallet connected there lands
through the same `wallet.onChange` resume, so there is still one way into
`startPay`. Whatever is chosen there replaces the silent wallet: a pasted
connection or the extension already cleared the saved one, and choosing the
starter wallet now does too (`wallet.forgetRemembered`); left saved, it would be
asked first, and waited on, at every later boost. The unlock also waits as long for getBalance as a first connect
does (`WALLET_ANSWER_MS`, 12 s; it was 8), so a wallet accepted at connect is not
refused at every later unlock. `scripts/test-wallet-messages.mjs` holds both.

### The Site Signs For A Booster Who Has No Key

`functions/api/sign-boost.js`. A visitor who boosted without a Nostr account has
paid a show and no way to put that boost in this index, because the index counts
notes and they have no key to sign one with. The endpoint signs a boost note
under the bot identity and **the browser publishes it** — the endpoint never
touches a relay, an outbound socket per request being a second thing to abuse.

Two bindings, and it refuses to run without either: `BOOSTBOT_NSEC` (secret) and
`SIGN_RATELIMIT` (**a KV namespace**), on Preview *and* Production. Unconfigured,
it answers 503 and the feature is simply off.

**⚠️ THE TEXT IT SIGNS IS CLEANED AND BOUNDED (2026-12-10, the Coordinator's
review after the Primal worm).** `fitFreeText` reads the note as sent against
the builders' own lines: the message at 300 bytes inside `💬 "…"` (measured
before cleaning can lengthen it) or the note is refused; the show and song
lines are a feed's titles, so a line break inside one is folded into a space
and a title past 600 (song 400) bytes is clipped, never refused (the predeploy
check: a title is not the booster's to shorten). Then `cleanNoteText` gives a
script-running scheme (`javascript:`, `data:`, `vbscript:` and the rest) a
space before its colon and removes bidi, zero-width and control characters,
the way the boost bot's `clean_text` does, and hidden characters in tags are
stripped, as the collector does. The widget publishes whatever comes back
signed. Only `onRequestPost` does any of this; the ingest endpoint's reuse of
the validator checks a signed note, which changing would break.

**⚠️ THE BOOST LINE IS MATCHED WHOLE (2026-12-13).** `fitFreeText` leaves the
headline to the validator, which checked only its opening, `⚡Just boosted `;
everything after it was free text, and a 1,054-character line of a caller's
own words was signed (measured on main that day). `BOOST_LINE_RE` now holds
it to exactly what `buildExternalNoteTemplate` writes, `⚡Just boosted
<en-US grouped figure> sats 📱 via onlyboosts.social`, and the figure must
equal the `amount` tag's, the one figure a note states. The figure is always
whole (`resolveNoteFigure` floors it) and en-US grouped since 2026-11-12, so
no note the shipped widget builds is refused. Because ingest reuses the
validator, a member-signed note held to the same line; a refusal there is
silent and the collector still indexes the note on its next pass.

**⚠️ IT CANNOT VERIFY THAT ANYTHING WAS PAID, AND NO CHEAP VERSION OF IT CAN.**
Proof-of-payment was designed and rejected on 2026-08-19: a preimage proves only
that someone *knows* the preimage, which is the payer **or whoever issued the
invoice**, so an attacker self-issues an invoice for any amount and passes. A
caller-supplied LUD-21 verify URL is worse. The only real version has this server
issuing the invoices, which puts it in the middle of a money path. Don't
re-propose it in either form.

**So the evidence standard is the SAME as the donor-signed path's**: the
browser's own observation of what settled. That is Reed's call and the symmetry
is the argument — if the evidence is good enough to publish from the donor's
account it is good enough to publish from ours. What differs between the two
paths is not evidence but **accountability**: on the donor path, possession of
the key proves an identity chose to stake itself on the claim. Here there is no
key to possess, so what stands in for it is **containment**:

- one identifiable publisher, so the bot's whole output is a single filterable
  set (`client_src = publisher-pubkey`);
- `excludes.json` removes all of it in one edit, reversibly;
- the caps below bound what one caller can do with it.

Keep it in proportion: **the index already accepts unauthenticated writes from
the whole of Nostr**, since anyone may publish a boost note from a burner key and
the collector indexes it. The endpoint removes the friction of generating a key,
not the capability.

**⚠️ THE VALIDATOR IS AN ALLOWLIST, and `e` and `p` are refused by omission.**
Our template emits neither, so refusing them is provably not a regression — and
with an `e` tag a note signed by this key appears to **reply** to any note in the
world, which is a far better vehicle for harassment than a standalone post nobody
follows; with `p` tags it becomes a mention blast at strangers from an identity
carrying our NIP-05. **If `buildExternalNoteTemplate` ever emits a new tag, add
it to `ALLOWED_TAGS` in the same change** or every site-signed note starts
failing. `scripts/test-sign-boost.mjs` feeds the validator from the **shipped**
builder rather than a fixture, so that coupling fails in the test rather than in
production.

Four more rules, each closing something specific: the `amount` must be **plain
digits**, because `Number('1.5e6')` is an integer and the string `1.5e6` reads as
1,500,000 to a JavaScript consumer and raises in the collector's `int()`;
`client` is not caller-settable, being our own attribution; an `r` URL is checked,
being a link published under our identity; and `created_at` is held to ±5min.

**⚠️ THE RATE LIMIT IS FRICTION, NOT A SECURITY BOUNDARY, and Pages has no rate
limiting binding.** The supported binding types are KV, Durable Objects, R2, D1,
Vectorize, Workers AI, service bindings, Queues, Hyperdrive, Analytics Engine,
variables and secrets; a Pages Function can only *bind* to a Durable Object class
and never define one, so the textbook counter would mean standing up a separate
Worker. It is a fixed-window KV counter instead, 5/min/IP. KV is eventually
consistent so a caller spread across data centres is undercounted, the
read-modify-write loses concurrent increments, and an IP limit falls to anyone
with a proxy pool. It still **fails closed** with nothing bound, because refusing
to run is what makes the operator decide.

### The Note Quotes One Receipt

`functions/api/sign-receipt.js`, `assets/js/zap-receipt.js`,
`login-widget/src/lib/summaryReceipt.js`, since 2026-10-03 (Reed's call, from
the BMB review of that day; BMB's #408 and #444 are the design record it
follows).

**Fountain draws a boost's ⚡ figure off the first kind 9735 the note quotes,
and off nothing else.** Not the note's `amount` tag, not the sum of several
receipts. BMB measured it on 2026-09-16 (two 33-sat leg receipts quoted under
a 100-sat note rendered "⚡ 33"), asked Fountain, and was told Fountain signs
one receipt for the total under its own key, because Fountain IS the recipient
and splits server-side. A client-side split can never produce a provider
receipt for the whole: four recipients are four invoices from four providers,
and the keysend legs have no receipt at all. So the only receipt for the whole
is one this site signs, and a note from here carried none, which is why an
OnlyBoosts boost showed in Fountain with no figure. BMB's first boost through
the same shape (note 81802c0c…, receipt 470f0fa0…, 2026-09-17) rendered
"⚡ 100" for a 100-sat boost split four ways, with no bolt11 on the receipt.

**The shape.** A kind 9734 names the sats that settled, the bot's key as `p`,
the relays the receipt is bound for, and the show's and item's NIP-73 pairs
(Fountain's own request shape, read out of two of its receipts). The oracle
derives the 9735 from it: `p` the bot, `P` the sender, `description` the
request verbatim, `amount`, the pairs mirrored. **No bolt11**: there is no
invoice for the total and a minted one nobody can pay would be a fabricated
payment record, which is a different thing from an attestation. The note then
quotes it twice over, because Fountain lists a note off the `q` tag and draws
the figure off the body: `['q', id, hint, bot]` and a final `nostr:nevent1…`
line (`receiptQuote`). A note with no receipt is byte-identical to the note
before receipts existed, and the collector reads `amount`, never the quote.

**The receipt names the note's figure, whichever that is** (2026-11-11). "The
sats that settled" above was the note's figure when it was written; since *The
Note Says One Number* a boost above the 90% floor may publish the typed
amount, and its receipt is minted for that same amount. A receipt for 3,302
quoted under a note for 3,333 would show the lower figure in Fountain and the
higher one everywhere else, which is the two-number state Reed ruled out. The
receipt was already an attestation by this site with no bolt11 behind it, so
its standing has not changed: it says what the note says.

**Who signs the request follows who signs the note.** On the donor route the
donor signs the 9734 (one more signer prompt) and the receipt's `P` names
them. On the bot route (signed out, Anonymous) the bot authors the 9734 from a
spec of three bounded facts, so the receipt's sender is the bot, as the note's
author is, and nothing names the person; this is the same rule as the note's
"From" line being prose. A donation mints nothing: it is not a boost.

**⚠️ THE ORACLE SIGNS NOTHING A CALLER WROTE.** It takes a 9734 and derives
the 9735; `validateSummaryRequest` refuses prose, any `e`, `client` or second
`p`, a `p` that is not the bot, fractional sats, more than the cap, a relay
that is not `wss://`, more than eight of them, and a ref outside the podcast
namespace; `verifyEvent` then holds the request to its signature. So a
stranger can make the bot attest a payment from their OWN key, or an anonymous
one from the bot's, which are the two claims `/api/sign-boost` already lets
them make, and nothing else. **The cap is the boost oracle's cap**
(`SUMMARY_MAX_MSAT` restates `MAX_AMOUNT_MSAT`, held equal by the test): one
number signs under this key. The counter is the boost oracle's KV counter in
its own window (`sign-receipt:`), because a bot-route boost now makes one call
to each. **The boost oracle admits the `q` tag once, and only under the bot's
own key**, so a note signed there can never present a stranger's event as the
receipt for a boost; the ingest endpoint reuses the validator without a key
and checks the shape alone.

**⚠️ THE PRE-SIGNED NOTE'S RECEIPT IS SIGNED AND HELD.** The modal signs the
note before the payment (*compose first, pay second*), so the receipt has to
exist then too, but a receipt on the relays for sats that may never settle is
a fabricated record. `mintSummaryReceipt({ publish: false })` signs it and
holds it in `presignedRef`; `publishPresigned` puts it on the relays only when
the pre-signed note is about to go out, which is only when every leg paid the
figure it names, and if no relay takes it the pre-signed note is dropped and
`handleShare` signs a fresh one from live leg state, minting again on the way.
A receipt minted after the payment carries the relays that ACCEPTED it as its
hints; a held one carries the relays it was bound for, and the oracle allows
the empty hint for that reason.

**⚠️ `BOOSTBOT_PUBKEY_HEX` IN `zap-receipt.js` RESTATES THE SITE IDENTITY
TABLE.** The widget addresses the donor's 9734 to it, and the oracle derives
its own from `BOOSTBOT_NSEC` and refuses a request addressed anywhere else, so
a rotated bot key not mirrored there makes every donor-route receipt fail
quietly: the note still publishes and quotes nothing. Rotate both.

**What the first live boost must prove**, as BMB's did: that Fountain's reader
takes the figure from a receipt signed by this bot key with no bolt11. BMB's
measurement is of its own site key; nothing in Fountain's reader is known to
distinguish the two, but it has not been measured for this one. Nothing
Fountain does with the receipt changes what the collector indexes.

**The site does not show the reference** (Reed's ask, 2026-10-29: the
`@nevent1…` chip at the foot of nearly every card was "pretty meaningless to
a human reader"). Measured on the 200 newest boosts, 60 messages carried a
note reference and 55 of those ended in exactly one, written by Fountain,
Boost Me Buddy, the relay bots and this site alike. `stripNoteRefs` in
`nostr-text.js` removes every `note1`, `nevent1` and `naddr1` reference,
with the whitespace before it, before a message is tokenized; `renderMessage`
applies it on the boost rows and the episode drawer, and the Boosts page's
cards apply it ahead of their own tokenizer. People stay chips. A message
that was only the receipt renders empty and gets no body. The note as
published is unchanged, so Fountain still reads the receipt off it.

### The one boost button

Boosting a SHOW (as opposed to an episode) pays the **feed-level** value block —
`/api/value` with a `podcastGuid` and/or `feedUrl` and no `guid`.

**Every boost affordance on a card is the same control**: the button built by
`assets/js/boost-button.js`, styled as `.ob-boost-pill` in **theme.css** (there,
because it is the one class the homepage and the detail pages both need). It
reads `--brand`, never `--accent`: the feed accents only exist on `index.html`.
It rides the right end of the card's Nostr Stats line, pinned by its own
`margin-left: auto`. Solid brand blue, the word "Boost", no bolt.

| Surface | Handler | Pays |
|---|---|---|
| Episodes / Songs cards | `episode-card-actions.js#onBoostClick` | that episode |
| Shows / Albums cards | `shows-feed.js#onShowBoost` | that show's feed block |
| `/show` community drawer rows | `show-page.js#onCommunityBoost` | another show's |
| `/show` hero button | `show-page.js#initBoosting` | this show's |
| `/episode` hero button | `episode-page.js#initBoosting` | this episode |
| `/episode`, `/booster` cards | `episode-card-actions.js#onBoostClick` | another episode |
| Playlists cards (`/music/playlists`) | `show-card-actions.js#onShowBoost`, through `playlist-card-actions.js` | that playlist's feed block |
| `/playlist` hero button | `show-card-actions.js#onShowBoost`, through `playlist-page.js` | this playlist's feed block |
| `/playlist` song rows | `episode-card-actions.js#onBoostClick` | that song (the note also names the playlist) |
| `/booster#playlists` rows | `show-card-actions.js#onShowBoost`, through `booster-page.js` | that playlist's feed block (only where it declares one) |

**`boost-button.js` is chrome, not a money path.** It builds a button and reports
clicks; each caller owns its own resolve-and-pay sequence, because what a boost
pays differs by surface. All go through `fromApiValue` → `applyExternalOverrides`.
Sharing the button and not the handler is the seam on purpose.

**It does not probe.** The hero button reveals itself only after a value block
resolves; a page can carry 150 community rows, so those reveal optimistically and
resolve on click, reporting an unpayable show in a toast at that point. Withheld
entirely from unidentified shows, which have no Podcast Index record.

**The community drawer is the only place on the site that pays a show other than
the one the surface is about.** The target guid and feed URL come off the row's
own data attributes and are threaded through `resolveValue` *and* `openBoost`
together — passing a guid to one and not the other would resolve one show's
splits and label the published note with another's.

### Boosting A Playlist

*2026-12-19, round three of playlists (`docs/playlists.md`).* Reed: "If a playlist has a value block, you should be able to boost it. 100%. We would boost it the same way you'd boost an album." Five of the 41 playlists declare a channel `<podcast:value>` (three of v4vmusic.com's, podtunes' two charts).

**The path is the album's, unchanged.** The `/music/playlists` card's pill and the `/playlist` hero's **Boost Playlist** button both call `show-card-actions.js#onShowBoost`, the album card's own handler, off the album card's attribute contract (`data-guid`, `data-feed-url`, `data-title`, `data-noun="playlist"`): `/api/value` with the playlist's guid and feed URL and no item, which reads the playlist feed's CHANNEL block from the RSS first (`source: rss`, measured on all five on 2026-12-19), Podcast Index as the fallback, the stored feed URL before the guid. No third resolve-and-pay sequence was written. The note is a show-level boost note (`["i","podcast:guid:<playlist>"]`, its `k`, no item), which the oracle's `validateBoostTemplate` takes as it takes an album's (`test-sign-boost.mjs`). The one widget change is a word: a `musicL` subject with no item says **Boost playlist** (`ExternalBoostModal.jsx#boostNoun`).

- **⚠️ Drawn only where the feed declares a block**, from the stored `value_json` (`boostable` on the playlist record); **what is paid is always the live `/api/value` answer at click time**, never the stored copy, and the API hands out no address.
- **⚠️ The curator's block never pays a song** (Boost Me Bitch's PR #249 draws the same line). A song is boosted from its own row, which pays the song's own block; the hero's button sits outside every song row (`[data-rr]`), and no row carries the playlist's guid or feed (`test-playlists.mjs`).
- Most of these blocks are keysend legs (node addresses), so a wallet that cannot keysend meets them the way it meets an album's: the screen says so before Send (A Split The Wallet Cannot Reach Is Said Before Send).

**A song boosted from a playlist's page names the playlist** (Reed, 2026-12-19: "If you boost a song while you're viewing it from the playlist page ... then sure"). Only a song row's Boost on `/playlist/<guid>` (`playlist-page.js` passes `playlistGuid`; no other caller does, and the `/music/playlists` drawer has no song Boost). **The payment is unchanged**: the song's own block at the song's splits, through `onBoostClick` exactly as on `/search`. **Only the note's tags change**, to Boost Me Bitch's shape, read off its own through-playlist notes on `relay.onlyboosts.social` (35 of them; its shape since 2026-11-18, 19 notes): the song's feed `podcast:guid` and its `k`, the song's `podcast:item:guid` and its `k`, then the playlist's `podcast:guid` **last, with no `k`**. The song's feed keeps the feed position, where every other app credits a boost. (Boost Me Bitch's earlier shape, 16 notes before 2026-11-18, put the playlist guid in the feed position and dropped the song's feed; that is not copied.) The note's text is the song's, unchanged. Never on a song played inside an episode, which already names two items (`externalBoostagram.js`).

**Where the boost is filed.** The collector and the edge ingest take the last `podcast:guid` as a note's as-signed guid, so such a boost's D1 row is written by the edge under **the playlist's guid** with the song as its item; the collector's next tick (about two minutes) replaces it under the song's feed through `canonical_guid`, keeping the playlist guid in `boosts.as_signed_guid`. In that window the playlist's page lists it and the song's album does not; no stub `podcasts` row is written for a playlist guid (below), and the episode stub, where one is needed, takes the song's own feed.

**The edge ingest writes no show for a playlist** (`functions/api/v1/boosts/ingest.js`). When a boost's guid is one of ours in `playlists`, the title-only stub `podcasts` row (and its FTS row) is skipped: a stub would put the playlist on the Shows charts, since `musicL` is not `music`. **The boost row itself is always written**; nothing is dropped from `/api/v1/boosts`, which Local Bitcoiners' bot reads. The collector holds the same rule (a boost whose effective guid is a playlist never produces a `podcasts`, `podcast_windows` or shard show row, and a recount deletes one the edge missed).

### Zapping A Playlist's Maker

*2026-12-19, round five of playlists.* Reed: "if it doesn't have a value block, then maybe they did that on purpose. Maybe they don't want it to be able to be boosted. But because you know their npub, you can always zap them ... If it doesn't have a value block, but it does have an npub with a working Lightning address, we would enable a zap on the site."

**A zap is not a boost, and nothing here calls it one.** The `/playlist` hero shows **Zap <maker's name>** ("Zap the Curator" where the profile has no name) exactly where it shows no Boost: the feed declares no channel value block and names its maker's key (`owner_pubkey`). No boost note is published, the playlist's `#boosts` and figures never count it, and the zap receipt (kind 9735) is the maker's wallet's to publish, as on every zap.

- **⚠️ The button appears only once the maker's address answers as a zap endpoint**: the maker's kind 0 `lud16` resolves to an LNURL pay request with `allowsNostr` and a 64-hex `nostrPubkey` (`boost-actions.js#resolveZapTarget`). The check runs in the browser when the button would be revealed, since it is a verb; the Function ships the button `hidden` and fetches nothing from the maker's server. A failed check leaves no button. On 2026-12-19, six of the 42 playlists qualify on the facts (no block, a maker's key), by five makers; Dope Ah Tracks' maker has no `lud16`, so five playlists by four makers show the button, Reed's own Western Mass list among them (a self-zap).
- **The tap is the site's zap path, unchanged except for its target.** `openZapModal` / `buildZapModal` / `performZap`, as on a boost note's Zap: sign-in first (`ensureLoggedIn`), the widget's own "Zap N sats?" (`payInvoiceVerified`), the invoice refused unless it asks for exactly the zap's millisats (`bolt11Msats`), the recipient's `minSendable` and `maxSendable`, and no re-pay from `uncertain`. **No sats cap of the site's own applies to a zap**, as none ever has: the 5,000,000 is the boost modal's `MAX_SATS` and the bot signer's `SITE_SIGN_MAX_SATS`, and the global's gate signs a kind 9734 on its kind alone (`siteApi.js#checkSiteSignTemplate`, which takes the e-less request; `test-playlists.mjs` feeds it the one the preview built).
- **The zap request is NIP-57's profile zap**: one `p` (the maker), no `e`, the `relays`, `amount` and `client` tags a note zap carries. **No playlist tag rides it**: no client convention exists to follow, and a tag of our own would mean nothing to the maker's wallet or to any client reading the receipt.
- **The hostile-address rules are shared, and tightened** (`fetchPayRequest`, which both the check and the zap call): the domain must be a bare host name (letters, digits, dots, hyphens, an optional port), an address with a second `@` is refused, the local part is encoded, and every fetch is bounded. A boost note's Zap passes through the same function.
- **The hero only.** The `/music/playlists` cards and `/booster#playlists` rows do not offer it: each would check one maker's server per row on every view, for a verb most rows will never use.

### A Song Is Boosted From Its Own Button

Built 2026-11-24, redesigned 2026-11-25 at Reed's request. On `/episode`, each
song row in the chapters list and the player's now-playing line carry a Boost
button for that song (`episode-page.js#songBoostNode`). It pays the song as if
boosted while it played, playing or not: the song's value block at its
`<podcast:valueTimeSplit>` percentage and the show's at the rest, one press.

- **⚠️ "BOOST THIS EPISODE" PAYS THE EPISODE ALONE AND NEVER READS THE PLAYER.**
  The first build paid whatever song was on when the hero button was pressed,
  as Boost Me Bitch does; Reed: the button says episode, he usually wants to
  boost the show for playing him the music, and racing the end of a track to
  boost it is the part of BMB he would not copy.
- **⚠️ THE FEED HAS THE LAST WORD ON THE SONG AND ITS SHARE.** The page knows the
  song from `/api/episode-songs` (cached an hour; labels only). The button asks
  `/api/value?at=<a second inside the window>&song=<item guid>`, which reads the
  window from the feed it has just fetched and answers only with one naming
  that song (`timeSplitAt`'s `want`). A feed edited since the page loaded is
  refused with a message, never paid as whatever now sits at that second. A
  song with no payable block is refused too; the episode stays boostable.
- **⚠️ ONE PAYMENT, TWO BLOCKS, NO LEG DROPPED** (`value-block.js#combineTimeSplit`).
  The song's block at `remotePercentage`, the show's at the rest, each in its
  own proportions, so the weights sum to 100 and `distributeSats` divides the
  typed amount exactly. A show leg at 0% stays in the list and is skipped. The
  song's legs carry `group: 'track'`, which the screen marks with ♪ and which
  decides the note; it changes nothing about how a leg is paid, retried,
  checked or offered by QR.
- **The screen leads with the song**: "⚡ Boost song", the song and artist, the
  episode it was heard on, and the division.
- **Every split's boostagram carries the moment**: `ts` (the player's position
  if it is inside the song, otherwise the song's start) and bLIP-10's
  `remote_feed_guid` / `remote_item_guid`, on the song's splits and the show's
  alike. `value_msat_total` is the typed amount on every split, as always. The
  BoostBox descriptor is unchanged.
- **⚠️ THE NOTE NAMES THE SONG ONLY IF A SONG SPLIT LANDED** (paid, or
  unconfirmed and counted), from live leg state; the pre-signed note carries it
  when the plan pays the song, and is only published when everything paid. The
  host pair comes first and the song pair last, two items and never a third:
  Boost Me Bitch's shape, which the collector's `split_credit` credits by
  finding one item in the other's time splits. Last pair wins in both the
  collector and the edge ingest, so the boosts row is the song's and the show's
  share is its `boost_credits` row, written by the collector's next tick, never
  at the edge (OB-back, 2026-11-24). Reed's first real boost, 2026-11-24, 123
  sats during "Keep On Playin'" at 90%, was credited 111 / 12 within minutes.
- **The Boost buttons show to everyone** (a wallet, not an account) and resolve
  on the press, since an episode can carry thirty songs.
- **Not in v1**: a window of inline recipients (a guest's share) is not paid,
  as it never was here; the summary receipt names the show alone.

### A Song Boosted On Its Own Names Its Artist

**Superseded 2026-12-28 (The Note's Format): the note no longer names a song boosted on its own; its link does.** Reed, 2026-12-16; OnlyBoosts Radio's note follows the site's. A boost of a
music feed's own item (a track on `/episode`, an album's track on `/show`, a
song card, the homepage hero, a search row) adds `🎵 <song> - <artist>` under
the `🎙️ <album> • <song>` line. The artist is the feed's author as written: the
two detail pages put it in their boost payload for a music feed only, and the
cards, hero and search rows ask `/api/v1/podcasts/<guid>?boosts=0&episodes=0`
on the press, beside `/api/value` (`episode-card-actions.js#showArtist`), and
leave the line out when that answer is slow or fails. The line claims nothing
the `🎙️` line does not: the item is the song and the whole boost paid it.
A song inside an episode keeps the rule above (its own line, only if its split
landed), and the artist field never adds a second line. One item pair either
way; the oracle signs the line as a title, and the site's message strip and
the collector's dedupe both read it as titles, not words.

### The Boost Is Indexed At The Edge Before The Collector Sees It

*Shipped 2026-09-06, Reed's ask.* Every number on this site comes out of D1,
and D1 is fed by the collector on a timer (five minutes then, two since the
same day's collector change): scan the relays, resolve guids, dedupe, enrich
from Podcast Index, push the delta. So a boost sent from OnlyBoosts itself
took anywhere from a few seconds to several minutes to appear on the feeds, and a first boost on an un-indexed episode
(the catalogue drawer's whole purpose) had no page until the collector
enriched it.

**`POST /api/v1/boosts/ingest` is the second sink for the site's own boosts.**
`ingestBoostNote` in `login-widget/src/lib/siteIngest.js` runs after
`publishSignedKindOne` on both publish paths in `ExternalBoostModal` (the
fresh sign and the pre-signed note) and hands the published event to the
endpoint, which writes the boost row, its FTS row, a marker in `boosts_edge`,
a title-only stub for an episode or show D1 has never seen, and recounts the
touched show's and episode's aggregates from D1.

Five rules, each of which decides something a change elsewhere could undo:

- **⚠️ THE COLLECTOR REMAINS THE SOURCE OF TRUTH; THE EDGE'S ROW IS
  PROVISIONAL.** The delta's boost insert is keyed on the event id, so the
  row it writes for this note collides with the one written here and nothing
  is counted twice; its podcast and episode projections are `INSERT OR
  REPLACE` from the box database, so every recount and every stub written
  here is overwritten within one cycle. **The collector-side half is two
  duties hanging off `boosts_edge`** (recorded in `schema.sql` beside the
  table): a boost listed there is *replaced* by the delta rather than
  ignored, so the collector's parse, guid canonicalization and client
  classification win; and a row there older than a few hours with no local
  counterpart is an orphan (the note never reached a relay the scan reads)
  and is deleted with its show and episode recounted. **Both landed the same
  day** (`build_edge_sql` in `d1_sync.py`, on every `--remote-delta`; the
  orphan age is `EDGE_ORPHAN_AGE`, 3 hours, the scan's own overlap; the walk
  is pinned by `bots/global-boost-scan/test_d1_edge.py`). Two cases the
  contract did not name are handled on the same walk: a marker whose local
  row is excluded or a duplicate is removed from D1 with its guids recounted,
  and a marker whose local row was already synced is re-pushed as a replace
  so the edge's version never wins by history. The read of `boosts_edge`
  fails open — before the first edge boost the table does not exist.
- **⚠️ ONLY A NOTE A RELAY ACKED IS HANDED OVER.** The index counts notes on
  Nostr. A note no relay accepted is not on Nostr, the collector would never
  see it, and its row would be an orphan: the boost would appear and then
  vanish when the sweep ran. `publishSignedKindOne`'s answer gates the call.
  **Since 2026-12-13 OnlyBoosts' own relay (`relay.onlyboosts.social`)
  takes a copy of every boost note, and its OK counts here**: the collector's
  scan reads it (`CORE_RELAYS`, second, from 16:33 UTC that day), so a note
  only it took is indexed on the next tick and is no orphan. ⚠️ That is a
  coupling: if the scan stops reading it, `publishSignedKindOne` goes back
  to `ackedWhereRead` (`ndk.js`), which still decides "published" for a
  profile. The share state never read this answer, so nothing signs a second
  note (`docs/relay-sets.md`, OnlyBoosts' Own Relay).
- **⚠️ THE ENDPOINT ACCEPTS ONLY WHAT THE ORACLE WOULD SIGN.** The signature
  has to verify, and the note has to pass `validateBoostTemplate` imported
  from `sign-boost.js` (not restated), with one widening: the clock window
  is ±15 minutes rather than ±5, because a pre-signed note reaches here after
  the payment settles and an UNCERTAIN leg can hold that for minutes. It
  also has to carry the site's own `client` tag and name a show. The trust
  level is unchanged from the collector's: anyone may already publish a
  burner boost note and be scanned; this removes the wait, not the
  requirement, and `excludes.json` answers a fabricated note the same way.
- **⚠️ EVERY FAILURE IS INVISIBLE TO THE DONOR, DELIBERATELY.** The sats are
  gone and the note is published; the only thing at stake is whether the
  boost shows in seconds or minutes, and the collector closes that gap by
  itself. So the call is not awaited, never touches the share state, and
  logs at `info`. A 503 (no D1, no KV), a 429 or a 400 costs the fast path
  and nothing else. It is a `keepalive` fetch so the modal closing does not
  cancel it.
- **⚠️ NO EPISODE METADATA IS FETCHED AT THE EDGE.** The stub carries the
  title the widget already had and nothing else: artwork falls back to the
  show's through the chain every row already uses (`e_image || p_image`),
  and the date, duration, enclosure and shownotes arrive with the collector's
  enrich. Asking Podcast Index here would be a second enricher disagreeing
  with the first. For the same reason no `profiles` row is written: a
  first-time booster's name resolves through the Primal fallback on the
  client, as any unresolved booster's does, until the collector stores it.

What it does not change: boosts from Fountain, Wavlake and every other app
keep the collector's cadence; a private boost publishes no note and so has
nothing to ingest; and a page the reader loaded within the last five minutes
may still be served from the browser's HTTP cache (`max-age=300` on the
edge-rendered pages, 30s on `/api/v1`), which is a reload away.

`scripts/test-boost-ingest.mjs` covers the endpoint end to end, on the
members-search pattern.

### The Boostagram Message Cap

**300 bytes of UTF-8, since 2026-09-09.** Reed's call, after the number was
measured rather than inherited: it had been 200 characters, BoostMeBitch's
cap, from the day the external boost shipped. `MAX_MESSAGE_BYTES` and
`clipMessage` in `externalBoostagram.js` are the one definition; the modal's
counter, its edit guard and every builder read them.

**The keysend path has one hard limit and it counts bytes.** Lightning's
onion is 1,300 bytes shared between the route's hop records and the final
hop's custom records (BOLT 4). bLIP-10 sets no limit of its own, and Helipad
truncates nothing. A boostagram that does not fit is not cut: the wallet
cannot build the onion, or the pathfinder finds no route short enough, and
the leg fails. So the cap is about routability, and the question is how much
of the 1,300 our own JSON spends before the message.

**Measured over 800 indexed episodes** (400 podcast, 400 music), building the
boostagram this site actually sends for a signed-in donor and reserving 55
bytes per intermediate hop and 97 for the final hop's fixed records:

| `url` / `boost_link` | JSON without message (median) | Headroom at 5 hops, worst / p5 / median | 300 fits | 350 | 400 |
|---|---|---|---|---|---|
| BMB link in both (until 2026-09-09) | 687 | −59 / 216 / 283 | 21% | 1% | 0% |
| feed URL / episode page here | 592 | 131 / 318 / 380 | 98% | 84% | 28% |
| feed URL / BMB link (an episode with no page) | 637 | 86 / 273 / 335 | 86% | 32% | 1% |

At four hops or fewer, 300 fits every episode in the index on the page link.
The bottom of every column is an episode whose item guid is a full URL (9%
contain a slash), which lands in `episode_guid` and again in the link; no
link choice reaches those, only a per-boost budget would.

**Why the two link fields changed with it.** Both carried the BMB episode
URL, ~125 bytes twice. bLIP-10 defines `url` as the podcast's RSS feed URL
and `boost_link` as the app's own episode link, and Helipad (`RawBoost` in
`src/boost.rs`, checked at commit 2cdca7d) reads neither by name, keeping
them only in the raw TLV it shows in a boost's detail panel. The feed URL
(median 65 bytes, present for every show in the index) now rides `url`, and
`boost_link` is the note's own link: `/episode/<guid>` for a titled episode,
BMB for one without a page, which is what `episodeBoostLink` already chose
for the note. Every boost surface passes `feedUrl` beside `bmbUrl`.

**The lnaddress path is bounded per recipient and needs nothing.** LUD-12's
`commentAllowed`, sampled over the 82 distinct Lightning addresses in the top
233 value blocks (all answered): Alby 255 (68% of lnaddress legs), Fountain
500 (27%), Primal and Strike 200, Minibits 100, Blitz 150. The BoostBox
descriptor is 72 characters and takes precedence when it fits whole, so an
Alby leg that stays on LNURL carries 182 of the message and a Fountain leg
427; `buildLnurlComment` already does exactly that.

**Bytes, not characters, and cut on a boundary.** The corpus runs 1.25 bytes
per character at p95 and 3 at the max; an emoji is four bytes and a mention
is 69. `clipMessage` drops a character that would straddle the edge rather
than leaving a broken byte, and the modal's counter shows the byte count.
`scripts/test-mentions.mjs` pins all of it.

### A GIF In The Boost

**Since 2026-11-12 the composer has a GIF button, and the GIF is the last line
of the message.** `withGif` in `login-widget/src/lib/gif.js` joins the words
and the link into one string, and that one string is what the boostagram TLV,
the LNURL comment, the note and the 300-byte counter all read. There is no
second field anywhere, so a GIF costs what its link weighs: 93 bytes for 87%
of 1,200 sampled items, 105 for 12%, 106 at the most, plus one for the line
break when there are words. A pick that would pass 300 is declined with the
count, and the message is left as typed.

**The source is gifs.nostr.build**, the search API nostr.build runs for Nostr
clients. BoostMeBitch uses GIPHY through its own server; nostr.build was
chosen because the files are already where Nostr clients load media from, the
API needs no key in the browser, and it carries no tracking parameters. The
client is registered as `onlyboosts` under Reed's account. **The API
identifies a caller by its `Origin` and nothing else**: the browser calls
`/api/v1/search` with a plain `fetch` and no headers. An origin that is not
registered answers 403 with no CORS headers, which the page sees as a network
error and the picker reports as "GIFs are unavailable right now." A new
hostname (a custom domain, a preview pattern) has to be added to the client at
gifs.nostr.build before the picker works there; `http://localhost` works
unregistered. Never send an `Authorization` header from the page and never put
an API key in the bundle; both are nostr.build's rules.

**Attribution is a condition of use.** "GIFs from nostr.build", linked, stays
visible in the picker.

**The grid is nostr.build's own module, vendored.** `gifGrid.js` is their
`gif-grid.js` byte for byte under a header naming the source and the date;
do not edit it, replace it. It plays `mp4` previews in a small pool of
`<video>` elements (an animated `<img>` per tile stalls a phone), sends one
request per query and never aborts one. `GifPicker.jsx` is the state machine
around it: a 300 ms pause after typing, no search on a single Latin letter,
Enter searches at once and reaches nothing outside the picker, Escape closes,
one pick per opening. There is no trending endpoint, so the picker opens on
eight starter words and runs the first.

**⚠️ `gif-grid` is written in the React `className`, not left to the module.**
The module adds the class itself; React rewrites the whole attribute the first
time the grid's opacity changes, the class goes, and every tile is placed
against the picker instead of the grid, over the search field. This shipped to
a local browser once and was only visible on the second search.

**The picker is an overlay inside the card, and the form behind it is
`inert`.** It is not a second modal and it holds no scroll lock of its own. A
throw while the grid is being built is caught and reported as unavailable,
because a render crash here would unmount the widget root with a typed message
and an amount behind it.

**In the note the link has its own line, outside the quotation marks**, under
the `💬` line (or in its place when there are no words). A client that draws
media draws a link on its own line; inside the quotes it would be followed by
a `"` and several clients would not. `splitGif` takes the last line off the
message when it is wholly a GIF link, and only then. The note also carries one
NIP-92 tag, `['imeta', 'url …', 'm image/gif', 'dim WxH']`, four items because
the oracle's `MAX_TAG_ITEMS` is four.

**The oracle validates the tag rather than allowing it.** `imeta` is in both
allowlists in `functions/api/sign-boost.js`, and `checkGifImeta` refuses
anything but: at most one tag, exactly four items, a URL on
`gifs.nostr.build` ending `.gif` or `.webp`, a type of `image/gif` or
`image/webp`, a `dim` of two numbers, and the URL present as a whole line of
the content. The bot will therefore not sign a tag pointing anywhere else, nor
one for a picture the note does not show. `/api/v1/boosts/ingest` reuses the
same validators, which is why the allowlist had to change at all: without it a
booster's own signed GIF note would be refused at the edge and wait for the
collector. The pattern in the oracle and the pattern in the widget are the
same expression, and `test-sign-boost.mjs` compares their sources.

**A link is sent whole or not at all on the LNURL path.** `commentAllowed` is
the recipient's number (Alby 255, Primal and Strike 200, Minibits 100), and a
cut through a link leaves the recipient a dead one. `sliceWholeUrls` drops a
link the cut would land in, from its first character. The keysend path needs
nothing: the GIF is inside the 300 bytes the onion was measured for.

**What is not built.** nostr.build's guide suggests a Report action where
people see GIFs they did not choose, and a suggest combobox on the field;
neither is here. The site's own feed draws the GIF because `renderMessage`
already draws any image link on its own line, and `stripBoilerplate` leaves it
alone; that was run against a built note, not assumed.

**The duplicate filter reads the GIF line as part of the comment.** Two
notes from one publisher key with the same words and the same GIF inside
`TWIN_WINDOW` are twins, as two with the same words always were; a GIF with
no words now counts as a comment where the bare template did not.

### A Voice Message In The Boost

**Local Bitcoiners shipped voice boosts on 2026-12-06 (their voice-boosts
merge, lb-v120), and this is their feature ported at Reed's ask the same
day.** The booster records up to three minutes, or attaches an audio file;
the clip is encoded in the browser to a 64 kbps mono MP3, uploaded to
blossom.primal.net when Boost is pressed, and its link rides as the last line
of the boost message. Their `CLAUDE.md` ("Voice boosts") is the original
design record; what follows is what differs here and what must not be lost.

**⚠️ Only a show whose podcaster asked for it.** Reed's rule, 2026-12-06: not
every podcaster will want voice messages arriving in their boosts, so the
recorder appears only on a show listed in `VOICE_SHOWS`
(`login-widget/src/lib/voiceMessage.js`), and a show is added there only at
its podcaster's request. The first entry is Local Bitcoiners, Reed's show with
Rev Hodl, whose own site already takes voice boosts (Reed, 2026-12-07); it is
unannounced, as a test of whether anyone notices or uses it. The second is
Chad and Reeds Podcast, Reed's show with ChadF (Reed, 2026-12-17). The OnlyBoosts
Social Hour was the first entry and came out a day later at Reed's word,
because the show has no time on air for three-minute recordings; it went back
in on 2026-12-24 for its three-hour end-of-year show, which Reed announced on
Chad and Reeds Podcast so listeners could send one in before it aired, and came
out again on 2026-12-29. The third is YATA - You Are The Algorithm (Permanerd
and Oshi; Reed, 2026-12-29): their own site, a fork of Local Bitcoiners', takes
voice boosts, which Reed took as the ask. `voiceAllowed` also refuses a song boost, whose splits pay an
artist who was not asked, and a donation.

**Every boost card plays an audio link, whoever sent it.** That half is not
gated: a voice boost sent from Local Bitcoiners, or any `.mp3`, `.m4a`, `.ogg`
and similar link in a message, renders as a player on every surface.
`assets/js/voice-clip.js` (two-sided) renders the box at the edge and in the
feeds through `nostr-text.js#renderMessage`, and `boosts-thread.js` renders
the same box on the Boosts page. `assets/js/voice-player.js` (LB's player:
play, a waveform that is the seek bar, the time, Save) is loaded on every page
by `nav.js` and swaps each `[data-voice-src]` box for the working player,
including boxes that arrive later, through a MutationObserver; no renderer
calls it. Without JavaScript the box's play and save buttons are links to the
file.

**⚠️ The clip's line counts toward the 300 bytes, and nothing is cut to make
room.** This is the one real difference from Local Bitcoiners, whose show
note takes 1,500 characters and cuts the words. The link is 95 bytes, 96 with
the line break, and it is reserved from the moment a clip is attached:
`VOICE_PLACEHOLDER` stands in for it at its exact length, so the counter, the
field's own limit and a GIF or mention pick all measure the message that will
be sent. A clip attached to words already near the limit turns the counter
red with a line saying by how much; the Boost press refuses the message until
it is shortened. The words, the GIF and the clip leave in that order.

**⚠️ The upload happens in `startPay`, before the pre-signed note and before
any payment.** A failed upload stops the press with nothing paid and the form
as it was. A clip from a boost that is never sent never leaves the browser,
which matters because nothing on Primal's server can be deleted. Boosting as
yourself signs the upload (kind 24242) with your key; Anon and signed-out
boosts sign it with a throwaway key, never the site's. The answered link must
be `https://blossom.primal.net/<sha256 of the bytes sent>.mp3`
(`voiceClipHash`) or it never reaches a payment. The form is `inert` while
the upload runs, so the message cannot change between the press and the
payment, and the recorder stays locked from the press until the payment
starts or the press is abandoned (`payPending`), so a clip removed during the
signer's prompts cannot leave a Retry, a QR invoice or the note without the
link the payment carried. A form closed while the signer is asking for the
upload's signature sends nothing (`uploadBlob`'s `isCancelled`, checked
between the signature and the PUT). One known gap, left by choice
(2026-12-09): a clip uploaded under the person's key, a payment that then
fails to start, and a switch to Anon before the second press reuses that
upload; uploading it again under a throwaway key would give the same link and
would not take the first upload back, so nothing would be gained. `startPay` hands the composed message to the pre-signed note and to
the payment explicitly, because its render's `expandedMessage` does not hold
the link yet; once `voiceSent` is set, `expandedMessage` carries it, so the
note, a Retry and a QR invoice send the same text the first pass did.

**In the note the link is its own line, after the GIF's, outside the
quotation marks.** `buildExternalNoteTemplate` takes the clip off with
`splitVoice` before it takes the GIF off with `splitGif`. No `imeta` is
written for the clip: an `.mp3` link is enough for every client that plays
one (Primal, Amethyst and Wisp, on Reed's test of the LB version), and the
oracle admits `imeta` for a GIF alone, so the oracle did not change.
`stripOwnTemplate` skips every trailing link line when it looks for the
closing quotation mark, so the site reads its own note back to the words, the
GIF and the clip.

**The LNURL comment keeps the clip whole.** `sliceKeepingVoice` cuts the words
rather than the clip's link when a recipient's `commentAllowed` is short, and
falls back to `sliceWholeUrls` only when the clip itself cannot fit. Local
Bitcoiners' value block is three Lightning address splits, so this is the path
its boosts take. Measured 2026-12-07: both getalby.com addresses allow 255
characters, which holds the descriptor, the clip and some of the words; the
minibits.cash address allows 100, which holds the descriptor and the first
words but not the clip. The BoostBox record behind the descriptor carries the
whole message regardless.

**Three static files under `/assets/widgets/`, outside the bundle**, copied
from Local Bitcoiners unchanged: `voice-capture-worklet.js` (the audio
thread), `voice-encoder-worker.js` (encodes while the person talks) and
`lamejs.js` (vendored @breezystack/lamejs 1.2.7, LGPL). The service worker
serves them stale-while-revalidate, so `voiceRecorder.js` loads them with
`?v=1`; bump it whenever their messages change. iOS starts audio only inside
the tap, so `startVoiceRecording` must stay the first call in the click
handler.

**Every page's CSP has `blob:` in `media-src`**, the eight HTML shells and the
five edge-rendered pages' own heads, because the recorder's review player
plays an object URL. `scripts/test-voice-message.mjs` scans all thirteen.

**What is not built.** A self-hosted Blossom server (LB tabled it for this
port; Primal's is used, as there). A podcaster-facing way to ask for the
feature; a show is added to `VOICE_SHOWS` by hand. A transcript of the clip.

### The Feed URL Resolves Before The Guid

*2026-09-06, found on Stacker News Live.* Podcast Index keeps one feed per
`podcastGuid` for `podcasts/byguid` and `episodes/bypodcastguid`, and after a
show moves hosts and keeps its guid that can be the dead record: the show went
from Anchor to a Fountain-hosted feed in August 2025, and a year later the guid
lookups still answered the Anchor record, 404 since 2025-08-26, its episode
list frozen at #186 while the show was at #240, and **its value block a year
old**: a keysend split of 95/4/1 with a Podcast Index leg, where the live feed
declares lightning-address recipients at 98/2. Every boost from this site paid
the old split. Same person at the end of both, so nobody was misdirected; the
site's rule is nonetheless that the external boost pays exactly what the show
published, and it did not.

The collector resolves a moved show through its live sibling and stores that
feed's URL (`enrich.resolve_show`, the same day). **So the URL the page passes
is the better key**, and `/api/value` and `/api/catalogue` now resolve it
first (`podcasts/byfeedurl`), falling back to the guid for a URL Podcast Index
does not know or a caller that passed none. The old order rested on "a guid is
stable where a URL can move"; the URL moving was exactly the case it got
wrong. A stale stored URL (a show that moved within the day, before the
refresh) resolves to the same record the guid does, so the fallback is never
worse than the old path. Every boost surface already passed the feed URL when
it had one; no client changed.

Measured over every stored feed URL on 2026-09-06, this show was the only one
with real traffic in the state (four hard 404s in ~1,000 feeds that answered).
`scripts/test-value.mjs` pins the order on the money path, `test-catalogue.mjs`
on the drawer.

### A Song Found Through Music Index Names No Feed

*2026-12-22, Reed, with Hey Citizen's yes.* Music Index (musicindex.org) finds
songs by title across the V4V music feeds, which neither D1 nor Podcast Index
can (`functions/_shared/music-index.js`). **It is a search, never a payment
source.** Nothing asks it for a value block (no `include=` of any kind), and a
row it answers carries `show.feed: null`: `/api/value` resolves a passed feed
URL before the guid (the section above), so a URL taken from a second index
would choose which RSS the split is read from, the Stacker News Live failure
in another form. A Boost on such a row sends the album's podcast guid alone,
and `/api/value` resolves it through Podcast Index to the feed's own RSS:
measured on 2026-12-22, 30 of 30 sampled songs (15 self-hosted, 15 Wavlake)
found their split that way, 29 of them from the RSS. A feed Podcast Index does
not hold (2 of 80 sampled, both Wavlake) gets "no value block", never a guess. `scripts/test-music-index.mjs` holds both,
confirmed red on a value-block request and on a named feed URL.

**Superseded for one case on 2026-12-25** (the next section): a feed Podcast
Index does not hold is now looked up in Music Index server-side, by `/api/value`
alone. The search rows still name no feed URL and still send the guid alone.

### The Feed's Address From Music Index

*2026-12-25, Reed, approved in OB-back's tab after the stale-index cases
(Jimmy V, Stacker News Live) were set out: "You're just saying we take it
straight from the feed. Definitely, we should do that. And yes, we should add
that music index as a fallback."* When `/api/value` is called with a podcast
guid alone (no feed URL, no feed id) and Podcast Index gives no record of it
(none held, or Podcast Index failed or timed out; the two are not told apart,
since either way the guid check below decides), it
asks Music Index for that guid's feed record (`GET /music/v1/feeds/<guid>`,
`musicIndexFeedUrl` in `functions/_shared/music-index.js`) and takes **only its
`feed_url`**. It fetches that RSS exactly as step 1 does and believes the
address **only if the channel's own `<podcast:guid>` is the guid asked about**
(case folded). The split is the feed's own: the item's block, then the
channel's, with the time split read the same way. Music Index's value blocks
are never asked for.

The guid check is what makes a second index safe here. A wrong address can
at worst serve a different feed, and a different feed names a different guid,
so it pays nothing. A stale address can serve an old copy of the same feed
(same guid, older splits); that is the exposure Podcast Index's `byguid` record
already carries on main, not a new one; a feed that declares no `<podcast:guid>`
cannot be checked and pays nothing either. One rule is stricter than step 1:
an item the byte cap may have cut is not answered with the channel's block,
since there is no Podcast Index record to read it from and the channel's block
may not be what that song pays. The answer carries `via: "musicindex"` beside
`source: "rss"`. The worst case is about 20 seconds (Podcast Index 10, Music
Index 4, the RSS 6).

Measured on 2026-12-25 through production: 3 of 77 Music Index feeds sampled
answered "feed not found in Podcast Index". Music Index is music only (all
8,606 feeds, OB-back's count). `scripts/test-value.mjs` holds it, confirmed red
with the guid check removed. On the collector's side, OB-back's MI enrichment
stores a Music Index feed URL as `shows.feed_url` only after fetching the RSS
and matching the guid, the same rule.

### The Value Block Comes From The RSS, And Podcast Index Is The Fallback

*2026-09-23, found by a listener's question about Jimmy V's collection.* From
the day `/api/value` shipped it read the split from Podcast Index, on the
argument that many hosts (Anchor and Spotify especially) strip
`<podcast:value>` from the feed while PI still holds the block from the
host's own settings. That argument is correct about those feeds and wrong as
a rule: PI's episode records keep the block each item was ingested with, and a
publisher editing their feed does not rewrite them.

Measured on the feed in question (`music.jimmyv4v.com`, thirteen songs): the
RSS declares one channel block, six legs, and no item blocks. `/api/value`
answered three songs with that block and **ten with a stale seven-leg block**:
Fountain Boostbot at 1%, a Kolomona leg carrying a custom value, Steven Bell at
3 rather than the feed's 4. Every song boost from this site to those ten
tracks paid it. The site's rule is that the external boost pays exactly what
the show published, and only the feed says what that is. A second finding
sharpens it: PI labels a copied channel block `episode` too, so from PI alone
an item's own block cannot be told from a copy of the feed's.

**The rule now.** The Function fetches the feed first, bounded three ways
(6s, 4MB, a streamed read), and reads it with a namespace-agnostic regex, the
same shape the collector's podroll and publisher passes take, since Workers
have no DOMParser. The item's own block wins; a `valueTimeSplit`'s recipients
are cut out first, since they belong to a window of the episode and not to
the boost; a `liveItem`'s block is not the channel's. An item with no block
gets the channel's, and so does an item no longer in a complete feed. PI is
asked only when the feed is unreachable, is not RSS, declares no block
anywhere (the Anchor case, which is why PI was the source), or was cut by
the cap before the item, when PI's record of that item is the next best
reading and the channel block read from the head comes after it. A caller
that passed no URL still gets the feed's answer, through the URL PI's record
names. The response carries `source: 'rss' | 'pi'` so a live boost can be
checked against this rule.

**What did not change.** The PI side keeps its own order (the section above:
the stored feed URL before the guid). Recipients from both sources come out
through the one normalizer, so the wallet sees one shape whichever answered.
`value-block.js` in the browser still carries a DOMParser reader of the same
block with no caller; the edge does the read now. `scripts/test-value.mjs`
holds the rule, confirmed red on five mutations.

### The Page Pays Only Through The Widget's Own Question

**⚠️ `window.LBLogin` PAYS NOTHING WITHOUT ASKING (Reed, 2026-12-10: "asking
every time might not be bad here").** Any script on this origin can call the
global, so it no longer carries a bare `payInvoice`; `payInvoiceVerified`, the
zap button's path, shows the widget's own "Zap N sats?" (`PayConfirmModal`, focus
on Cancel) with N read from the invoice, and pays only on its own button.
Anything else answers `{ status: 'cancelled' }`, which the zap window reads as
nothing sent. Boosts never come here: the boost modal is the widget's own. The
same change took `getNDK` off the global (its signer holds a created account's
key), limited `signEvent` to the kinds the site signs, and asks a remote signer
per kind (`login-widget/src/lib/siteApi.js`). The Coordinator's predeploy check
added four: the account settings' one kind 30078 (sole tag `d`
`onlyboosts:settings`) is signed and opened through its own gate
(`decryptOwnSettings`), since refusing it had silently stopped settings
following the account; `getUser` and the page's `onChange` hand out a frozen
`{ pubkey, npub, profile }`, never the NDKUser whose `.ndk` reaches the signer;
the wallet gate (`ensureWalletForPay`) is module-private; and a zap's invoice
must ask for exactly the zap's millisats before either wallet path, the raw
WebLN one included (`boost-actions.js#bolt11Msats`). It limits the damage of
script that should never have run; the script policy is the wall
(`scripts/test-security.mjs`).

