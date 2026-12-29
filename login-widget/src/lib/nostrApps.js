// The Nostr apps the onboarding names (since 2026-11-28, Reed's list and
// order; docs/onboarding.md).
//
// Three lists, each drawn as app-store rows (an icon, the name, what it is,
// a line on what it does, an Open or Get button):
//
// SIGNERS hold the key and log the member in elsewhere without pasting it,
// shown at the backup step and chosen by device: Amber on Android, Clave on
// iPhone (Reed: "lead with Clave, not Primal"; Clave is a TestFlight beta,
// which the copy says), Sidecar on a desktop browser that has it, nos2x as
// the small alternative. On Firefox, Sidecar's own add-on first and nos2x-fox
// after it (Reed, 2026-12-29: it is back on Mozilla's add-on store, 1.22.2,
// after being left out from 2026-12-12). Coaster, the same maker's smaller
// signer for several accounts, comes last on both (Reed, 2026-12-29: "add it
// as an option").
//
// FAVORITES APPS share the member's favorites list with OnlyBoosts, the PC 2.0
// Favorites list (kind 10333, docs/favorites.md): Boost Me Bitch, and on
// Android Boost Me Buddy beside it, the same player as an Android app on
// Zapstore. The last step sets them apart because that is how Reed uses the
// site (favorite here, play there). It names the spec, not a "companion"
// (Reed, 2026-11-28: the label was his own and not agreed with Chad), so any
// app that implements the list could join.
//
// MORE_APPS are the other apps that log in with Nostr, in Reed's order.
//
// Each icon is a 168px square in /assets/apps/, taken on 2026-11-28 from the
// app's own site or source repository and flattened onto its own ground (a
// mark with no ground of its own, nos2x and nos2x-fox, sits on white); CSS
// rounds the corners. `kind` says what it is, and `action` is the button
// word: Open for a website, Get for anything installed.
//
/** 'android' | 'ios' | 'firefox' | 'chromium' | 'safari' | 'other' */
export function detectPlatform(nav = (typeof navigator !== 'undefined' ? navigator : null)) {
  const ua = String(nav?.userAgent || '')
  if (/Android/i.test(ua)) return 'android'
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios'
  // iPadOS reports a Mac; touch is the tell.
  if (/Macintosh/i.test(ua) && Number(nav?.maxTouchPoints) > 1) return 'ios'
  if (/Firefox\//i.test(ua)) return 'firefox'
  if (/Chrome\/|Chromium\/|Edg\/|Brave/i.test(ua)) return 'chromium'
  if (/Safari\//i.test(ua)) return 'safari'
  return 'other'
}

/**
 * Clave's own link for a Nostr Connect request (2026-12-10, Reed's iPhone
 * test: "Open in Signer App" opened Primal, never Clave). iOS hands a custom
 * scheme like nostrconnect:// to ONE app it picks, with no chooser, and
 * Primal claims that scheme. Clave answers a Universal Link instead,
 * https://clave.casa/connect/?uri=<the nostrconnect URI>, which its
 * apple-app-site-association file lists "to replace the Primal-squatted
 * scheme" (read 2026-12-10, and Shared/DeeplinkRouter.swift in DocNR/clave
 * at 230229a). Without Clave installed the same address is Clave's web page.
 */
export function claveConnectLink(nostrconnectUri) {
  const u = String(nostrconnectUri || '')
  if (!u.startsWith('nostrconnect://')) return null
  return `https://clave.casa/connect/?uri=${encodeURIComponent(u)}`
}

const icon = (file) => `/assets/apps/${file}`

const AMBER = { name: 'Amber', href: 'https://zapstore.dev/apps/com.greenart7c3.nostrsigner', icon: icon('amber.png'), kind: 'Android app on Zapstore', action: 'Get' }
const ZAPSTORE = { name: 'Zapstore', href: 'https://zapstore.dev/download', icon: icon('zapstore.png'), kind: 'Android app store', action: 'Get', note: 'Amber installs from it; get it first if you do not have it.' }
const CLAVE = { name: 'Clave', href: 'https://clave.casa', icon: icon('clave.png'), kind: 'iPhone app, in beta on TestFlight', action: 'Get' }
const PRIMAL_SIGNER = { name: 'Primal', href: 'https://primal.net/downloads', icon: icon('primal.png'), kind: 'iPhone and Android app', action: 'Get', note: 'A Nostr social app that also approves logins.' }
const SIDECAR_CHROME = { name: 'Sidecar', href: 'https://chromewebstore.google.com/detail/sidecar-a-classy-nostr-si/moimlikilhheabdafocpmneehpblhiln', icon: icon('sidecar.png'), kind: 'Extension for Chrome, Brave and Edge', action: 'Get' }
const NOS2X = { name: 'nos2x', href: 'https://chromewebstore.google.com/detail/nos2x/kpgefcfmnafjgpblomihpgmejjdanjjp', icon: icon('nos2x.png'), kind: 'Extension for Chrome, Brave and Edge', action: 'Get', note: 'A minimal signer.' }
const SIDECAR_FIREFOX = { name: 'Sidecar', href: 'https://addons.mozilla.org/firefox/addon/sidecar-a-classy-nostr-signer/', icon: icon('sidecar.png'), kind: 'Firefox add-on', action: 'Get' }
const COASTER_CHROME = { name: 'Coaster', href: 'https://chromewebstore.google.com/detail/coaster-a-simple-nostr-si/lbfaanmaamnfiialikhbaibimefjcbae', icon: icon('coaster.png'), kind: 'Extension for Chrome, Brave and Edge', action: 'Get', note: 'A simple signer for more than one account.' }
const COASTER_FIREFOX = { name: 'Coaster', href: 'https://addons.mozilla.org/firefox/addon/coaster-nostr-signer/', icon: icon('coaster.png'), kind: 'Firefox add-on', action: 'Get', note: 'A simple signer for more than one account.' }
const NOS2X_FOX = { name: 'nos2x-fox', href: 'https://addons.mozilla.org/firefox/addon/nos2x-fox/', icon: icon('nos2x-fox.png'), kind: 'Firefox add-on', action: 'Get', note: 'A minimal signer.' }

/** Signer apps for this device, best first. */
export function signersFor(platform) {
  switch (platform) {
    case 'android': return [AMBER, ZAPSTORE]
    case 'ios': return [CLAVE, PRIMAL_SIGNER]
    case 'firefox': return [SIDECAR_FIREFOX, NOS2X_FOX, COASTER_FIREFOX]
    case 'chromium': return [SIDECAR_CHROME, NOS2X, COASTER_CHROME]
    // Desktop Safari has neither extension; name the browsers that do.
    case 'safari': return [SIDECAR_CHROME, NOS2X_FOX]
    default: return [SIDECAR_CHROME, NOS2X_FOX, AMBER, CLAVE]
  }
}

const BOOST_ME_BITCH = {
  name: 'Boost Me Bitch', href: 'https://www.boostmebitch.com', icon: icon('boostmebitch.png'),
  kind: 'Website', action: 'Open',
}
// Package com.boostmebuddy. Only Buddy is on Zapstore; the Boost Me Bitch APK
// ships from GitHub releases alone (BMB's docs/android.md).
const BOOST_ME_BUDDY = {
  name: 'Boost Me Buddy', href: 'https://zapstore.dev/apps/com.boostmebuddy', icon: icon('boostmebuddy.png'),
  kind: 'Android app on Zapstore', action: 'Get', note: 'The same player, as an Android app.',
}

/** The PC 2.0 Favorites apps for this device: Boost Me Buddy is offered on Android only (Reed, 2026-11-28). */
export function favoritesAppsFor(platform) {
  return platform === 'android' ? [BOOST_ME_BITCH, BOOST_ME_BUDDY] : [BOOST_ME_BITCH]
}

/** What those apps do with this account, one line each. */
export const FAVORITES_APP_POINTS = [
  'Your OnlyBoosts favorites are already there.',
  'Plays podcasts and music, and boosts as you listen.',
  'Boosts you send there show on OnlyBoosts too.',
]

/** The other apps that log in with Nostr. Order is Reed's. */
export const MORE_APPS = [
  { name: 'V4V Music', href: 'https://v4vmusic.com', icon: icon('v4vmusic.png'), kind: 'Website', action: 'Open', note: 'Music from independent artists, paid value-for-value. Log in with Nostr.' },
  { name: 'Fountain', href: 'https://fountain.fm', icon: icon('fountain.png'), kind: 'iPhone and Android app', action: 'Get', note: 'A podcast and music app. Connect this account in its Nostr settings by importing your key.' },
  { name: 'Primal', href: 'https://primal.net', icon: icon('primal.png'), kind: 'iPhone, Android and web', action: 'Open', note: 'A Nostr social app: follow people, post, and see their boosts.' },
]

// Wallets that hand out a Nostr Wallet Connect string, for the onboarding's
// wallet step, Connect Wallet and the nudge bar (Reed, 2026-11-28; he named
// Alby Hub, Alby Go, Minibits and Primal). Split by the one thing that decides
// a boost: whether the wallet can pay a split addressed to a node (keysend).
// On the top 40 podcasts 58% of a boost by sats goes to node addresses
// (measured 2026-11-28).
//
// ⚠️ THE GROUP NAMES, THEIR LINE AND THE ORDER ARE REED'S (2026-12-12): "Run a
// Node: Most Compatible" replaced "Pays Every Split", which he said is not
// true, and "No Node Solutions: Less Compatible" replaced "Quick to Start",
// in the order Minibits, Cashu.me, Primal, Coinos, Rizful.
//
// Alby Hub keysends (it is a node; Rizful's developer points keysend users
// to it). Rizful does not (its developer, on Nostr). Primal's wallet runs on
// Spark, which cannot; Minibits and Cashu.me are Cashu wallets, whose mints
// pay invoices only. Coinos cannot either (Reed, 2026-12-12). Alby Go is not a wallet: it
// spends from one (Alby Hub) over NWC, so it rides in Alby Hub's line.
export const WALLETS_RUN_A_NODE = [
  { name: 'Alby Hub', href: 'https://albyhub.com', icon: icon('albyhub.png'), kind: 'Your own node, or hosted on Alby Cloud', action: 'Get', note: 'Pays node addresses too. Pair it with Alby Go on your phone.' },
]
export const WALLETS_NO_NODE = [
  { name: 'Minibits', href: 'https://www.minibits.cash', icon: icon('minibits.png'), kind: 'Phone app, Cashu ecash', action: 'Get', note: 'Ecash: a mint holds the sats.' },
  { name: 'Cashu.me', href: 'https://cashu.me', icon: icon('cashu.png'), kind: 'Web app, Cashu ecash', action: 'Open', note: 'Ecash: a mint holds the sats.' },
  { name: 'Primal', href: 'https://primal.net/downloads', icon: icon('primal.png'), kind: 'iPhone and Android app', action: 'Get', note: 'The wallet inside the Primal app.' },
  { name: 'Coinos', href: 'https://coinos.io', icon: icon('coinos.png'), kind: 'Website', action: 'Open', note: 'Custodial: Coinos holds the sats.' },
  { name: 'Rizful', href: 'https://rizful.com', icon: icon('rizful.png'), kind: 'Website', action: 'Open', note: 'A wallet you sign up for on the web.' },
]

/** The two groups as every wallet list draws them: a heading, a line, the rows. */
export const WALLET_GROUPS = [
  { title: 'Run a Node: Most Compatible', note: '', apps: WALLETS_RUN_A_NODE },
  {
    title: 'No Node Solutions: Less Compatible',
    note: 'These will not pay keysend splits (still commonly used by podcasters and musicians), but can connect to other Nostr apps and are available for Lightning payments.',
    apps: WALLETS_NO_NODE,
  },
]
