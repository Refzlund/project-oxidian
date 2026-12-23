import { afterAll, beforeAll, expect, mock, spyOn, test } from 'bun:test'
import { LiveText } from '@oxidian/sync-client'
import type { LiveLink } from '../../../shared/live-view'
import { toldAfter } from '../../../shared/not-saved'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { heldTimers, throwingView, until } from '../../../testing/throwing-view'
import { emptyCompanion, writeCompanionNote } from '../core/companion'
import type { Annotation } from '../core/types'
import type { CompanionStore as Store } from '../store/companion-store.svelte'
import { fakeVault } from '../testing/fake-vault'
import { twoDevices } from '../testing/two-devices'

/*
	A PDF whose view can't take in or send its note for a while (`NotSaved`), through the PDF's own live side and store.
	(What can't be written into the file the store tells itself, and tries again.)
*/

/** Every notice, and whether it is still shown. */
const notices: { message: string; shown: boolean }[] = []
mock.module('obsidian', () => ({
	...obsidianStandIns,
	Notice: class {
		private readonly told: { message: string; shown: boolean }
		constructor(message: string) {
			notices.push((this.told = { message, shown: true }))
		}
		hide() {
			this.told.shown = false
		}
	}
}))
const { PdfLive } = await import('./pdf-live')

let runes: CompiledRunes
let CompanionStore: typeof Store
beforeAll(async () => {
	runes = await compileRunes(`${import.meta.dir}/../store`, ['companion-store'])
	;({ CompanionStore } = await runes.load<{ CompanionStore: typeof Store }>('companion-store'))
})
afterAll(() => runes.remove())

const stroke = (id: string) => ({ id, type: 'stroke', page: 1, map: 0, x: 100, y: 520, w: 10, h: 10, points: [[0, 0, 0.5]] }) as Annotation
const source = { say: () => {}, fingerprint: async () => null, pageCount: () => 1, texts: () => null }

/** Her PDF, bound as its view binds it, and another device with the same note. */
async function opened() {
	const text = writeCompanionNote(null, { ...emptyCompanion(), annotations: [stroke('s0')] }, 'Paper.pdf')
	const net = twoDevices(text, 5)
	const vault = fakeVault()
	const pdf = vault.pdf('Paper.pdf')
	vault.put('Paper.pdf.annotations.md', text)
	const store = CompanionStore.open(vault.app as never, pdf as never, source as never)
	await store.ready
	const view = new PdfLive({ sync: { engine: null, onChange: () => () => {} } } as never, { live: null } as never)
	view.shown({ path: 'Paper.pdf', basename: 'Paper' } as never, { store } as never)
	let live: LiveText | null = null
	const link: LiveLink = { changed: () => live?.changed(), awareness: net.a.awareness, readOnly: false }
	view.liveAttach(link)
	const bound = throwingView({ text: () => view.liveText(), incoming: (t) => view.liveIncoming(t), sent: (t) => view.liveSent(t), failing: (now) => view.liveFailing(now) })
	live = new LiveText(net.a.note, bound.view)
	const his = (id: string) => {
		const content = net.b.doc.getText('content')
		content.insert(content.toString().indexOf('\n```', content.toString().indexOf('oxidian-pdf')) + 1, `${JSON.stringify(stroke(id))}\n`)
	}
	const inNote = (id: string) => net.a.doc.getText('content').toString().includes(`"${id}"`)
	return { store, view, his, inNote, throws: bound.throws, sent: () => net.b.doc.getText('content').toString() }
}

test('told after five seconds, once, in the PDF\'s name; gone as soon as it works again', async () => {
	const said = spyOn(console, 'error').mockImplementation(() => {})
	const timers = heldTimers(toldAfter)
	try {
		const { store, view, his, inNote, throws, sent } = await opened()
		throws.add('before a text is taken in')
		his('his1')
		await until(() => inNote('his1'))
		expect(notices).toEqual([])
		expect(timers.run()).toBe(1)
		await until(() => notices.length > 0)
		expect(notices).toEqual([{ message: "Oxidian: Paper can't be saved right now. Copy what you've changed since, then close it and open it again.", shown: true }])
		throws.clear()
		store.add(stroke('hers'))
		await until(() => sent().includes('"hers"'))
		expect(sent()).toContain('"his1"')
		expect(notices.map(({ shown }) => shown)).toEqual([false])
		await view.closed()
		expect(notices).toHaveLength(1)
	} finally {
		timers.stop()
		said.mockRestore()
	}
})

test('closed while her annotation reaches nobody: told at once; with nothing changed here, not', async () => {
	const said = spyOn(console, 'error').mockImplementation(() => {})
	try {
		for (const changed of [true, false]) {
			notices.length = 0
			const { store, view, his, inNote, throws } = await opened()
			throws.add('before a text is taken in')
			his('his1')
			await until(() => inNote('his1'))
			if (changed) store.add(stroke('hers'))
			await view.closed()
			expect(notices.map(({ message }) => message)).toEqual(changed ? ['Oxidian: “Paper” couldn’t be saved as it closed, so your latest changes aren’t in the note.'] : [])
		}
	} finally {
		said.mockRestore()
	}
})
