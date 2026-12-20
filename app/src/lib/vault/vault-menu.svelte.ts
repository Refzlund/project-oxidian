/*
	The phone's vault on the start screen and in its menu (the decisions are vault-menu.ts's), kept current from the
	app's status and the install's state, with the per-pairing flags the person set (pairing-flags.ts).
*/

import { goto } from '$app/navigation'
import { call, failureText } from '../native'
import { notices } from '../notices.svelte'
import { app } from '../state.svelte'
import { install } from './install/install.svelte'
import { flagFor, pairingKey, rememberFlag } from './pairing-flags'
import { type HomeVault, homeCard, menuDot, menuOffersInstall, menuOffersOpen } from './vault-menu'

/** The start screen's vault card and the menu's vault rows. */
class VaultMenu {
	/**
	 * Bumped when this module sets a flag, so `vault` reads them again; they are read afresh whenever the status
	 * changes too (the browser mock sets them only once it has loaded).
	 */
	private flagsChanged = $state(0)

	/** What is known now, for the decisions. */
	readonly vault = $derived.by<HomeVault>(() => {
		const status = app.status?.vault ?? null
		const pairing = app.status?.pairing ?? null
		const key = pairing ? pairingKey(pairing) : null
		const phase = install.state?.phase ?? 'idle'
		void this.flagsChanged
		return {
			paired: pairing !== null,
			installed: status?.state === 'installed',
			offerable: !status?.link && !(install.state?.serverReady === false && status?.state !== 'ready'),
			underway: phase !== 'idle' && phase !== 'done',
			dismissed: key !== null && flagFor('installOffer') === key,
			dotSeen: key !== null && flagFor('menuDot') === key,
		}
	})

	readonly card = $derived(homeCard(this.vault))
	readonly offersInstall = $derived(menuOffersInstall(this.vault))
	readonly offersOpen = $derived(menuOffersOpen(this.vault))
	readonly dot = $derived(menuDot(this.vault))

	/** @description The card's X: the install is offered from the menu from now on, for this pairing. */
	dismissOffer() {
		const pairing = app.status?.pairing
		if (!pairing) return
		rememberFlag('installOffer', pairing)
		this.flagsChanged++
	}

	/** @description The menu was opened: its dot, if it showed, has been seen. */
	menuOpened() {
		const pairing = app.status?.pairing
		if (!pairing || !this.dot) return
		rememberFlag('menuDot', pairing)
		this.flagsChanged++
	}

	/** @description "Open Obsidian": the install screen first while its guide to Obsidian's first taps wasn't shown. */
	async openObsidian() {
		const status = app.status?.vault
		const phase = install.state?.phase ?? 'idle'
		if (!status?.obsidian || (phase === 'done' && install.state?.guideSeen === false)) return void goto(phase === 'done' ? '/vault/install' : '/vault')
		try {
			await call('openVault', {})
		} catch (error) {
			// REPORT: shown plainly; the vault screen says how to open it by hand.
			console.error('[oxidian-companion] opening Obsidian failed', error)
			notices.show(failureText(error), { tone: 'error' })
		}
	}
}

/** The one start screen's vault card and menu rows. */
export const vaultMenu = new VaultMenu()
