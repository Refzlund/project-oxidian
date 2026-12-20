/*
	──────────────────────────────
	   The updater's state
	──────────────────────────────
	This build's updates (the free APK's GitHub releases, or Google Play's In-App Updates), for Settings, the menu
	(☰) and the check when the app opens: the last answer from the native side, the download's progress, the offer
	shown when the app opens, the menu's dot, and the actions. The rules are update-flow.ts's.

	→ The check when the app opens asks the source (`force`) at most every 20 minutes, while "Check for update when
	  opening the app" is on; otherwise it reads what the native side found last.
*/

import { call, listen } from '../native/index'
import type { UpdateInfo } from '../native/contract'
import { notices } from '../notices.svelte'
import { checkDue, dotKey, playProgressEnds, promptAllowed, promptDue, updateDot, updateKey, updateRowText } from './update-flow'
import { installErrorText } from './updates'

/** When opening the app last asked the source (ms), kept on this phone. */
const OPENED_KEY = 'oxidian-update-opened-check'

/** The update the menu's dot was last seen for (`dotKey`), kept on this phone. */
const DOT_KEY = 'oxidian-update-dot-seen'

/** @description A number kept on this phone, or null. */
function storedNumber(key: string): number | null {
	if (typeof localStorage === 'undefined') return null
	const value = Number(localStorage.getItem(key))
	return Number.isFinite(value) && value > 0 ? value : null
}

/** The updater's state and actions (one, shared). */
class Updates {
	/** The last answer; null until the first check returns. */
	info = $state<UpdateInfo | null>(null)
	/** The download under way, in bytes; null when none is. */
	progress = $state<{ received: number; total: number } | null>(null)
	/** A check or install is running (its button waits). */
	busy = $state(false)
	/** Android's "Install unknown apps" page was opened: say what to do on coming back. */
	askedForPermission = $state(false)
	#listening = false
	/** The versions offered (or put off with "Later") since the app started: a cold start forgets them. */
	#shown = new Set<string>()
	/** The offer is shown ("Update Oxidian from … to …", Install now / Later). */
	prompt = $state(false)
	/** The update the menu's dot was seen for. */
	dotSeen = $state<string | null>(typeof localStorage === 'undefined' ? null : localStorage.getItem(DOT_KEY))
	/** The menu button's dot shows for an update. */
	readonly dot = $derived(updateDot(this.info, this.dotSeen))
	/** The menu row's words, or null when nothing is offered. */
	readonly rowText = $derived(updateRowText(this.info, this.progress))

	/**
	 * @description The app was opened (a cold start, or back in front): asks the source when it is due, else reads
	 * what was found last; then offers a newer version straight away when the settings say so.
	 * @param settings - "Check for update when opening the app" and "Ask to update immediately"
	 * @param where - the screen's address and the vault install's phase, read when the check is done (the offer waits
	 *   for a later opening on the install, join and pair screens)
	 */
	async opened(settings: { check: boolean; ask: boolean }, where: () => { path: string; installPhase: string | null }): Promise<void> {
		// Switched off: nothing is asked by itself (Settings' own check still works).
		if (!settings.check) return
		const now = Date.now()
		const due = checkDue(settings.check, storedNumber(OPENED_KEY), now)
		if (due && typeof localStorage !== 'undefined') localStorage.setItem(OPENED_KEY, String(now))
		await this.#quietCheck(due)
		const here = where()
		if (!promptDue(this.info, settings.ask, this.#shown) || !promptAllowed(here.path, here.installPhase)) return
		const key = updateKey(this.info)
		if (key) this.#shown.add(key)
		this.prompt = true
	}

	/** @description "Later": the offer closes, and isn't shown again for this version until the app starts again. */
	later(): void {
		this.prompt = false
	}

	/** @description The menu was opened: the update's dot, if it showed, has been seen (its row stays). */
	menuOpened(): void {
		if (!this.dot) return
		this.dotSeen = dotKey(this.info)
		if (this.dotSeen && typeof localStorage !== 'undefined') localStorage.setItem(DOT_KEY, this.dotSeen)
	}

	/** @description A check nobody is waiting for: a failure is logged, not shown, and leaves the last answer. */
	async #quietCheck(force: boolean): Promise<void> {
		try {
			this.info = await call('checkUpdate', { force })
			// Play's download isn't under way (failed, cancelled, or ready): no percentage is left on the row.
			if (this.info.source === 'play' && !this.info.downloading) this.progress = null
		} catch (error) {
			// REPORT: logged only; the person asked for nothing, and the menu and Settings keep the last answer.
			console.error('[oxidian-companion] checkUpdate failed', error)
		}
	}

	/**
	 * @description Asks the native side what it knows, checking GitHub when `force` (or once a day).
	 * A failure is reported and leaves the last answer.
	 */
	async check(force: boolean): Promise<UpdateInfo | null> {
		// (Only written, never read here: the screens' effects call this, and reading `busy` would re-run them.)
		if (force) this.busy = true
		try {
			this.info = await call('checkUpdate', { force })
		} catch (error) {
			// REPORT: the check itself failed (not "offline", which comes back as an answer); say so.
			console.error('[oxidian-companion] checkUpdate failed', error)
			if (force) notices.show('Couldn’t check for updates.', { tone: 'error' })
		} finally {
			if (force) this.busy = false
		}
		return this.info
	}

	/**
	 * @description Downloads the update and opens Android's installer; or opens Android's permission page
	 * first, when this app may not install yet.
	 */
	async install(): Promise<void> {
		if (this.busy) return
		this.busy = true
		await this.#listen()
		try {
			const { state } = await call('installUpdate', {})
			this.askedForPermission = state === 'permission'
			// Google Play downloads in the background (its progress arrives as events), or restarts the app.
			if (state === 'downloading' || state === 'cancelled') await this.#quietCheck(true)
		} catch (error) {
			// REPORT: the download failed or was refused; the message says why, in words for people.
			console.error('[oxidian-companion] installUpdate failed', error)
			notices.show(installErrorText(error), { tone: 'error' })
		} finally {
			this.busy = false
			if (this.info?.source !== 'play') this.progress = null
		}
	}

	/** @description Opens the release's page on GitHub, saying so when it can't. */
	async openPage(url: string): Promise<void> {
		try {
			await call('openUrl', { url })
		} catch (error) {
			// REPORT: no browser answered; say so.
			console.error('[oxidian-companion] openUrl failed', error)
			notices.show('The release page couldn’t be opened.', { tone: 'error' })
		}
	}

	/** Follows the download's progress (once). */
	async #listen(): Promise<void> {
		if (this.#listening) return
		this.#listening = true
		await listen('updateProgress', (progress) => {
			// The free APK's download while Install waits, or Google Play's in the background.
			if (this.busy || this.info?.downloading || this.info?.source === 'play') this.progress = progress
			// Play's download is done ("Restart to update"), or failed or was cancelled: asked again.
			if (this.info?.source === 'play' && playProgressEnds(progress)) {
				this.progress = null
				void this.#quietCheck(true)
			}
		})
	}
}

/** The updater, shared by Settings and the check when the app opens. */
export const updates = new Updates()
