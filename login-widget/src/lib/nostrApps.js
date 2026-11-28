// The Nostr apps the onboarding names (since 2026-11-28, Reed's list and
// order; docs/onboarding.md).
//
// Two lists. SIGNERS hold the key and log the member in elsewhere without
// pasting it, chosen by device: Amber on Android, Clave on iPhone (Reed:
// "lead with Clave, not Primal"; Clave is a TestFlight beta, which the copy
// says), Sidecar on a desktop browser that has it, nos2x as the small
// alternative. ELSEWHERE is where the account is useful next, Boost Me Bitch
// first because the favorites list is shared.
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

/** Where the account goes next. Order is Reed's. */
export const ELSEWHERE = [
  { name: 'Boost Me Bitch', href: 'https://www.boostmebitch.com', note: 'A podcast and music player built on the same favorites list, so yours are already there. Log in with a signer app.' },
  { name: 'V4V Music', href: 'https://v4vmusic.com', note: 'Value-for-value music. Log in with Nostr.' },
  { name: 'Fountain', href: 'https://fountain.fm', note: 'Podcast app. Connect this account in its Nostr settings by importing your key.' },
  { name: 'Primal', href: 'https://primal.net', note: 'A Nostr social app: follow people, post, and see their boosts.' },
]
