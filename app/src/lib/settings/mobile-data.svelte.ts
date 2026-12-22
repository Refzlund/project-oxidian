/*
	──────────────────────────────
	   Mobile data: the screen's state
	──────────────────────────────
	The limits as the phone has them (Kotlin mobiledata/MobileData.kt merges the app's copy with the vault folders'),
	and each change saved at once, both places whole.

	→ KEY: a change shows at once and is saved; the phone's answer then replaces it (the settings as kept, and the
	  network now). A failed save puts back what was saved and says so.
*/

import { call, failureText } from '#lib/native/index.ts'
import type { MobileDataLimits, MobileDataView } from '#lib/native/contract.ts'
import { notices } from '#lib/notices.svelte.ts'
import { type Place, withChange } from './mobile-data.ts'

/** The Mobile data page's state. */
export class MobileDataScreen {
	/** The settings and network as last read or saved; null until loaded. */
	view = $state.raw<MobileDataView | null>(null)
	/** Why they couldn't be read; null when they were. */
	error = $state<string | null>(null)

	/** @description Reads the limits and the network now. */
	async load(): Promise<void> {
		try {
			this.view = await call('mobileData', {})
			this.error = null
		} catch (e) {
			// REPORT: shown on the screen; nothing can be changed without the settings.
			console.error('[oxidian-companion] mobileData failed', e)
			this.error = failureText(e)
		}
	}

	/** @description Changes one control of one place and saves both places. */
	async set<K extends keyof MobileDataLimits>(place: Place, key: K, value: MobileDataLimits[K]): Promise<void> {
		const before = this.view
		if (!before) return
		const settings = withChange(before.settings, place, key, value)
		this.view = { ...before, settings }
		try {
			this.view = await call('setMobileData', { home: settings.home, roaming: settings.roaming })
		} catch (e) {
			// REPORT: put back as saved, and said in a notice.
			console.error('[oxidian-companion] setMobileData failed', e)
			this.view = before
			notices.show(`Couldn’t save: ${failureText(e)}`, { tone: 'error' })
		}
	}
}
