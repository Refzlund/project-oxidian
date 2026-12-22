/*
	Oxidian in the vault on this phone, looked after by the app (Kotlin vault/guard/OxidianGuard.kt decides): the words
	of the start screen's card and of what a repair came to. Pure, so `oxidian-care.test.ts` checks them.
*/

import type { NativeMethods, OxidianCare } from '../native/contract'

/** The start screen's card. */
export interface CareCard {
	/** What it is about, for closing it (`dismissOxidian`). */
	kind: 'missing' | 'repaired'
	title: string
	/** What to know or do; null when the title says it all. */
	text: string
	/** It has the Repair button. */
	repair: boolean
}

/** @description The card to show, or null. An older app's status has no care at all. */
export function careCard(care: OxidianCare | undefined): CareCard | null {
	if (care?.card === 'repaired') return { kind: 'repaired', title: 'Oxidian was repaired in your vault', text: 'Restart Obsidian to use it.', repair: false }
	if (care?.card !== 'missing') return null
	const where = care.location ? ` in ${care.location}` : ''
	if (care.tooOld) {
		const then = care.byItself ? 'The app puts Oxidian back by itself once a newer one is out.' : 'Tap Repair again once a newer one is out.'
		return {
			kind: 'missing',
			title: 'Oxidian is missing from your vault',
			text: `The newest Oxidian (${care.tooOld}) could lose its files on a phone again, so the app doesn’t install it. ${then} Your notes and Oxidian’s settings stay as they are.`,
			repair: true
		}
	}
	const next = care.needsFolder
		? 'Repair first opens your vault’s folder: choose “Use this folder” there, so the app may put them back.'
		: 'Repair puts them back.'
	return {
		kind: 'missing',
		title: 'Oxidian is missing from your vault',
		text: `Its files${where} are gone or damaged, so Obsidian can’t start it. ${next} Your notes and Oxidian’s settings stay as they are.`,
		repair: true
	}
}

/**
 * @description The notice after Repair; null when nothing needs saying: the folder picker was closed, or the card now
 * says that Oxidian was repaired.
 */
export function repairNotice(state: NativeMethods['repairOxidian']['result']['state']): string | null {
	switch (state) {
		case 'fine':
			return 'Oxidian is fine in your vault'
		case 'waiting':
			return 'There’s no newer Oxidian yet'
		case 'switch-on':
			return 'Oxidian’s files are back. In Obsidian, open Settings → Community plugins and turn on Project Oxidian.'
		case 'repaired':
		case 'cancelled':
			return null
	}
}
