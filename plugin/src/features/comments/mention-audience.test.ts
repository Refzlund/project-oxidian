import { expect, test } from 'bun:test'
import type { SharingAccess, SharingEntry } from '@oxidian/protocol'
import { hiddenPeople, MentionAudience } from './mention-audience'

const access = (person: string, level: SharingAccess['level'], pending: SharingAccess['pending'] = null): SharingAccess => ({ person, level, pending, loosenAt: pending ? 1 : null, held: false })
const entry = (mine?: SharingAccess[]): SharingEntry => ({
	fileId: 'f1',
	path: 'Budget.md',
	owner: 'me',
	level: 'edit',
	...(mine ? { mine: { access: mine, property: false, settings: [], rules: [], waiting: false } } : {})
})

test('my file: people whose access is hidden now, a level still waiting to loosen included', () => {
	expect([...hiddenPeople(entry([access('dev', 'hidden'), access('ana', 'read'), access('bo', 'hidden', 'edit')]))]).toEqual(['dev', 'bo'])
})

test('no access rows (shared with everyone), someone else\'s file, or no entry: nobody', () => {
	expect(hiddenPeople(entry([])).size).toBe(0)
	expect(hiddenPeople(entry()).size).toBe(0)
	expect(hiddenPeople(undefined).size).toBe(0)
})

test('greys once sync answers, asks once per file while fresh, and greys nobody without sync or a path', async () => {
	const asked: string[] = []
	const audience = new MentionAudience({
		hiddenFrom: async (path) => {
			asked.push(path)
			return new Set(['dev'])
		}
	})
	expect(audience.cannotSee('Budget.md', 'dev')).toBe(false)
	await Promise.resolve()
	expect(audience.cannotSee('Budget.md', 'dev')).toBe(true)
	expect(audience.cannotSee('Budget.md', 'ana')).toBe(false)
	expect(audience.cannotSee(undefined, 'dev')).toBe(false)
	expect(asked).toEqual(['Budget.md'])
	expect(new MentionAudience(null).cannotSee('Budget.md', 'dev')).toBe(false)
})

test('a failed answer greys nobody', async () => {
	const audience = new MentionAudience({ hiddenFrom: () => Promise.reject(new Error('old server')) })
	const warn = console.warn
	console.warn = () => {}
	try {
		audience.cannotSee('Budget.md', 'dev')
		await new Promise((resolve) => setTimeout(resolve, 0))
	} finally {
		console.warn = warn
	}
	expect(audience.cannotSee('Budget.md', 'dev')).toBe(false)
})
