/*
	"Confirm it's you" for the screens: the native check (Kotlin core/IdentityCheck.kt), which for an invite also signs it
	with the phone's step-up key. One place for its outcomes' words, used by "Install your vault" and Links.
*/

import { call } from '../native'
import type { IdentityOutcome } from '../native/contract'

/** What a screen does after the check: go on, offer the screen-lock settings, or nothing (the person backed out). */
export type IdentityNext = 'go' | 'no-lock' | 'stop'

/**
 * @description What a check's outcome means for the screen.
 * @throws an Error in the person's words for `key-lost` (pair again) and `failed`
 */
export function identityNext(outcome: IdentityOutcome): IdentityNext {
	switch (outcome) {
		case 'passed':
			return 'go'
		case 'no-lock':
			return 'no-lock'
		case 'cancelled':
			return 'stop'
		case 'key-lost':
			throw new Error('The phone’s screen lock changed since the app was paired, so the server can’t be shown it’s you. Unpair the app, then pair it again.')
		case 'failed':
			throw new Error('The phone couldn’t confirm it’s you. Try again.')
	}
}

/**
 * @description Asks the person to confirm it's them; with `kind` the check also signs an invite of that kind, used by
 * the native call right after.
 * @param title - what it is for, in the person's words ("Invite someone")
 */
export async function confirmIdentity(title: string, kind?: 'device' | 'person' | 'widget'): Promise<IdentityNext> {
	const { state } = await call('confirmIdentity', kind ? { title, kind } : { title })
	return identityNext(state)
}

/**
 * @description Whether a native refusal says "Confirm it's you first" (`identity`): the check the screen skipped had
 * gone stale (Install skips it only within 5 minutes of one, Kotlin `RECHECK_MS`), so the screen asks and tries again.
 */
export function isIdentityRefusal(error: unknown): boolean {
	const text = error instanceof Error ? error.message : String(error)
	return /\[identity\]/.test(text)
}

/**
 * @description Starts the install, asking "Confirm it's you" first when `asks`. When the native side refuses because
 * the check skipped here had gone stale (`identity`), reads the state afresh, asks, and tries once more.
 * @param confirm - asks "Confirm it's you"
 * @param start - starts the install (`installStart`)
 * @param reload - reads the install state afresh
 * @returns how the (last) check ended: `go` when the install was started
 */
export async function startInstall(asks: boolean, confirm: () => Promise<IdentityNext>, start: () => Promise<void>, reload: () => Promise<void>): Promise<IdentityNext> {
	const attempt = async (ask: boolean): Promise<IdentityNext> => {
		const next = ask ? await confirm() : 'go'
		if (next === 'go') await start()
		return next
	}
	try {
		return await attempt(asks)
	} catch (e) {
		if (!isIdentityRefusal(e)) throw e
		await reload()
		return attempt(true)
	}
}

/**
 * @description Whether Install asks "Confirm it's you" first: unless a code is kept and a check passed within the last
 * 5 minutes (both as the native state said when last read; a stale answer is refused `identity` and asked again).
 */
export function installAsks(state: { codeReady: boolean; checkFresh: boolean } | null): boolean {
	return !(state?.codeReady && state.checkFresh)
}
