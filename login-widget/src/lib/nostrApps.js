// The Nostr apps the onboarding names (since 2026-11-28, Reed's list and
// order; docs/onboarding.md).
//
// Three lists. SIGNERS hold the key and log the member in elsewhere without
// pasting it, chosen by device: Amber on Android, Clave on iPhone (Reed:
// "lead with Clave, not Primal"; Clave is a TestFlight beta, which the copy
// says), Sidecar on a desktop browser that has it, nos2x as the small
// alternative. The COMPANION is Boost Me Bitch, set apart on the last step
// because it is how Reed uses the site (favorite here, play there; the
// favorites list is shared), with Boost Me Buddy beside it on Android: the
// same player as an Android app, on Zapstore. MORE_APPS are the other apps
// that log in with Nostr, in Reed's order.
//
// The last step draws these as app-store rows, so each carries an icon (a
// 168px square in /assets/apps/, taken from the app's own site on 2026-11-28
// and flattened onto its own ground; the corners are rounded in CSS), what it
// is (`kind`) and the word on its button (`action`: Open for a website, Get
// for something installed).
//
// Every link was opened on 2026-11-28. Amber is no longer on Google Play
// (the listing answered 404); it installs from Zapstore, the Nostr app store
// for Android (Reed's pick), so it links to its Zapstore page, and Zapstore
// itself follows for anyone who has to install that first. Clave's install
// link lives on clave.casa. Re-check a link before changing a line here.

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

const AMBER = { name: 'Amber', href: 'https://zapstore.dev/apps/com.greenart7c3.nostrsigner', note: 'Android signer. Holds your key and approves logins from other apps. Installs from Zapstore.' }
const ZAPSTORE = { name: 'Zapstore', href: 'https://zapstore.dev/download', note: 'The Nostr app store for Android, where Amber comes from. Install it first if you do not have it.' }
const CLAVE = { name: 'Clave', href: 'https://clave.casa', note: 'iPhone signer, in beta on TestFlight. Holds your key and approves logins.' }
const PRIMAL_SIGNER = { name: 'Primal', href: 'https://primal.net/downloads', note: 'A Nostr social app that can also approve logins on other sites.' }
const SIDECAR_CHROME = { name: 'Sidecar', href: 'https://chromewebstore.google.com/detail/sidecar-a-classy-nostr-si/moimlikilhheabdafocpmneehpblhiln', note: 'Browser extension for Chrome, Brave and Edge. Logs you in to Nostr sites with one click.' }
const SIDECAR_FIREFOX = { name: 'Sidecar', href: 'https://addons.mozilla.org/firefox/addon/sidecar-a-classy-nostr-signer/', note: 'Firefox add-on. Logs you in to Nostr sites with one click.' }
const NOS2X = { name: 'nos2x', href: 'https://chromewebstore.google.com/detail/nos2x/kpgefcfmnafjgpblomihpgmejjdanjjp', note: 'A minimal signer extension for Chrome, Brave and Edge.' }
const NOS2X_FOX = { name: 'nos2x-fox', href: 'https://addons.mozilla.org/firefox/addon/nos2x-fox/', note: 'A minimal signer add-on for Firefox.' }

/** Signer apps for this device, best first. */
export function signersFor(platform) {
  switch (platform) {
    case 'android': return [AMBER, ZAPSTORE]
    case 'ios': return [CLAVE, PRIMAL_SIGNER]
    case 'firefox': return [SIDECAR_FIREFOX, NOS2X_FOX]
    case 'chromium': return [SIDECAR_CHROME, NOS2X]
    // Desktop Safari has neither extension; name the browsers that do.
    case 'safari': return [SIDECAR_CHROME, SIDECAR_FIREFOX]
    default: return [SIDECAR_CHROME, SIDECAR_FIREFOX, AMBER, CLAVE]
  }
}

const icon = (file) => `/assets/apps/${file}`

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

/** The companion player for this device: Boost Me Buddy is offered on Android only (Reed, 2026-11-28). */
export function companionsFor(platform) {
  return platform === 'android' ? [BOOST_ME_BITCH, BOOST_ME_BUDDY] : [BOOST_ME_BITCH]
}

/** What the companion does with this account, one line each. */
export const COMPANION_POINTS = [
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
