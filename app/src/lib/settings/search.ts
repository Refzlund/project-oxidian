/*
	──────────────────────────────
	   Searching the settings
	──────────────────────────────
	What Settings' search finds: every setting on the sub-pages, by its label, the group and page it is in, and
	a few everyday words for it ("battery" finds Running in the background). A result opens its page at its
	group (`#g-…`, which SettingsGroup carries and briefly marks).

	→ KEY: this list repeats the pages' group headings (a test checks each is on its page) and names each setting
	  as the page does, or a little more fully where the page's label leans on its group ("Default reminders"). A
	  setting added, renamed or moved on a page must be changed here too.
*/

import type { Status } from '#lib/native/contract.ts'

/** A Settings sub-page, as its address names it (`/settings/<page>`). */
export type SettingsPageKey = 'reminders' | 'calendar' | 'widgets' | 'vault' | 'about'

/** One thing search can find. */
export interface SearchEntry {
	/** As the page labels it. */
	label: string
	page: SettingsPageKey
	/** The heading of the group it is in, exactly as the page shows it; none for a group without one. */
	group?: string
	/** Other words people may search it by. */
	words?: string
	/** Only in the free APK (its updater and Donate). */
	directOnly?: boolean
	/**
	 * Its group shows only while a widget is on the home screen. With none placed, the result opens Add a widget
	 * instead, which has a button for each kind.
	 */
	withWidgets?: boolean
}

/** What the phone has, which decides what search can find and where a result opens. */
export interface SearchContext {
	/** Which build this is: the free APK's updater and Donate exist only there. */
	flavor: Status['flavor'] | undefined
	/** Whether any of the app's widgets is on the home screen. */
	widgetsPlaced: boolean
}

/** A search result, ready to show and open. */
export interface SearchResult {
	label: string
	/** Where it is: "Reminders · How they ring". */
	trail: string
	/** The page's address, at the setting's group. */
	href: string
}

/** The Widgets page's group that is always there, with a button to add each kind. */
const ADD_A_WIDGET = 'Add a widget'

/** Every setting search knows, in the order the pages show them (results of equal rank keep this order). */
export const SEARCH_ENTRIES: readonly SearchEntry[] = [
	{ label: 'Full-screen reminders', page: 'reminders', group: 'What Android allows', words: 'lock screen wake locked phone permission allow' },
	{ label: 'Notifications', page: 'reminders', group: 'What Android allows', words: 'permission allow' },
	{ label: 'Exact alarms', page: 'reminders', group: 'What Android allows', words: 'on time late minute permission allow' },
	{ label: 'Running in the background', page: 'reminders', group: 'What Android allows', words: 'battery sleep asleep unrestricted optimisation optimization' },
	{ label: 'Snooze length', page: 'reminders', group: 'How they ring', words: 'minutes' },
	{ label: 'Alarm-style reminders', page: 'reminders', group: 'How they ring', words: 'alarm sound ring' },
	{ label: 'Calendar shown on this phone', page: 'calendar', group: 'On this phone', words: 'base bases view birthdays family calendar folders every event note' },
	{ label: 'Week starts on', page: 'calendar', group: 'On this phone', words: 'monday sunday first day' },
	{ label: 'Clock', page: 'calendar', group: 'On this phone', words: '24-hour 12-hour time format am pm' },
	{ label: 'Default reminders', page: 'calendar', group: 'Defaults for events', words: 'notify notification before event' },
	{ label: 'All-day reminders', page: 'calendar', group: 'Defaults for events', words: 'default notify' },
	{ label: 'Colour', page: 'calendar', group: 'Defaults for events', words: 'color default event' },
	{ label: 'Colour by', page: 'calendar', group: 'Defaults for events', words: 'color property project calendar' },
	{ label: 'Each widget’s settings', page: 'widgets', group: 'Each widget’s settings', withWidgets: true, words: 'background opacity transparent see-through days ahead deadlines bars rings due within time used urgency overdue daily note folder date format' },
	{ label: 'Schedule widget', page: 'widgets', group: 'Each widget’s settings', withWidgets: true, words: 'list agenda' },
	{ label: 'Month widget', page: 'widgets', group: 'Each widget’s settings', withWidgets: true, words: 'calendar' },
	{ label: 'Deadline strip', page: 'widgets', group: 'Each widget’s settings', withWidgets: true, words: 'countdown' },
	{ label: 'Note widget', page: 'widgets', group: 'Each widget’s settings', withWidgets: true, words: 'daily note to-do todo list' },
	{ label: 'Day widget', page: 'widgets', group: 'Each widget’s settings', withWidgets: true, words: 'today hours' },
	{ label: ADD_A_WIDGET, page: 'widgets', group: ADD_A_WIDGET, words: 'home screen place new' },
	{ label: 'Paired vault', page: 'vault', group: 'Paired vault', words: 'device phone server pairing obsidian' },
	{ label: 'Last synced', page: 'vault', group: 'Paired vault', words: 'sync now refresh push google delayed updates' },
	{ label: 'Use the vault on this phone', page: 'vault', group: 'Obsidian on this phone', words: 'obsidian mobile folder duplicates copies storage space link read notes' },
	{ label: 'Unlink the vault on this phone', page: 'vault', group: 'Obsidian on this phone', words: 'obsidian remove forget folder delete start over install again' },
	{ label: 'Mobile data', page: 'vault', group: 'Mobile data', words: 'cellular roaming abroad travel travelling wifi wi-fi data limit size hour attachments' },
	{ label: 'Unpair this phone', page: 'vault', words: 'disconnect remove forget sign out' },
	{ label: 'Check for updates', page: 'about', group: 'Updates', words: 'version update install new release', directOnly: true },
	{ label: 'Donate', page: 'about', group: 'Support the app', words: 'support pay money', directOnly: true },
	{ label: 'About the app', page: 'about', group: 'About', words: 'version uidini obsidian trademark' }
]

/** @description A sub-page's title, as its page shows it (Updates and about is just About in the Play build). */
export function pageTitle(page: SettingsPageKey, flavor: Status['flavor'] | undefined): string {
	switch (page) {
		case 'reminders':
			return 'Reminders'
		case 'calendar':
			return 'Calendar'
		case 'widgets':
			return 'Widgets'
		case 'vault':
			return 'Vault and sync'
		case 'about':
			return flavor === 'play' ? 'About' : 'Updates and about'
	}
}

/**
 * @description The id a group's section carries, from its heading ("How they ring" → `g-how-they-ring`): the
 * address search sends a result to. SettingsGroup and the index both use it, so they can't disagree.
 */
export function groupAnchor(title: string): string {
	return `g-${normalised(title).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`
}

/** @description Text as search compares it: lower case, without accents, typographic apostrophes as plain ones. */
function normalised(text: string): string {
	return text
		.normalize('NFD')
		.replace(/\p{M}/gu, '')
		.replace(/[’‘]/g, "'")
		.toLowerCase()
}

/**
 * @description How well an entry matches the query's words, lower is better; null when a word matches nothing.
 * Every word must be found in the label, the group, the page or the entry's other words. The label starting
 * with the query beats a label word starting with a query word, which beats the label containing it, which
 * beats a match elsewhere.
 */
function rank(entry: SearchEntry, query: string, words: string[], trail: string): number | null {
	const label = normalised(entry.label)
	const haystack = `${label} ${normalised(trail)} ${normalised(entry.words ?? '')}`
	if (!words.every((word) => haystack.includes(word))) return null
	if (label.startsWith(query)) return 0
	const labelWords = label.split(/[\s-]+/)
	if (words.every((word) => labelWords.some((lw) => lw.startsWith(word)))) return 1
	if (words.every((word) => label.includes(word))) return 2
	return 3
}

/**
 * @description The settings matching a query, best first; none for a blank query.
 * @param phone - what the phone has: which build, and whether a widget is placed
 */
export function searchSettings(query: string, phone: SearchContext): SearchResult[] {
	const wanted = normalised(query).trim()
	const words = wanted.split(/\s+/).filter(Boolean)
	if (!words.length) return []
	const found: { result: SearchResult; rank: number; order: number }[] = []
	SEARCH_ENTRIES.forEach((entry, order) => {
		if (entry.directOnly && phone.flavor !== 'direct') return
		const title = pageTitle(entry.page, phone.flavor)
		const group = entry.withWidgets && !phone.widgetsPlaced ? ADD_A_WIDGET : entry.group
		// The group, unless it only repeats the label or the page ("About · About").
		const trail = group && group !== entry.label && group !== title ? `${title} · ${group}` : title
		const score = rank(entry, wanted, words, trail)
		if (score === null) return
		const href = `/settings/${entry.page}${group ? `#${groupAnchor(group)}` : ''}`
		found.push({ result: { label: entry.label, trail, href }, rank: score, order })
	})
	return found.sort((a, b) => a.rank - b.rank || a.order - b.order).map((f) => f.result)
}
