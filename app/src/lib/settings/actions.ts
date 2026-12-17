/*
	What several Settings pages do the same way: ask Android for a permission, and save one of this phone's
	choices, each saying so plainly when it fails.
*/

import { call } from '#lib/native/index.ts'
import type { Prefs } from '#lib/native/contract.ts'
import { notices } from '#lib/notices.svelte.ts'
import { app } from '#lib/state.svelte.ts'
import type { Permission } from './home'

/**
 * @description Opens Android's screen (or prompt) for one permission, then takes the status it reports.
 * → REPORT: when the screen didn't open, a notice says so; nothing changed.
 */
export async function askPermission(kind: Permission): Promise<void> {
	try {
		app.status = await call('requestPermission', { kind })
	} catch (error) {
		console.error('[oxidian-companion] requestPermission failed', error)
		notices.show('Android’s settings screen couldn’t be opened.', { tone: 'error' })
	}
}

/**
 * @description Saves some of this phone's choices.
 * → REPORT: when it isn't saved, a notice says so and the page shows the stored value again.
 * @returns whether it was saved
 */
export async function savePrefs(prefs: Partial<Prefs>): Promise<boolean> {
	try {
		await app.setPrefs(prefs)
		return true
	} catch (error) {
		console.error('[oxidian-companion] setPrefs failed', error)
		notices.show('That setting couldn’t be saved.', { tone: 'error' })
		return false
	}
}
