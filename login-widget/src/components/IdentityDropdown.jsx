import { useEffect, useRef, useState } from 'react'
import { shouldNudge } from '../lib/starterWallet.js'
import { createPortal } from 'react-dom'
import AvatarPill from './AvatarPill.jsx'
import LoginButton from './LoginButton.jsx'
import { getInFlight, onInFlightChange } from '../lib/boostQueue.js'
import { WhyLink } from './NudgeBar.jsx'

/**
 * Dropdown menu anchored to the IdentityWidget trigger button.
 *
 * Rendered via portal to document.body so it can escape the nav's
 * overflow-clip.
 *
 * ⚠️ ITS z-INDEX IS SET AGAINST THE SITE'S NAV, NOT AGAINST THE WIDGET'S OWN
 * LADDER. `#top-nav` in assets/css/nav.css is `position: sticky; z-index: 100`,
 * and this menu portals to document.body, so the two compete directly at body
 * level. It sat at z-[90] and lost, which put the menu behind the very bar it
 * hangs from — the one overlay on this site where that is guaranteed to show,
 * because the trigger is *in* the nav. 120 clears the nav and also the boost
 * progress banner's z-[110], which has to stay true: clicking that banner is
 * what opens this menu. Position is computed from the trigger's bounding box
 * each time the dropdown opens; on resize the host re-renders and
 * recomputes. Right-edge clamp keeps the menu on-screen on phones.
 *
 * Closes on:
 *   - outside click
 *   - Escape key
 *   - any menu item click (handled by the click handlers themselves)
 */

const MENU_WIDTH = 280
const EDGE_PADDING = 12

export default function IdentityDropdown({
  triggerRect,
  triggerRef,           // ref to the trigger button, so a click on it
                        // is recognized as the toggle (not "outside")
  user,
  walletStatus,         // { connected, kind, alias, sessionOnly }
  onConnectWallet,
  onDisconnectWallet,
  onStarterWallet,
  onSignIn,             // only used on the signed-out branch
  onSignOut,
  account,              // { local, backedUp } — see the backup section below
  nudges,               // { signer, wallet }: the nudge bar's lines (see below)
  onWhy,                // (kind) => the bar's "Why?" window
  onBackup,
  onEditProfile,       // Edit Profile (Reed, 2026-12-12), any signed-in member
  onClose,
}) {
  const menuRef = useRef(null)
  // A created account's sign-out is two presses: the first says what
  // signing out costs, the second does it.
  const [confirmOut, setConfirmOut] = useState(false)
  // Disconnecting the starter wallet is two presses too: the first says what
  // happens to it (Reed, 2026-11-29: one press, and it was simply gone).
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const localAccount = !!account?.local
  const backedUp = !!account?.backedUp
  const profile = user?.profile
  const npub = user?.npub || ''
  const displayName = profile?.displayName || profile?.name || 'Anonymous'
  const truncatedNpub = npub
    ? `${npub.slice(0, 10)}…${npub.slice(-6)}`
    : ''
  // A signed-out visitor reaches this menu only by connecting a wallet
  // without a Nostr account. There is no identity to head the menu with
  // and nothing to sign out of, so the pill and the sign-out button are
  // replaced rather than emptied.
  const signedOut = !user

  // In-flight boosts. submitBoost fires-and-forgets; the modal closes
  // immediately and these entries appear here while payAllLegs is
  // running, then disappear when settled. We deliberately don't keep
  // a history of completed boosts — same opacity as Podcasting 2.0
  // boostagrams, where a sender never sees per-leg outcomes either.
  const [pending, setPending] = useState(() => getInFlight())
  useEffect(() => onInFlightChange(setPending), [])

  // Close on outside click + Escape.
  useEffect(() => {
    function onDocClick(e) {
      if (!menuRef.current) return
      if (menuRef.current.contains(e.target)) return
      // Click on the trigger itself is the toggle path — let the
      // trigger's onClick run and flip `open` to false. Without this
      // guard, mousedown closes here, then the trigger's onClick reads
      // the freshly-closed state and re-opens it.
      if (triggerRef?.current?.contains(e.target)) return
      onClose()
    }
    function onKey(e) { if (e.key === 'Escape') onClose() }
    // Use mousedown so the close fires before any inner click handler
    // re-opens the dropdown (e.g. clicking the trigger again).
    document.addEventListener('mousedown', onDocClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose, triggerRef])

  // Compute position. Anchor below the trigger, right-aligned. Clamp to
  // the viewport with edge padding so the menu never clips on mobile.
  const position = computePosition(triggerRect)

  return createPortal(
    <div className="lb-w"><div
      ref={menuRef}
      role="menu"
      aria-label="Account menu"
      className="fixed z-[120] bg-[var(--modal-bg,#f4fafd)] border border-[var(--modal-line,#b9d4e6)] rounded-lg shadow-[0_24px_60px_-12px_rgba(11,58,82,0.28),0_0_0_1px_rgba(11,58,82,0.06)] text-sm text-[var(--ink,#0f2733)] overflow-hidden"
      style={{
        top: `${position.top}px`,
        left: `${position.left}px`,
        width: `${MENU_WIDTH}px`,
      }}
    >
      {/* User pill */}
      {signedOut ? (
        <div className="px-4 py-3 border-b border-[var(--modal-line,#b9d4e6)]">
          <p className="font-semibold text-[var(--ink,#0f2733)]">Not logged in</p>
          {/* ⚠️ THIS SAID "none of them post to Nostr" AND PHASE 2 MADE THAT
              FALSE. A signed-out boost with the Private Boost box left
              unchecked is published by OnlyBoosts under the bot identity —
              that is the whole point, since an anonymous booster still counts
              in the feeds and the totals. The old line told a visitor their
              boost left no public record, which is the one claim about their
              own data they must not be misled on. */}
          <p className="text-[11px] text-[var(--muted,#5a7488)] leading-snug mt-0.5">
            Boosts you send carry no account. OnlyBoosts posts them for you
            unless you mark one private.
          </p>
        </div>
      ) : (
        /* The pill links to the member's own page (Reed's ask, 2026-09-06):
           their boosts, and since 2026-09-08 their favorites, live there. A
           member with no boosts has no page (docs/favorites.md); the link
           then lands on the 404, which is the honest answer rather than a
           dead pill. */
        <a
          href={npub ? `/booster/${encodeURIComponent(npub)}` : undefined}
          role="menuitem"
          onClick={() => onClose()}
          title="Your boosts and favorites"
          className="flex items-center gap-3 px-4 py-3 border-b border-[var(--modal-line,#b9d4e6)] no-underline hover:bg-[var(--modal-inset,#e6f1f9)] transition-colors"
        >
          <AvatarPill profile={profile} npub={npub} size={36} />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-[var(--ink,#0f2733)] truncate">{displayName}</p>
            <p className="text-[11px] text-[var(--muted,#5a7488)] font-mono truncate">{truncatedNpub}</p>
          </div>
          <span className="text-[var(--muted,#5a7488)] text-xs" aria-hidden="true">›</span>
        </a>
      )}
      {!signedOut && onEditProfile && (
        <button
          type="button"
          role="menuitem"
          onClick={() => { onClose(); onEditProfile() }}
          className="w-full flex items-center gap-2 px-4 py-2.5 border-b border-[var(--modal-line,#b9d4e6)] bg-transparent text-xs font-medium text-[var(--ink,#0f2733)] hover:bg-[var(--modal-inset,#e6f1f9)] transition-colors text-left"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M16.86 3.49a2.1 2.1 0 0 1 2.97 2.97L8.5 17.8 4 19l1.2-4.5L16.86 3.49Z" /></svg>
          Edit profile
        </button>
      )}

      {/* ⚠️ THE NUDGE BAR'S LINES STAY HERE FOR GOOD (Reed, 2026-12-12): the
          bar can be put off with "Not now", but whoever is ready to move
          finds the line and its "Why?" in the menu at any moment. Both in
          one band under Edit profile, the key line first and the wallet
          line under it (Reed, the same day: "stacked up where you have the
          nsec warning"), each its own sentence with its own "Why?". Same
          words as the bar, same window. */}
      {!signedOut && (nudges?.signer || nudges?.wallet) && (
        <div className="px-4 py-2.5 border-b border-[var(--modal-line,#b9d4e6)] bg-[var(--brand-tint,rgba(0,175,240,0.12))] flex flex-col gap-2">
          {nudges.signer && (
            <p className="m-0 text-xs leading-snug text-[var(--ink,#0f2733)]">
              {nudges.signer}{' '}
              <WhyLink onClick={() => { onClose(); onWhy?.('signer') }} />
            </p>
          )}
          {nudges.wallet && (
            <p className="m-0 text-xs leading-snug text-[var(--ink,#0f2733)]">
              {nudges.wallet}{' '}
              <WhyLink onClick={() => { onClose(); onWhy?.('wallet') }} />
            </p>
          )}
        </div>
      )}

      {/* ⚠️ A CREATED ACCOUNT'S BACKUP LIVES HERE (2026-11-28,
          docs/onboarding.md). The account exists only in this browser until
          its owner takes a backup, so the menu says which state it is in
          and offers the step, in the onboarding's own words. A Nostr login
          (extension, signer app) has nothing to back up here and shows
          nothing. */}
      {localAccount && (
        <div className="px-4 py-3 border-b border-[var(--modal-line,#b9d4e6)] space-y-2">
          <p className="text-[11px] text-[var(--muted,#5a7488)] uppercase tracking-wide">Nostr Key Backup</p>
          {backedUp ? (
            <p className="text-xs text-[var(--ink,#0f2733)]">
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--ok,#0b7a4b)] mr-1.5 align-middle" />
              Backup saved
            </p>
          ) : (
            <p className="text-xs text-[var(--warn,#b45309)] leading-snug">
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--warn,#b45309)] mr-1.5 align-middle" />
              Not backed up. If this browser&rsquo;s data is cleared, the account is lost with its key.
            </p>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => { onClose(); onBackup?.() }}
            className={backedUp
              ? 'w-full px-3 py-2 rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-transparent text-xs font-medium text-[var(--ink,#0f2733)] hover:bg-[var(--modal-inset,#e6f1f9)] transition-colors'
              : 'w-full px-3 py-2 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] text-xs font-medium text-white transition-colors'}
          >
            {backedUp ? 'Back up again or show my key' : 'Back up your Nostr key'}
          </button>
        </div>
      )}

      {/* Wallet section */}
      <div className="px-4 py-3 border-b border-[var(--modal-line,#b9d4e6)] space-y-2">
        <p className="text-[11px] text-[var(--muted,#5a7488)] uppercase tracking-wide">⚡ Lightning Wallet</p>
        {/* `remembered` = a browser extension this user already enabled here,
            still installed, not yet engaged this page load (we no longer prod
            it before the user asks — see wallet.prewarm). It engages on the
            first boost tap, so present it as connected rather than making the
            user re-connect something they never disconnected. */}
        {walletStatus.connected || walletStatus.remembered ? (
          <>
            <p className="text-xs text-[var(--ink,#0f2733)] truncate">
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--ok,#0b7a4b)] mr-1.5 align-middle" />
              {walletKindLabel(walletStatus)}
            </p>
            {/* The starter wallet (docs/onboarding.md): its window holds
                adding sats, moving them out and the 12 words. At 35,000 sats
                the line says it is time to move them (Reed's number). */}
            {isStarterKind(walletStatus) && onStarterWallet && (
              <>
                {starterNudge(walletStatus) && (
                  <p className="text-[11px] text-[var(--ink,#0f2733)] leading-snug">
                    That is a lot for a starter wallet. Time to move it to a standalone wallet.
                  </p>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { onClose(); onStarterWallet('manage') }}
                  className="w-full px-3 py-2 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] text-xs font-medium text-white transition-colors"
                >
                  Add or move sats
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { onClose(); onStarterWallet('backup') }}
                  className="w-full px-3 py-2 rounded-lg bg-[var(--modal-inset,#e6f1f9)] hover:bg-[var(--brand-tint,rgba(0,175,240,0.12))] border border-[var(--brand,#00aff0)] text-xs font-semibold text-[var(--brand-dd,#0a6fa8)] transition-colors"
                >
                  Back up starter wallet
                </button>
                {/* The way off the starter wallet, in the menu itself (Reed,
                    2026-11-29: it was only inside the Add or move sats window,
                    and Disconnect alone left him nowhere to go). Connecting
                    there retires the starter wallet and opens the move. */}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { onClose(); onConnectWallet() }}
                  className="w-full px-3 py-2 rounded-lg bg-[var(--modal-inset,#e6f1f9)] hover:bg-[var(--brand-tint,rgba(0,175,240,0.12))] border border-[var(--brand,#00aff0)] text-xs font-semibold text-[var(--brand-dd,#0a6fa8)] transition-colors"
                >
                  Switch to a standalone wallet
                </button>
              </>
            )}
            {/* Said once, here, where the user can act on it. A saved
                connection is encrypted to the user's own Nostr key, so
                without an account there is nothing to encrypt to and the
                honest answer is a wallet that lasts one tab.
                ⚠️ A session wallet can outlive the sign-in that follows it
                — signing in does not retroactively save a URI we no longer
                hold — so the second string is not a copy of the first with
                the sign-in cut off; it names a different next step. */}
            {walletStatus.sessionOnly && (
              <p className="text-[11px] text-[var(--warn,#b45309)] leading-snug">
                {signedOut
                  ? 'This tab only — log in to save it.'
                  : 'This tab only — reconnect now to save it to your account.'}
              </p>
            )}
            {/* The route out of session-only for a user who has since
                signed in. It re-opens the connect modal rather than
                promising a one-click save: the URI itself was never kept
                — only the live client was — so saving it means pasting
                it again, and a button that said otherwise would fail
                silently. */}
            {walletStatus.sessionOnly && !signedOut && (
              <button
                type="button"
                role="menuitem"
                onClick={() => { onClose(); onConnectWallet() }}
                className="w-full px-3 py-2 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] text-xs font-medium text-white transition-colors"
              >
                Reconnect to save it
              </button>
            )}
            {confirmDisconnect && isStarterKind(walletStatus) ? (
              <div className="space-y-2">
                <p className="text-[11px] text-[var(--ink,#0f2733)] leading-snug">
                  The starter wallet stops paying for boosts. Its sats stay in it, saved on Nostr, and Connect
                  Wallet can reopen it.
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setConfirmDisconnect(false); onClose(); onDisconnectWallet() }}
                    className="flex-1 px-3 py-2 rounded-lg border border-[var(--danger,#b3261e)] bg-transparent text-xs font-medium text-[var(--danger,#b3261e)] hover:bg-[rgba(179,38,30,0.08)] transition-colors"
                  >
                    Disconnect
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => setConfirmDisconnect(false)}
                    className="px-3 py-2 rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-transparent text-xs font-medium text-[var(--ink,#0f2733)] hover:bg-[var(--modal-inset,#e6f1f9)] transition-colors"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { if (isStarterKind(walletStatus)) { setConfirmDisconnect(true); return } onClose(); onDisconnectWallet() }}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-transparent text-xs font-medium text-[var(--ink,#0f2733)] hover:bg-[rgba(179,38,30,0.08)] hover:border-[var(--danger,#b3261e)] hover:text-[var(--danger,#b3261e)] transition-colors"
                >
                  Disconnect wallet
                </button>
                {/* ⚠️ DISCONNECT IS NOT REVOKE (Chad's security review,
                    2026-12-15, M3). It forgets the encrypted copy in this
                    browser; the connection stays valid in the wallet until it
                    is deleted there. Said before the press, NWC only: a
                    browser extension and the starter wallet hold no
                    connection to revoke. */}
                {walletStatus.kind === 'nwc' && (
                  <p className="text-[10px] text-[var(--muted,#5a7488)] leading-snug">
                    This removes it from this browser only. To end it for good, delete the OnlyBoosts connection in your wallet.
                  </p>
                )}
              </>
            )}
          </>
        ) : (
          <>
            <p className="text-xs text-[var(--muted,#5a7488)]">Not connected</p>
            <button
              type="button"
              role="menuitem"
              onClick={() => { onClose(); onConnectWallet() }}
              className="w-full px-3 py-2 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] text-xs font-medium text-white transition-colors"
            >
              Connect Lightning Wallet
            </button>
          </>
        )}
        {/* ⚠️ A RETIRED STARTER WALLET'S SATS ARE NEVER HIDDEN. Whatever it
            held when another wallet took over stays on this line until it is
            moved (docs/onboarding.md, "Replacing It Without It Coming Back"). */}
        {starterLeftover(walletStatus) > 0 && onStarterWallet && (
          <div className="rounded-lg border border-[var(--modal-line,#b9d4e6)] px-3 py-2 space-y-1.5">
            <p className="text-[11px] text-[var(--ink,#0f2733)] leading-snug">
              Your starter wallet still holds {Math.round(starterLeftover(walletStatus)).toLocaleString('en-US')} sats.
            </p>
            <button
              type="button"
              role="menuitem"
              onClick={() => { onClose(); onStarterWallet('move') }}
              className="text-[11px] font-medium text-[var(--brand-dd,#0a6fa8)] underline underline-offset-2 bg-transparent p-0"
            >
              Move them
            </button>
          </div>
        )}
      </div>

      {/* Boosts in progress + recently-settled. Appears while any
          boost is sending and lingers a few seconds after settle so
          the user can register a paid / partial / failed badge before
          the row disappears. We don't track completed boosts beyond
          that window — the casual user has the same opacity
          Podcasting 2.0 ships with: click and trust. */}
      {pending.length > 0 && (
        <div className="px-4 py-3 border-b border-[var(--modal-line,#b9d4e6)] space-y-2">
          <p className="text-[11px] text-[var(--muted,#5a7488)] uppercase tracking-wide">In Progress</p>
          <ul className="space-y-1.5">
            {pending.map((p) => {
              // `kind: 'show'` is set by BoostModal so a site-wide
              // boost reads "Show" here instead of falling through to
              // the "Episode" defensive default. Per-episode boosts
              // don't set the kind and always have a number.
              const epLabel = p.episode?.kind === 'show'
                ? 'Show'
                : p.episode?.number
                  ? `Ep. ${String(p.episode.number).padStart(3, '0')}`
                  : 'Episode'
              return (
                <li key={p.sessionId} className="text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--ink,#0f2733)] truncate">
                      {epLabel} · {p.totalSats.toLocaleString()} sats
                    </span>
                    <BoostStatusBadge status={p.status} />
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {/* Settings. The theme for everyone who can open this menu (a member,
          or a visitor with a wallet connected; a visitor who is neither sees
          only Log in and gets the device's setting); the favorites list's mode for a
          signed-in member. Both are rows in this menu rather than a settings
          page (Reed, 2026-09-06). The theme (Device, Light, Dark since
          2026-12-23, when the nav's own button went) goes through
          window.OBTheme so nav.js keeps ownership of the attribute, the
          storage write and the cross-tab sync; the favorites row goes through window.OBFavorites,
          the site controller nav.js loads on every page, because a mode
          change is a whole-list move on the relays and only a CHOICE may
          flip a list's half. */}
      <SettingsRows signedOut={signedOut} />

      {/* The docs, beside the settings (Reed, 2027-01-02: "put a link to
          the docs there as well as the footer"); the nav bar carries none. */}
      <a
        href="/docs"
        role="menuitem"
        onClick={() => onClose()}
        className="w-full flex items-center gap-2 px-4 py-2.5 border-b border-[var(--modal-line,#b9d4e6)] no-underline text-xs font-medium text-[var(--ink,#0f2733)] hover:bg-[var(--modal-inset,#e6f1f9)] transition-colors"
      >
        <span aria-hidden="true">📖</span>
        Docs
      </a>

      {/* Sign in / sign out. Signed out, this is the way back to an
          identity — the pill that normally offers it was replaced by the
          wallet pill, so the offer moves in here rather than vanishing. */}
      {signedOut ? (
        <div className="px-4 py-3">
          {/* ⚠️ THE SAME CONTROL THE NAV AND THE BOOST MODAL OFFER, in its
              checkout skin, so a visitor who has met it twice already meets it
              a third time rather than something new. It said "Sign in with
              Nostr" in white on `--brand` until 2026-08-21, which is a
              contrast ratio of 2.5:1 — the label only became readable on
              hover, where `--brand-d` takes it to 3.8:1. The checkout skin
              carries its text in `--brand-dd` on white, 5.5:1, and it is a
              shape that was already approved rather than a fourth colour
              decision. See LoginButton's own header for the vocabulary rule. */}
          <LoginButton
            variant="checkout"
            role="menuitem"
            className="w-full"
            onClick={() => { onClose(); onSignIn?.() }}
          />
          <p className="mt-2 text-[11px] text-[var(--muted,#5a7488)] leading-snug">
            Logging in posts your boosts under your own name, and a wallet you
            connect after that is remembered.
          </p>
        </div>
      ) : (
      <div className="px-4 py-3">
        {confirmOut ? (
          <div className="space-y-2">
            <p className={`text-xs leading-snug ${backedUp ? 'text-[var(--ink,#0f2733)]' : 'text-[var(--danger,#b3261e)]'}`}>
              {backedUp
                ? 'Signing out removes your Nostr key from this browser. You will need your backup to log back in.'
                : 'Your Nostr key has no backup. Signing out removes it from this browser for good, and the account with it.'}
            </p>
            <div className="flex gap-2">
              {!backedUp && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { onClose(); onBackup?.() }}
                  className="flex-1 px-3 py-2 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] text-xs font-medium text-white transition-colors"
                >
                  Back up first
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() => { onClose(); onSignOut() }}
                className="flex-1 px-3 py-2 rounded-lg border border-[var(--danger,#b3261e)] bg-transparent text-xs font-medium text-[var(--danger,#b3261e)] hover:bg-[rgba(179,38,30,0.08)] transition-colors"
              >
                {backedUp ? 'Sign out' : 'Sign out anyway'}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => setConfirmOut(false)}
                className="px-3 py-2 rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-transparent text-xs font-medium text-[var(--ink,#0f2733)] hover:bg-[var(--modal-inset,#e6f1f9)] transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
        <button
          type="button"
          role="menuitem"
          onClick={() => { if (localAccount) { setConfirmOut(true); return } onClose(); onSignOut() }}
          className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-transparent text-xs font-medium text-[var(--ink,#0f2733)] hover:bg-[rgba(179,38,30,0.08)] hover:border-[var(--danger,#b3261e)] hover:text-[var(--danger,#b3261e)] transition-colors"
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M15.75 9V5.25A2.25 2.25 0 0 0 13.5 3h-6a2.25 2.25 0 0 0-2.25 2.25v13.5A2.25 2.25 0 0 0 7.5 21h6a2.25 2.25 0 0 0 2.25-2.25V15" />
            <path d="M12 9l-3 3 3 3" />
            <path d="M9 12h12.75" />
          </svg>
          Sign out
        </button>
        )}
      </div>
      )}
    </div></div>,
    document.body,
  )
}

// Surface which wallet backend is active. WebLN connections come from
// a browser extension and rarely report a useful alias, so we use a
// generic "Browser extension" label rather than risk an empty trailing
// "Connected · ". NWC almost always has an alias when the wallet
// implements get_info; if not, fall through to a plain "Connected".
// The theme's three answers (2026-12-23): Device follows the phone's or
// computer's own light or dark setting and is the default; Light and Dark are a
// choice kept in this browser. nav.js owns them (window.OBTheme), on every page.
const THEME_CHOICES = [['device', 'Device'], ['light', 'Light'], ['dark', 'Dark']]
function themeChoiceNow() {
  try {
    const c = window.OBTheme?.choice?.()
    if (c === 'device' || c === 'light' || c === 'dark') return c
    const t = window.localStorage.getItem('ob-theme')
    return t === 'dark' || t === 'light' ? t : 'device'
  } catch { return 'device' }
}

function SettingsRows({ signedOut }) {
  const [theme, setTheme] = useState(() => (typeof window === 'undefined' ? 'device' : themeChoiceNow()))
  // { mode: 'public'|'private'|null, source } from the site controller, or
  // null while loading / when the controller is not on this page.
  const [fav, setFav] = useState(null)
  const [favBusy, setFavBusy] = useState(false)
  // The side being saved, shown at once (Adam's test, 2026-12-09: the switch
  // sat unchanged for about ten seconds and then flipped). NOT optimistic:
  // the filled side stays the list's real state until the save lands, since
  // showing Private before the encrypted list is out would tell the member
  // their list is hidden while anyone can still read it. `favSlow` changes
  // the caption after a few seconds, so a wait that cannot be hurried does
  // not read as hung.
  const [favPending, setFavPending] = useState(null)
  const [favSlow, setFavSlow] = useState(false)
  const api = typeof window !== 'undefined' ? window.OBFavorites : null

  useEffect(() => {
    if (signedOut || !api) return
    let live = true
    api.getMode().then((m) => { if (live) setFav(m) }).catch(() => { if (live) setFav({ mode: null, source: 'unknown' }) })
    return () => { live = false }
  }, [signedOut, api])

  function pickTheme(choice) {
    if (window.OBTheme?.set) window.OBTheme.set(choice)
    else {
      // No nav.js on this page: do what it would, minus the device listener.
      try {
        if (choice === 'device') window.localStorage.removeItem('ob-theme')
        else window.localStorage.setItem('ob-theme', choice)
      } catch {}
      const dark = choice === 'dark' || (choice === 'device' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches)
      if (dark) document.documentElement.setAttribute('data-theme', 'dark')
      else document.documentElement.removeAttribute('data-theme')
    }
    setTheme(themeChoiceNow())
  }

  async function pickMode(mode) {
    if (!api || favBusy || fav?.mode === mode) return
    setFavBusy(true)
    setFavPending(mode)
    setFavSlow(false)
    const slowTimer = setTimeout(() => setFavSlow(true), 4000)
    try {
      const r = await api.setMode(mode)
      if (r?.status === 'published' || r?.status === 'unchanged') setFav({ mode, source: 'setting' })
    } finally {
      clearTimeout(slowTimer)
      setFavPending(null)
      setFavSlow(false)
      setFavBusy(false)
    }
  }

  const seg = (mode, label) => (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={fav?.mode === mode}
      disabled={favBusy || !api}
      onClick={() => pickMode(mode)}
      className={
        'flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium transition-colors ' +
        (fav?.mode === mode
          ? 'bg-[var(--brand-dd,#0a6fa8)] text-white'
          : favPending === mode
            ? 'bg-[var(--modal-inset,#e6f1f9)] text-[var(--brand-dd,#0a6fa8)]'
            : 'bg-transparent text-[var(--ink,#0f2733)] hover:bg-[var(--modal-inset,#e6f1f9)]')
      }
    >
      {favPending === mode && (
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--brand-dd,#0a6fa8)] animate-pulse" aria-hidden="true" />
      )}
      {label}
    </button>
  )

  return (
    <div className="px-4 py-3 border-b border-[var(--modal-line,#b9d4e6)] space-y-2">
      <p className="text-[11px] text-[var(--muted,#5a7488)] uppercase tracking-wide">Settings</p>
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-[var(--ink,#0f2733)]">Theme</span>
        <div className="inline-flex w-[168px] rounded-lg border border-[var(--modal-line,#b9d4e6)] p-0.5" role="group" aria-label="Theme">
          {THEME_CHOICES.map(([choice, label]) => (
            <button
              key={choice}
              type="button"
              role="menuitemradio"
              aria-checked={theme === choice}
              onClick={() => pickTheme(choice)}
              className={
                'flex-1 inline-flex items-center justify-center px-2 py-1 rounded-md text-[11px] font-medium transition-colors ' +
                (theme === choice
                  ? 'bg-[var(--brand-dd,#0a6fa8)] text-white'
                  : 'bg-transparent text-[var(--ink,#0f2733)] hover:bg-[var(--modal-inset,#e6f1f9)]')
              }
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {!signedOut && api && (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-[var(--ink,#0f2733)]">Follows and Favorites</span>
            <div
              className="inline-flex w-[132px] rounded-lg border border-[var(--modal-line,#b9d4e6)] p-0.5"
              aria-busy={favBusy}
            >
              {seg('public', 'Public')}
              {seg('private', 'Private')}
            </div>
          </div>
          <p className="text-[11px] text-[var(--muted,#5a7488)] leading-snug" aria-live="polite">
            {favPending
              ? (favSlow
                  ? 'Still saving. This can take up to ten seconds.'
                  : favPending === 'private' ? 'Making your list private…' : 'Making your list public…')
              : fav === null
              ? 'Checking…'
              : fav.mode === 'private'
                ? 'Encrypted so only you can read the list.'
                : fav.mode === 'public'
                  ? 'Anyone can see what you follow and favorite, in any app that reads them.'
                  : fav.source === 'ambiguous'
                    ? 'Your list is in both states at once; pick one to settle it.'
                    : 'Not chosen yet. You will be asked at your first favorite.'}
          </p>
          {/* OPML (2026-11-07): the import panel and the export, both the
              site controller's; an older controller without them shows nothing. */}
          {typeof api.importOpml === 'function' && (
            <div className="flex items-center justify-between gap-3 pt-1">
              <span className="text-xs text-[var(--ink,#0f2733)]">Podcast list (OPML)</span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => api.importOpml()}
                  className="px-2 py-1 rounded-md text-[11px] font-medium border border-[var(--modal-line,#b9d4e6)] text-[var(--ink,#0f2733)] hover:bg-[var(--modal-inset,#e6f1f9)]"
                >
                  Import
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => api.exportOpml()}
                  className="px-2 py-1 rounded-md text-[11px] font-medium border border-[var(--modal-line,#b9d4e6)] text-[var(--ink,#0f2733)] hover:bg-[var(--modal-inset,#e6f1f9)]"
                >
                  Export
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function isStarterKind(status) {
  return (status.kind || (status.remembered ? status.rememberedKind : null)) === 'spark'
}
function starterNudge(status) {
  return shouldNudge(Number(status.balance))
}
function starterLeftover(status) {
  const n = Number(status?.starter?.leftover)
  return Number.isFinite(n) ? n : 0
}

function walletKindLabel(status) {
  const alias = sanitizeAlias(status.alias)
  // A remembered-but-not-yet-engaged wallet has no live `kind` (nothing is
  // active) — fall back to what we remember it was.
  const kind = status.kind || (status.remembered ? status.rememberedKind : null)
  if (kind === 'spark') {
    return Number.isFinite(status.balance) ? `Starter wallet · ${Math.round(status.balance).toLocaleString('en-US')} sats` : 'Starter wallet'
  }
  if (kind === 'webln') {
    return alias ? `Browser extension · ${alias}` : 'Browser extension'
  }
  if (alias) return `Connected · ${alias}`
  return 'Connected'
}

// Strip Unicode bidi-override and isolate marks before rendering an
// alias the wallet sent us. React already escapes HTML, but bidi
// controls can flip the visible character order — a hostile or
// misconfigured wallet could ship `"‮…"` and reorder the entire
// dropdown line. The wallet is technically inside our trust boundary
// (NWC URI was user-pasted; WebLN extension was user-installed) but
// the cost of cleaning is one regex and the failure mode is real.
//
// Range covers U+202A..U+202E (LRE/RLE/PDF/LRO/RLO) and U+2066..U+2069
// (LRI/RLI/FSI/PDI). Escaped via \u so the source stays grep-friendly.
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g
function sanitizeAlias(s) {
  if (typeof s !== 'string' || !s) return ''
  return s.replace(BIDI_CONTROLS, '')
}

function BoostStatusBadge({ status }) {
  // Known statuses get a distinct color + label so a glance at the
  // dropdown tells the user the outcome without reading. The pulsing
  // orange dot is reserved for the active state to match the banner
  // above.
  if (status === 'in-flight') {
    return (
      <span className="text-[var(--brand-d,#068ace)] text-[10px] flex-shrink-0 inline-flex items-center gap-1">
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--brand,#00aff0)] animate-pulse" aria-hidden="true" />
        Sending…
      </span>
    )
  }
  if (status === 'paid') {
    return (
      <span className="text-[var(--ok,#0b7a4b)] text-[10px] flex-shrink-0 inline-flex items-center gap-1">
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 8.5l3.5 3.5L13 5" />
        </svg>
        Paid
      </span>
    )
  }
  if (status === 'partial') {
    return (
      <span className="text-[var(--warn,#b45309)] text-[10px] flex-shrink-0 inline-flex items-center gap-1">
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--warn,#b45309)]" aria-hidden="true" />
        Partial
      </span>
    )
  }
  if (status === 'failed') {
    return (
      <span className="text-[var(--danger,#b3261e)] text-[10px] flex-shrink-0 inline-flex items-center gap-1">
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--danger,#b3261e)]" aria-hidden="true" />
        Failed
      </span>
    )
  }
  // Unknown / future status — render nothing rather than fall through
  // to a misleading "Sending…" label that would lie about the entry's
  // real state.
  return null
}

function computePosition(triggerRect) {
  if (!triggerRect) return { top: 0, left: 0 }
  const top = triggerRect.bottom + 8
  // Right-align with the trigger, but clamp to viewport.
  let left = triggerRect.right - MENU_WIDTH
  const maxLeft = window.innerWidth - MENU_WIDTH - EDGE_PADDING
  if (left > maxLeft) left = maxLeft
  if (left < EDGE_PADDING) left = EDGE_PADDING
  return { top, left }
}
