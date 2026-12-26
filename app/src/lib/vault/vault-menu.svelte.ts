/*
	The phone's vault on the start screen and in its menu (the decisions are vault-menu.ts's), kept current from the
	app's status and the install's state, with the per-pairing flags the person set (pairing-flags.ts).
*/

import { goto } from '$app/navigation'
import { call, failureText } from '../native'
import { notices } from '../notices.svelte'
import { app } from '../state.svelte'
import { install } from './install/install.svelte'
import { flagFor, forgetFlag, pairingKey, rememberFlag } from './pairing-flags'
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
			gone: Boolean(status?.gone),
			offerable: (!status?.link || Boolean(status.gone)) && !(install.state?.serverReady === false && status?.state !== 'ready'),
			underway: phase !== 'idle' && phase !== 'done',
			dismissed: key !== null && flagFor('installOffer') === key,
			dotSeen: key !== null && flagFor('menuDot') === key,
		}
	})

	readonly card = $derived(homeCard(this.vault))
	readonly offersInstall = $derived(menuOffersInstall(this.vault))
	readonly offersOpen = $derived(menuOffersOpen(this.vault))
	readonly dot = $derived(menuDot(this.vault))

	/**
	 * @description The card's X: the install is offered from the menu from now on, for this pairing. A vault that is gone
	 * is forgotten with it, or its card would come back.
	 */
	async dismissOffer() {
		const pairing = app.status?.pairing
		if (!pairing) return
		if (this.vault.gone && !(await this.unlink())) return
		rememberFlag('installOffer', pairing)
		this.flagsChanged++
	}

	/**
	 * @description The app forgets the vault on this phone; its folder stays. The start screen offers the install again.
	 * @returns whether it did
	 */
	async unlink(): Promise<boolean> {
		try {
			app.status = await call('unlinkVault', {})
		} catch (error) {
			// REPORT: said in a notice; the vault stays linked.
			console.error('[oxidian-companion] unlinking the vault on this phone failed', error)
			notices.show(failureText(error), { tone: 'error' })
			return false
		}
		forgetFlag('installOffer')
		forgetFlag('menuDot')
		this.flagsChanged++
		await Promise.all([app.reload(false), install.reload()])
		return true
	}

	/** @description "Open in Obsidian": a note, by its path in the vault; said in a notice when that can't be. */
	async openNote(path: string) {
		try {
			await call('openInObsidian', { path })
		} catch (error) {
			// REPORT: said in a notice (Obsidian isn't installed, or the vault's folder is gone).
			console.error('[oxidian-companion] opening the note in Obsidian failed', error)
			notices.show(failureText(error), { tone: 'error' })
		}
	}

	/** @description "Install your vault": the folder picker (on Documents), then the install screen with the folder picked. */
	async install() {
		const picked = await install.pickFolder()
		if (picked && !install.state?.found && install.state?.phase === 'confirm') return void goto('/vault/install')
		if (install.error) notices.show(install.error, { tone: 'error' })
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
			// Its folder may turn out to be gone: the menu and the start screen then offer the install instead.
			await Promise.all([app.reload(false), install.reload()])
		}
	}
}

/** The one start screen's vault card and menu rows. */
export const vaultMenu = new VaultMenu()
