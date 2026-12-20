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
