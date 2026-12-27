import { afterAll, expect, mock, test } from 'bun:test'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'

let open = 0
/** How long the last one stays (0: until it's hidden). */
let lasts: number
mock.module('obsidian', () => ({
	...obsidianStandIns,
	Notice: class {
		constructor(_: unknown, duration: number) {
			open++
			lasts = duration
		}
		hide() {
			open--
		}
	}
}))

/** As much of Obsidian's elements as the notice uses, with every text and button in it as they are now. */
const texts = new Map<unknown, string>()
const buttons = new Map<string, () => void>()
const element = (): unknown => {
	const el = {
		style: {},
		createDiv: () => element(),
		setText: (text: string) => void texts.set(el, text),
		createEl() {
			let click = () => {}
			return {
				addEventListener: (_: string, fn: (e: { stopPropagation(): void }) => void) => (click = () => fn({ stopPropagation() {} })),
				setText: (text: string) => void buttons.set(text, () => click())
			}
		}
	}
	return el
}
const page = globalThis as Record<string, unknown>
const before = page.createFragment
page.createFragment = element
afterAll(() => void (page.createFragment = before))

const { askAboutMissing } = await import('./missing-notice')
const { askAboutClashes, AskedOnce } = await import('./clash-notice')
const { StandingQuestion } = await import('./question-notice')

test('the question about missing files says how many and from where, stays until it is answered, and takes one click', () => {
	for (const [button, answer] of [['Bring them back', 'back'], ['Delete for everyone', 'delete']] as const) {
		const given: string[] = []
		texts.clear()
		const notice = askAboutMissing({ files: 40, folder: 'Big' }, { bringBack: () => void given.push('back'), deleteForAll: () => void given.push('delete') })
		expect([open, lasts]).toEqual([1, 0])
		expect([...texts.values()]).toEqual(['40 files from the folder "Big" are gone from this device. Should they be deleted for everyone? Until you choose, none of them is deleted on the server.'])
		notice.say({ files: 1, folder: 'Big' })
		expect([...texts.values()]).toEqual(['1 file from the folder "Big" is gone from this device. Should it be deleted for everyone? Until you choose, it isn\'t deleted on the server.'])
		expect(buttons.has('Bring it back')).toBe(true)
		notice.say({ files: 39, folder: 'Big' })
		buttons.get(button)!()
		expect([open, given]).toEqual([0, [answer]])
	}
})

test('the question about files that keep clashing names them, stays until it is answered, and takes one click', () => {
	let kept = 0
	texts.clear()
	const notice = askAboutClashes({ kind: 'file', paths: ['a.json', 'b.md', 'c.md', 'd.md', 'e.md'] }, () => kept++)
	expect([open, lasts]).toEqual([1, 0])
	expect([...texts.values()]).toEqual([
		"a.json, b.md, c.md, 2 more keep being changed here and on another device at once, several times today. They aren't synced for now, and stay as they are on this device. Keep both versions once more?"
	])
	expect(buttons.has('Keep both versions of each')).toBe(true)
	notice.say({ kind: 'file', paths: ['a.json'] })
	expect([...texts.values()]).toEqual([
		"a.json keeps being changed here and on another device at once, several times today. It isn't synced for now, and stays as it is on this device. Keep both versions once more?"
	])
	notice.say({ kind: 'vault', paths: ['a.json'] })
	expect([...texts.values()]).toEqual(["The vault already has many conflict copies, so none was made of a.json. It isn't synced for now, and stays as it is on this device. Delete the copies you don't need, or keep both versions all the same?"])
	buttons.get('Keep both versions')!()
	expect([open, kept]).toEqual([0, 1])
})

test('a file that clashes all day is asked about once that day', () => {
	const asked = new AskedOnce()
	const hour = 3_600_000
	expect([0, 1, 23].map((h) => asked.mayAsk('a.json', h * hour))).toEqual([true, false, false])
	expect(asked.mayAsk('b.json', hour)).toBe(true)
	expect([24, 25].map((h) => asked.mayAsk('a.json', h * hour))).toEqual([true, false])
	asked.answered(['a.json'])
	expect([26, 27].map((h) => asked.mayAsk('a.json', h * hour))).toEqual([true, false])
})

test('the question is shown once, again only when more files are missing, and goes when it is over', () => {
	const said: string[] = []
	const question = new StandingQuestion<{ files: number; folder: string | null }>()
	const ask = (files: number, isNew = false) =>
		question.ask({ files, folder: null }, isNew, ({ files }) => {
			said.push(`asks about ${files}`)
			return { hide: () => said.push('goes'), say: (now) => said.push(`says ${now.files}`) }
		})
	ask(12, true)
	// (Some are back, one by one: no notice comes again for that, also when it was clicked away.)
	ask(11)
	ask(10)
	expect(said.splice(0)).toEqual(['asks about 12', 'says 11', 'says 10'])
	ask(11, true)
	question.over()
	question.over()
	expect(said.splice(0)).toEqual(['goes', 'asks about 11', 'goes'])
	// (The same files gone once more: that is a new question.)
	ask(11)
	expect(said).toEqual(['asks about 11'])
})
