/*
	Small things the start screen remembers on this phone per pairing (localStorage): a notice said, a card dismissed,
	a menu dot seen. Each is stored as the pairing it was for, so pairing again (another server or vault) starts afresh.
*/

import type { Pairing } from '../native/contract'

/** The flags there are, by their localStorage keys. */
export const PAIRING_FLAGS = {
	/** "Set a screen lock" was said (lock-notice.ts). */
	lockNotice: 'oxidian-companion-lock-notice',
	/** The "Vault not on your phone" card was dismissed (vault-menu.ts). */
	installOffer: 'oxidian-companion-install-offer-dismissed',
	/** The menu's dot for the dismissed install was seen (the menu was opened while it showed). */
	menuDot: 'oxidian-companion-install-menu-dot-seen',
} as const

/** One of the flags. */
export type PairingFlag = keyof typeof PAIRING_FLAGS

/** @description The pairing a flag is remembered by: its server and vault. */
export function pairingKey(pairing: Pairing): string {
	return `${pairing.server}|${pairing.vaultId}`
}

/** @description The pairing a flag was set for on this phone (`pairingKey`); null when never, or without storage. */
export function flagFor(flag: PairingFlag): string | null {
	if (typeof localStorage === 'undefined') return null
	return localStorage.getItem(PAIRING_FLAGS[flag])
}

/** @description Clears a flag: what it was for is due again. */
export function forgetFlag(flag: PairingFlag) {
	if (typeof localStorage === 'undefined') return
	localStorage.removeItem(PAIRING_FLAGS[flag])
}

/** @description Sets a flag for this pairing. */
export function rememberFlag(flag: PairingFlag, pairing: Pairing) {
	if (typeof localStorage === 'undefined') return
	localStorage.setItem(PAIRING_FLAGS[flag], pairingKey(pairing))
}
