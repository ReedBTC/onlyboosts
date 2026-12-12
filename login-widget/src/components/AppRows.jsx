/**
 * App-store rows, and the drawer of wallets that connect (docs/onboarding.md,
 * "Signer Apps And Other Apps"). Shared by the onboarding and Connect Wallet,
 * so the wallets Reed wants named are named the same way in both.
 *
 * These hold no inputs, so they are ordinary components: a remount drops no
 * focus (the reason LoginScreen calls its sections as functions does not
 * apply).
 */
import { useState } from 'react'
import { WALLET_GROUPS } from '../lib/nostrApps.js'

export function StoreRow({ app, size = 48 }) {
  return (
    <a href={app.href} target="_blank" rel="noopener noreferrer" className="group flex items-center gap-3 no-underline">
      <img
        src={app.icon}
        alt=""
        width={size}
        height={size}
        decoding="async"
        className="block shrink-0 rounded-[22%] border border-[var(--modal-line,#b9d4e6)]"
        style={{ width: size, height: size }}
      />
      <span className="flex-1 min-w-0">
        <span className="block text-[15px] font-semibold leading-tight text-[var(--ink,#0f2733)]">{app.name}</span>
        <span className="block text-xs text-[var(--muted,#5a7488)] mt-0.5">{app.kind}</span>
        {app.note && <span className="block text-xs text-[var(--muted,#5a7488)] leading-snug mt-1">{app.note}</span>}
      </span>
      <span className="shrink-0 rounded-full bg-[var(--brand-tint,rgba(0,175,240,0.12))] group-hover:bg-[var(--brand-dd,#0a6fa8)] text-[var(--brand-dd,#0a6fa8)] group-hover:text-white text-xs font-bold uppercase tracking-wide px-3.5 py-1.5 transition-colors">
        {app.action}
      </span>
    </a>
  )
}

export function StoreList({ apps, size = 48 }) {
  return (
    <ul className="list-none m-0 p-0">
      {apps.map((a, i) => (
        <li key={a.href} className={i ? 'py-3 border-t border-[var(--modal-line,#b9d4e6)]' : 'py-3'}>
          <StoreRow app={a} size={size} />
        </li>
      ))}
    </ul>
  )
}

/**
 * "Wallets you can connect": a full-width row with a strip of their icons,
 * opening onto the two lists. Reed, 2026-11-29: the first version was a small
 * text link, too easy to miss for a list he wants seen.
 */
export function WalletsDrawer({ defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen)
  const strip = WALLET_GROUPS.flatMap((g) => g.apps).slice(0, 4)
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-2 py-2.5 px-3 rounded-lg bg-transparent border border-[var(--modal-line,#b9d4e6)] text-sm text-[var(--ink,#0f2733)] hover:bg-[var(--modal-inset,#e6f1f9)] transition-colors"
      >
        <span>Wallets you can connect</span>
        <span className="flex items-center gap-1.5">
          {strip.map((a) => (
            <img key={a.href} src={a.icon} alt="" width={20} height={20} className="block rounded-[22%] border border-[var(--modal-line,#b9d4e6)]" style={{ width: 20, height: 20 }} />
          ))}
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`shrink-0 ml-1 transition-transform ${open ? 'rotate-180' : ''}`}><path d="M6 9l6 6 6-6" /></svg>
        </span>
      </button>
      {open && (
        <div className="space-y-2">
          <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed">
            Each gives you a connection string: find Nostr Wallet Connect (or NWC) in the wallet, create a connection, and paste it here.
          </p>
          <WalletGroups />
        </div>
      )}
    </div>
  )
}

/**
 * The wallets, in Reed's two groups and order (lib/nostrApps.js,
 * WALLET_GROUPS): the onboarding's drawer, Connect Wallet's and the nudge
 * bar's "Show me how" all draw this one list.
 */
export function WalletGroups() {
  return (
    <div className="space-y-2">
      {WALLET_GROUPS.map((g) => (
        <div key={g.title} className="space-y-1">
          <p className="text-xs font-semibold text-[var(--ink,#0f2733)] pt-1 m-0">{g.title}</p>
          {g.note && <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed m-0">{g.note}</p>}
          <StoreList apps={g.apps} />
        </div>
      ))}
    </div>
  )
}
