/*
	The hidden switch for the supporter look: tapping About (Updates and about's "Project Oxidian Companion
	App" card) ten times turns it on or off, paid or not, the way Android's Build number opens Developer
	options. From the seventh tap a short notice counts down.
*/

import type { Prefs, Status } from '#lib/native/contract.ts'

/** Taps that switch the supporter look. */
export const TAPS_TO_SWITCH = 10

/** The first tap that says how many are left. */
const FIRST_COUNTED = 7

/**
 * @description The supporter look in effect: as switched, else on only in the paid Play build (Kotlin
 * `LauncherIcon.wantsGold` decides the launcher icon the same way).
 * @param switched - `Prefs.supporter`: absent until About was tapped ten times
 * @param flavor - `Status.flavor`, or undefined before the status has loaded
 */
export function supporterLook(switched: Prefs['supporter'], flavor: Status['flavor'] | undefined): boolean {
	return switched ?? flavor === 'play'
}

/** What one more tap on About does. */
export interface AboutTap {
	/** The taps counted after this one: back to 0 once it switched. */
	count: number
	/** The look to save when this tap switches it (the opposite of the one in effect), or null. */
	switchTo: boolean | null
	/** The countdown notice to show ("2 more taps"), or null for none. */
	countdown: string | null
}

/**
 * @description The outcome of tapping About once more.
 * @param count - the taps counted so far on this visit to the page
 * @param lookNow - the supporter look in effect now (`supporterLook`), never only what was saved: in the Play
 *   build nothing is saved until the first switch, and that switch must turn the look off
 */
export function tapAbout(count: number, lookNow: boolean): AboutTap {
	const next = count + 1
	if (next >= TAPS_TO_SWITCH) return { count: 0, switchTo: !lookNow, countdown: null }
	const left = TAPS_TO_SWITCH - next
	return { count: next, switchTo: null, countdown: next >= FIRST_COUNTED ? `${left} more ${left === 1 ? 'tap' : 'taps'}` : null }
}

/** @description The notice once the switch is made. */
export function switchedText(on: boolean): string {
	return on ? 'Supporter look on' : 'Supporter look off'
}
