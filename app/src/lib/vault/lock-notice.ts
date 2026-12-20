/*
	"Set a screen lock", said once per pairing on the start screen (VaultBar.svelte): a phone without a screen lock can't
	make the step-up key (Kotlin core/StepUpKey.kt), so it can make no links and install no vault until it has one.
	Remembered on this phone (localStorage) by the pairing it was said for, so pairing again says it again.
*/

import type { Pairing } from '../native/contract'
import { flagFor, pairingKey, rememberFlag } from './pairing-flags'

/** @description The pairing a notice is remembered by: its server and vault (a new pairing elsewhere says it again). */
export function lockNoticeFor(pairing: Pairing): string {
	return pairingKey(pairing)
}

/**
 * @description Whether the start screen says to set a screen lock.
 * @param screenLock - the phone has one now (the install state's `screenLock`); null before it is known
 * @param seenFor - the pairing the notice was last dismissed for (`lockNoticeFor`), or null
 */
export function lockNoticeDue(pairing: Pairing | null, screenLock: boolean | null, seenFor: string | null): boolean {
	return pairing !== null && screenLock === false && seenFor !== lockNoticeFor(pairing)
}

/** @description The pairing the notice was dismissed for on this phone; null when never (or unreadable). */
export function lockNoticeSeen(): string | null {
	return flagFor('lockNotice')
}

/** @description Remembers that the notice was said for this pairing. */
export function rememberLockNotice(pairing: Pairing) {
	rememberFlag('lockNotice', pairing)
}
