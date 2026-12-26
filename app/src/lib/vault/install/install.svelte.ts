/*
	──────────────────────────────
	   Install your vault: the screen's state
	──────────────────────────────
	The native install state (Kotlin vault/install/InstallFlow.kt) for the screens, kept current by `install` events,
	and the actions the screens take: pick the folder, confirm it's you, start, get Obsidian, open it.

	→ KEY: the install runs natively, also while the app is closed: this module only shows it and asks for things.
	→ KEY: Obsidian may be installed while the app is in the background, so the state is asked for again whenever the
	  app comes back to the front (the "check on resume"), besides the native PACKAGE_ADDED watch.
	→ The identity check is native (`confirmIdentity`); `installStart` refuses unless one passed just before, so this
	  module can't start an install without it.
*/

import { app } from '../../state.svelte'
import { notices } from '../../notices.svelte'
import { call, failureText, listen } from '../../native'
import type { InstallState } from '../../native/contract'
import { confirmIdentity, installAsks, startInstall, type IdentityNext } from '../identity'

/** What the screen shows instead of starting, after "Confirm it's you". */
export type IdentityBlock = 'no-lock' | null

/** The install as the screens see it. */
class InstallScreen {
	/** The native state; null until the first answer. */
	state = $state.raw<InstallState | null>(null)
	/** The last failure, in the native side's words; null when fine. */
	error = $state<string | null>(null)
	/** The phone has no screen lock: installing waits until it has one. */
	block = $state<IdentityBlock>(null)
	/** An action is running (a button waits). */
	busy = $state(false)
	/** Why the typed folder name can't be used, in the native side's words; null when it can. */
	nameError = $state<string | null>(null)

	/**
	 * @description Starts following the native state: the first answer, the `install` events, and a fresh answer
	 * whenever the app comes back to the front.
	 * @returns a function that stops following
	 */
	follow(): () => void {
		let stopEvents: (() => void) | null = null
		let stopped = false
		void listen('install', (next) => (this.state = next)).then((stop) => {
			if (stopped) stop()
			else stopEvents = stop
		})
		const shown = () => {
			if (document.visibilityState === 'visible') void this.reload()
		}
		document.addEventListener('visibilitychange', shown)
		void this.reload()
		return () => {
			stopped = true
			stopEvents?.()
			document.removeEventListener('visibilitychange', shown)
		}
	}

	/** @description Asks for the state afresh. */
	async reload() {
		try {
			this.state = await call('installState', {})
		} catch (e) {
			// REPORT: said on screen; the next event or return to the front asks again.
			console.error('[oxidian-companion] reading the install state failed', e)
			this.error = failureText(e)
		}
	}

	/** @description Runs one action, showing its failure on screen. @returns whether it went through */
	private async act(what: string, action: () => Promise<void>): Promise<boolean> {
		this.busy = true
		this.error = null
		try {
			await action()
			return true
		} catch (e) {
			// REPORT: said on screen in the native side's words.
			console.error(`[oxidian-companion] ${what} failed`, e)
			this.error = failureText(e)
			return false
		} finally {
			this.busy = false
		}
	}

	/**
	 * @description Opens the folder picker (on Documents); resolves with the folder picked, or as it was. A folder the
	 * vault is in already isn't installed into: the app uses it from there, which a notice says.
	 */
	pickFolder(): Promise<boolean> {
		return this.act('picking the vault folder', async () => {
			this.state = await call('installPickFolder', {})
			this.nameError = null
			if (!this.state.found) return
			notices.show(`Your vault is already in ${this.state.found}. The app uses it from there now.`)
			await app.reload(false)
		})
	}

	/**
	 * @description "Confirm it's you", then starts the install. Without a screen lock it doesn't start, and the screen
	 * offers the lock settings instead.
	 * @param mobileData - don't wait for Wi-Fi
	 */
	install(mobileData: boolean): Promise<boolean> {
		return this.act('starting the install', async () => {
			this.block = null
			// Checked as the install starts, unless "Confirm it's you" just passed (for "Choose what to keep"); a skipped
			// check that went stale meanwhile is asked, once (identity.ts `startInstall`).
			const next = await startInstall(
				installAsks(this.state),
				() => confirmIdentity('Install your vault', 'device'),
				async () => {
					this.state = await call('installStart', { mobileData })
				},
				() => this.reload()
			)
			if (next === 'no-lock') this.block = 'no-lock'
		})
	}

	/**
	 * @description Names the vault folder (the confirm screen's field). A refusal (taken, not a name every system takes)
	 * is shown under the field, not as the screen's error.
	 * @returns whether the name was taken
	 */
	rename(name: string): Promise<boolean> {
		// One at a time, in order: a rename on leaving the field and the one Install sends must not cross.
		const next = this.naming.then(() => this.renameNow(name))
		this.naming = next
		return next
	}

	/** Renames still to finish, chained, so each waits for the one before. */
	private naming: Promise<boolean> = Promise.resolve(true)

	/** @description One rename, the screen's buttons waiting on it. */
	private async renameNow(name: string): Promise<boolean> {
		this.busy = true
		this.nameError = null
		try {
			this.state = await call('installName', { name })
			return true
		} catch (e) {
			// REPORT: said under the field, in the native side's words.
			console.warn('[oxidian-companion] the vault folder name was refused', e)
			this.nameError = failureText(e)
			return false
		} finally {
			this.busy = false
		}
	}

	/** @description "Cancel install": the job stops, and the screen goes back to the confirm step with the folder kept. */
	cancel(): Promise<boolean> {
		return this.act('cancelling the install', async () => {
			this.state = await call('installCancel', {})
		})
	}

	/**
	 * @description Opens "Choose what to keep": "Confirm it's you" first while no code is kept (the vault's file list
	 * needs one), then the file list is read.
	 * @returns whether the screen may open
	 */
	async openChoices(): Promise<boolean> {
		this.block = null
		if (!this.state?.codeReady) {
			let next: IdentityNext
			try {
				next = await confirmIdentity('Choose what to keep', 'device')
			} catch (e) {
				// REPORT: said on screen, in the native side's words (pair again, or the check failed).
				console.error('[oxidian-companion] confirming before what to keep failed', e)
				this.error = failureText(e)
				return false
			}
			if (next === 'no-lock') this.block = 'no-lock'
			if (next !== 'go') return false
		}
		return this.act('opening what to keep', async () => {
			this.state = await call('installChoices', {})
		})
	}

	/** @description Opens Android's screen to set a screen lock; the block lifts when the phone has one on return. */
	setLock(): Promise<boolean> {
		return this.act('opening the screen-lock settings', async () => {
			const { locked } = await call('openLockSettings', {})
			if (locked) this.block = null
			await this.reload()
		})
	}

	/** @description Opens Obsidian on Google Play. */
	getObsidian(): Promise<boolean> {
		return this.act('opening Google Play', () => call('installGetObsidian', {}).then(() => undefined))
	}

	/** @description Opens Obsidian (the first time itself, after the guide; then the vault). */
	openObsidian(): Promise<boolean> {
		return this.act('opening Obsidian', async () => {
			await call('installOpenObsidian', {})
			await this.reload()
		})
	}
}

/** The one install screen state. */
export const install = new InstallScreen()
