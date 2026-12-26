/*
	──────────────────────────────
	   The phone's vault on the start screen and in its menu
	──────────────────────────────
	What the start screen shows about the phone's own vault, and what its menu (☰) offers, decided apart from the screen
	so `vault-menu.test.ts` checks it (vault-menu.svelte.ts keeps it current):
	  • The card "Vault not on your phone" until the person installs or dismisses it (its X: for good, per pairing).
	  • Dismissed, the menu offers "Install your vault" instead, and its button carries a dot until the menu is opened
	    once: seen once is enough.
	  • An install going on keeps its progress card on the start screen: that is status, not a shortcut.
	  • Installed: "Open Obsidian" is in the menu only (the owner: whoever wants it closer adds Obsidian to the home
	    screen); the start screen shows nothing of the vault.
	  • Gone (the person deleted its folder): the card offers the install again, dismissed before or not.
*/

import type { VaultSetup } from '../native/contract'

/** What is known of the phone's vault, for the start screen and the menu. */
export interface HomeVault {
	/** The app is paired. */
	paired: boolean
	/** The vault is installed on this phone. */
	installed: boolean
	/** The vault was on this phone, and its folder is gone or empty now. */
	gone: boolean
	/**
	 * Installing can be offered: no vault folder linked already (but one that is gone), and not a server too old to make the phone's codes
	 * without a join link's code to use instead.
	 */
	offerable: boolean
	/** An install is picked, waiting, running or stopped (its own card says where it is). */
	underway: boolean
	/** The "Vault not on your phone" card was dismissed for this pairing. */
	dismissed: boolean
	/** The menu was opened while its dot showed, for this pairing. */
	dotSeen: boolean
}

/**
 * @description Whether installing can be offered (`HomeVault.offerable`).
 * @param vault - the phone's vault as the app knows it
 * @param serverReady - the server can make this phone's codes; null: not known yet
 */
export function canInstall(vault: Pick<VaultSetup, 'link' | 'gone' | 'state'> | null, serverReady: boolean | null): boolean {
	const elsewhere = Boolean(vault?.link) && !vault?.gone
	return !elsewhere && !(serverReady === false && vault?.state !== 'ready')
}

/** @description The start screen's vault card: the install going on, the offer, or nothing. */
export function homeCard(vault: HomeVault): 'installing' | 'offer' | null {
	if (!vault.paired || vault.installed) return null
	if (vault.underway) return 'installing'
	return vault.offerable && (!vault.dismissed || vault.gone) ? 'offer' : null
}

/** @description Whether the menu offers "Install your vault": the card was dismissed and doesn't show, and it can still be installed. */
export function menuOffersInstall(vault: HomeVault): boolean {
	return vault.paired && !vault.installed && vault.offerable && vault.dismissed && !vault.gone
}

/** @description Whether the menu offers "Open Obsidian": the vault is installed. */
export function menuOffersOpen(vault: HomeVault): boolean {
	return vault.paired && vault.installed
}

/** @description Whether the menu button carries its dot: the menu offers the install, and wasn't opened since. */
export function menuDot(vault: HomeVault): boolean {
	return menuOffersInstall(vault) && !vault.dotSeen
}
