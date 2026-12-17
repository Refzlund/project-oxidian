import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { groupAnchor, SEARCH_ENTRIES, type SearchContext, searchSettings } from './search'

/** The free APK with a widget on the home screen: the phone most tests search on. */
const PHONE: SearchContext = { flavor: 'direct', widgetsPlaced: true }

/** @description The labels found for a query, best first. */
const labels = (query: string, phone: Partial<SearchContext> = {}) => searchSettings(query, { ...PHONE, ...phone }).map((r) => r.label)

describe('searching the settings', () => {
	test('a setting is found by its name and opens its page at its group', () => {
		const [first] = searchSettings('snooze', PHONE)
		expect(first).toEqual({ label: 'Snooze length', trail: 'Reminders · How they ring', href: '/settings/reminders#g-how-they-ring' })
	})

	test('everyday words find the setting that means them', () => {
		expect(labels('battery')[0]).toBe('Running in the background')
		expect(labels('24')[0]).toBe('Clock')
		expect(labels('sunday')[0]).toBe('Week starts on')
		// American spelling finds the British labels.
		expect(labels('color')).toEqual(['Colour', 'Colour by'])
	})

	test('every word must match, in any order, and case and accents don’t matter', () => {
		expect(labels('sound alarm')).toEqual(['Alarm-style reminders'])
		expect(labels('ALARM-STYLE')).toEqual(['Alarm-style reminders'])
		expect(labels('snooze purple')).toEqual([])
		// "colóur", with the accent typed as one character.
		expect(labels('col\u00f3ur')).toEqual(['Colour', 'Colour by'])
	})

	test('a plain apostrophe finds a label written with a typographic one', () => {
		expect(labels("widget's")[0]).toBe('Each widget’s settings')
	})

	test('a name starting with the query comes before one merely mentioning it', () => {
		// "Colour" starts with "col"; "Colour by" too; nothing else does.
		expect(labels('col').slice(0, 2)).toEqual(['Colour', 'Colour by'])
		// "Notifications" starts with "notif"; the reminders that only list it among their words come after.
		expect(labels('notif')[0]).toBe('Notifications')
		expect(labels('notif').length).toBeGreaterThan(1)
	})

	test('the free APK’s updater and Donate are found only there', () => {
		expect(labels('donate')).toEqual(['Donate'])
		expect(labels('donate', { flavor: 'play' })).toEqual([])
		expect(labels('update', { flavor: 'play' })).not.toContain('Check for updates')
		// Before the phone has said which build it is, neither is offered.
		expect(labels('donate', { flavor: undefined })).toEqual([])
	})

	test('where a result is: the page, and its group unless that only repeats the page', () => {
		expect(searchSettings('uidini', { ...PHONE, flavor: 'play' })[0]).toMatchObject({ label: 'About the app', trail: 'About', href: '/settings/about#g-about' })
		expect(searchSettings('uidini', PHONE)[0].trail).toBe('Updates and about · About')
		// A setting in a group without a heading opens its page at the top.
		expect(searchSettings('unpair', PHONE)[0]).toMatchObject({ trail: 'Vault and sync', href: '/settings/vault' })
	})

	test('a widget opens its settings while one is placed, and Add a widget while none is', () => {
		expect(searchSettings('month', PHONE)[0]).toEqual({ label: 'Month widget', trail: 'Widgets · Each widget’s settings', href: '/settings/widgets#g-each-widget-s-settings' })
		expect(searchSettings('month', { ...PHONE, widgetsPlaced: false })[0]).toEqual({ label: 'Month widget', trail: 'Widgets · Add a widget', href: '/settings/widgets#g-add-a-widget' })
	})

	test('a blank query finds nothing', () => {
		expect(searchSettings('', PHONE)).toEqual([])
		expect(searchSettings('   ', PHONE)).toEqual([])
	})

	test('a group’s address is its heading, made safe for an id', () => {
		expect(groupAnchor('How they ring')).toBe('g-how-they-ring')
		expect(groupAnchor('Each widget’s settings')).toBe('g-each-widget-s-settings')
	})
})

describe('the index and the pages agree', () => {
	test('every group search sends people to is a group heading on that page', async () => {
		const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
		for (const entry of SEARCH_ENTRIES) {
			if (!entry.group) continue
			const page = await Bun.file(join(import.meta.dir, `../../routes/settings/${entry.page}/+page.svelte`)).text()
			// A SettingsGroup's own title, not any other `title="…"` on the page (a sheet's, the page's).
			const heading = new RegExp(`<SettingsGroup\\s[^>]*?\\btitle="${escaped(entry.group)}"`)
			expect({ entry: entry.label, onPage: heading.test(page) }).toEqual({ entry: entry.label, onPage: true })
		}
	})
})
