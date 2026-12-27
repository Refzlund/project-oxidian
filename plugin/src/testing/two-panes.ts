import { until } from '../../../server/tests/harness'
import { quitObsidian } from './quit'
import { byProgram, savesOfTwoPanes, slowly, twoPanes, type SlowKind, type SlowPane, type SlowSave, type Three } from './slow-disk'
import { olderObsidian, saveWaits } from './text-file-view'

/*
	──────────────────────────────
	  What another pane did, read late
	──────────────────────────────
	A note live in two panes of hers, where one of them reads, saves or closes later than the other goes on: what he takes out
	doesn't come back, and what a program or she put in doesn't go. And the last save of a tab that is closed, as Obsidian quits
	(`slow-disk.ts`).
*/

const writing = ({ hers }: Three) => until(() => hers.disk.waiting.includes('view writes'))

export const readsOfTwoPanes: readonly SlowSave[] = [
	{
		when: 'one of her two panes couldn’t read a program’s change, the other took it in, he takes that out again',
		async act(three, { put }) {
			const { his, one, two, shown } = await twoPanes(three)
			const { disk } = three.hers
			disk.failReads = 1
			disk.program((text) => put(text, 'his1'))
			await until(() => [his, one, two].every((pane) => pane.has('his1')))
			his.remove('his1')
			await shown('his1', false)
		},
		kept: []
	},
	{
		when: 'one of her two panes saves slowly as a program adds something, the other takes it in, he takes that out again',
		async act(three, { put }) {
			const { his, one, two, shown } = await twoPanes(three)
			const { disk } = three.hers
			disk.hold()
			two.add('hers1')
			await until(() => his.has('hers1') && one.has('hers1'))
			const saving = two.view.save()
			await writing(three)
			disk.program((text) => put(text, 'his1'))
			disk.letGo()
			disk.hold()
			await until(() => his.has('his1') && two.has('his1'))
			his.remove('his1')
			await shown('his1', false)
			disk.letGo()
			await saving
		},
		kept: ['hers1']
	},
	{
		when: 'one of her two panes saves slowly, the other reads that before the save says it is done, he had taken it out',
		async act(three) {
			const { his, one, two, shown } = await twoPanes(three)
			const { disk } = three.hers
			disk.hold()
			disk.saysSo = saveWaits
			two.add('hers1')
			await until(() => his.has('hers1') && one.has('hers1'))
			const saving = two.view.save()
			await writing(three)
			his.remove('hers1')
			await shown('hers1', false)
			disk.letGo()
			await saving
			disk.saysSo = 0
		},
		kept: []
	},
	{
		when: 'one of her two panes can’t send what she makes there, and saves it: the other takes that in from the file',
		async act(three) {
			const { his, one } = await twoPanes(three)
			const view = one.view as unknown as { liveText(): string }
			view.liveText = () => {
				throw new Error('made up: it can’t be written out')
			}
			one.add('hers1')
			await one.view.save()
			await until(() => his.has('hers1'))
			Reflect.deleteProperty(view, 'liveText')
		},
		kept: ['hers1']
	},
	{
		when: 'one of her two panes is let go of by sync, she makes something there: the other takes that in from the file',
		async act(three) {
			const { his, one } = await twoPanes(three)
			;(one.view as unknown as { liveAttach(link: null): void }).liveAttach(null)
			one.add('hers1')
			await one.view.save()
			await until(() => his.has('hers1'))
		},
		kept: ['hers1']
	},
	{
		when: 'one of her two panes closed, its last save slow, he takes out what that has, and a program writes right after it',
		async act(three) {
			const { his, one, two, shown } = await twoPanes(three)
			const { disk } = three.hers
			disk.hold()
			his.add('his1')
			await shown('his1')
			const closed = three.hers.close(one)
			await writing(three)
			his.remove('his1')
			await until(() => !two.has('his1'))
			disk.programNext()
			disk.letGo()
			await closed
		},
		kept: [byProgram]
	},
	{
		when: 'one of her two panes missed a program’s change and closes with nothing to write, a program writes again',
		async act(three, { put }) {
			const { his, one, two, shown } = await twoPanes(three)
			const { disk } = three.hers
			// (The note as a view saves it, so that it is the same again once that is out.)
			his.add('his2')
			await shown('his2')
			his.remove('his2')
			await shown('his2', false)
			await one.view.save()
			await Bun.sleep(saveWaits * 1.5)
			disk.failReads = 1
			disk.program((text) => put(text, 'his1'))
			await until(() => [his, one, two].every((pane) => pane.has('his1')))
			his.remove('his1')
			await shown('his1', false)
			await three.hers.close(one)
			disk.program()
		},
		kept: [byProgram]
	},
	{
		when: 'one of her two panes missed a program’s change, the other took it in and saves slowly, he takes it out',
		async act(three, { put }) {
			const { his, one, two, shown } = await twoPanes(three)
			const { disk } = three.hers
			disk.failReads = 1
			disk.program((text) => put(text, 'his1'))
			await until(() => [his, one, two].every((pane) => pane.has('his1')))
			disk.hold()
			two.add('hers1')
			await until(() => his.has('hers1') && one.has('hers1'))
			const saving = two.view.save()
			await writing(three)
			his.remove('his1')
			await shown('his1', false)
			disk.letGo()
			await saving
		},
		kept: ['hers1']
	},
	{
		when: 'one of her two panes went on to a note that isn’t synced yet, and closed, a program takes out what he had added',
		async act(three, { put }) {
			const { his, one, two, shown } = await twoPanes(three)
			const { disk } = three.hers
			disk.program((text) => put(text, 'his1'))
			await until(() => [his, one, two].every((pane) => pane.has('his1')))
			await Bun.sleep(saveWaits * 1.5)
			const had = disk.text()
			his.add('his2')
			await shown('his2')
			await Promise.all([one.view.save(), two.view.save()])
			await three.hers.goesOn(one, 'hers1')
			await three.hers.close(one)
			await Bun.sleep(50)
			disk.program(() => had)
			await until(() => !his.has('his2'))
		},
		kept: ['his1']
	},
	{
		when: 'the one of her two panes that she made something in closes, just as a program writes',
		async act(three) {
			const { one, two } = await twoPanes(three)
			one.add('hers1')
			await until(() => two.has('hers1'))
			const closed = three.hers.close(one)
			three.hers.disk.program()
			await closed
		},
		kept: ['hers1', byProgram]
	},
	{
		when: 'one of her two panes saves, a program writes right after it, and the other pane closes meanwhile',
		async act(three) {
			const { one, two } = await twoPanes(three)
			one.add('hers1')
			await until(() => two.has('hers1'))
			three.hers.disk.programNext()
			const saving = one.view.save()
			await Promise.all([saving, three.hers.close(two)])
		},
		kept: ['hers1', byProgram]
	},
	{
		when: 'in an older Obsidian, one of her two panes saves slowly, he takes out what that still has',
		async act(three, kind) {
			olderObsidian.on = true
			await savesOfTwoPanes[0].act(three, kind).finally(() => (olderObsidian.on = false))
		},
		kept: []
	},
	{
		when: 'in an older Obsidian, she makes one more while one of her two panes saves the first, then the other pane saves',
		async act(three) {
			const { his, one, two } = await twoPanes(three)
			const { disk } = three.hers
			olderObsidian.on = true
			try {
				await Bun.sleep(saveWaits * 1.5)
				one.add('hers1')
				await until(() => two.has('hers1') && his.has('hers1'))
				disk.hold()
				const first = one.view.save()
				await writing(three)
				one.add('hers2')
				await until(() => two.has('hers2') && his.has('hers2'))
				const second = two.view.save()
				await until(() => disk.waiting.length === 2)
				disk.letGo()
				await Promise.all([first, second])
			} finally {
				olderObsidian.on = false
			}
		},
		kept: ['hers1', 'hers2']
	},
	{
		when: 'a program writes, and she opens it in a second pane and closes that again before it has read the file',
		async act({ hers }) {
			await hers.open()
			await Bun.sleep(saveWaits * 1.5)
			hers.disk.program()
			await hers.close(await hers.open())
		},
		kept: [byProgram]
	},
	{
		when: 'she makes something in one of her two panes, takes it back and closes that, its save slow, a program writes, and he takes out what wasn’t in the file yet',
		async act(three) {
			const { his, one, two, shown } = await twoPanes(three)
			const { disk } = three.hers
			await Bun.sleep(saveWaits * 1.5)
			his.add('his1')
			await shown('his1')
			await Bun.sleep(30)
			disk.hold()
			two.add('hers1')
			two.remove('hers1')
			const closed = three.hers.close(two)
			await writing(three)
			disk.program()
			his.remove('his1')
			await until(() => !one.has('his1'))
			disk.letGo()
			await closed
		},
		kept: [byProgram]
	},
	...[0, 2].map((ms) => ({
		when: `one of her two panes saves, and ${ms ? 'a moment later' : 'right after it'} a program writes that had read the file before that`,
		async act(three: Three) {
			const { his, one, two } = await twoPanes(three)
			const { disk } = three.hers
			const had = disk.text()
			one.add('hers1')
			await until(() => his.has('hers1') && two.has('hers1'))
			if (!ms) disk.programNext(() => `${had}\n${byProgram}\n`)
			await one.view.save()
			await Bun.sleep(ms)
			if (ms) disk.program(() => `${had}\n${byProgram}\n`)
		},
		kept: ['hers1', byProgram]
	})),
	{
		when: 'a program writes with an older text just before she closes it, and that is in the file before sync gets to it',
		async act({ his, hers }) {
			const [hisPane, pane] = [await his.open(), await hers.open()]
			await Bun.sleep(saveWaits * 1.5)
			const older = hers.disk.text()
			pane.add('hers1')
			await pane.view.save()
			await Bun.sleep(30)
			pane.add('hers2')
			await until(() => hisPane.has('hers2'))
			const done = hers.syncBusy()
			hers.disk.program(() => `${older}\n${byProgram}\n`)
			await hers.close(pane)
			await until(() => hers.disk.text().includes('hers1') && hers.disk.text().includes(byProgram))
			done()
		},
		kept: ['hers1', 'hers2', byProgram]
	}
]

/** The note open as Markdown beside its own view: the two know of each other's saves. */
export const besideMarkdown: readonly SlowSave[] = [
	{
		when: 'open as Markdown too, whose save is slow, he takes out what that still has',
		async act(three) {
			const { his, hers } = three
			const [hisPane, text, pane] = [await his.open(), await hers.markdown(), await hers.open()]
			hers.disk.hold()
			hisPane.add('his1')
			await until(() => pane.has('his1') && text.getViewData().includes('his1'))
			const saving = text.save()
			await writing(three)
			hisPane.remove('his1')
			await until(() => !pane.has('his1') && !text.getViewData().includes('his1'))
			hers.disk.letGo()
			await saving
		},
		kept: []
	},
	{
		when: 'open as Markdown too, its own save slow, he takes out what that still has',
		async act(three) {
			const { his, hers } = three
			const [hisPane, text, pane] = [await his.open(), await hers.markdown(), await hers.open()]
			hers.disk.hold()
			hisPane.add('his1')
			await until(() => pane.has('his1') && text.getViewData().includes('his1'))
			const saving = pane.view.save()
			await writing(three)
			hisPane.remove('his1')
			await until(() => !pane.has('his1') && !text.getViewData().includes('his1'))
			hers.disk.letGo()
			await saving
		},
		kept: []
	},
	{
		when: 'closed and opened again beside it as Markdown, he puts back what was there before, and a program writes',
		async act({ his, hers }) {
			const [hisPane, text, one] = [await his.open(), await hers.markdown(), await hers.open()]
			hisPane.add('his1')
			await until(() => one.has('his1'))
			await one.view.save()
			await hers.close(one)
			hisPane.remove('his1')
			await until(() => !text.getViewData().includes('his1'))
			await text.save()
			await until(() => !hers.disk.text().includes('his1'))
			const again = await hers.open()
			hisPane.add('his1')
			await until(() => again.has('his1'))
			hers.disk.program()
		},
		kept: ['his1', byProgram]
	},
	{
		when: 'open as Markdown too, whose save fails, and a program puts that very text into the file long after he took it out',
		async act({ his, hers }) {
			const [hisPane, text, pane] = [await his.open(), await hers.markdown(), await hers.open()]
			hisPane.add('his1')
			await until(() => pane.has('his1') && text.getViewData().includes('his1'))
			hers.disk.busy = true
			const failed = text.getViewData()
			await text.save().catch(() => {})
			hisPane.remove('his1')
			await until(() => !pane.has('his1') && !text.getViewData().includes('his1'))
			await Bun.sleep(saveWaits * 3)
			hers.disk.busy = false
			hers.disk.program(() => failed)
			await until(() => hisPane.has('his1'))
		},
		kept: ['his1']
	}
]

/** Every order of so many panes. */
const orders = (panes: number[]): number[][] => (panes.length < 2 ? [panes] : panes.flatMap((first) => orders(panes.filter((one) => one !== first)).map((rest) => [first, ...rest])))

/**
 * She closes all her panes of the note at once, one to three in every order, with a change not saved yet, something typed into
 * the last just as it closes, and one of his things taken out just before that; or with nothing typed, and that change taken out again. Their saves land one by one as they are made, all
 * at the end, or the first ones only once the last pane is closing.
 * @returns what came of each that isn't as they left it, and where a conflict copy was made: nobody else changed anything
 */
export async function allClosedAtOnce(kind: SlowKind): Promise<string[]> {
	const wrong: string[] = []
	const games = [[0], [0, 1], [0, 1, 2]].flatMap(orders).flatMap((order) => (['as they come', 'at the end', 'as the last one closes'] as const).flatMap((landing) => (['types', 'takes hers out'] as const).map((does) => ({ order, landing, does }))))
	const play = ({ order, landing, does }: (typeof games)[number]) =>
		slowly(kind, async ({ his, hers, settle, have, copies }) => {
			const hisPane = await his.open()
			const panes: SlowPane[] = []
			for (const _ of order) panes.push(await hers.open())
			hisPane.add('his1')
			await until(() => panes.every((pane) => pane.has('his1')))
			await Promise.all(panes.map((pane) => pane.view.save()))
			await Bun.sleep(saveWaits * 1.5)
			panes[0].add('hers1')
			await until(() => panes.every((pane) => pane.has('hers1')))
			if (landing !== 'as they come') hers.disk.hold()
			const last = panes[order.at(-1)!]
			const closed: Promise<void>[] = []
			for (const one of order) {
				if (panes[one] === last) {
					last.remove(does === 'types' ? 'his1' : 'hers1')
					if (does === 'types') last.add('hers2')
				}
				closed.push(hers.close(panes[one]))
				if (panes[one] === last && landing === 'as the last one closes') hers.disk.letGo()
			}
			if (landing === 'at the end') {
				await Bun.sleep(50)
				hers.disk.letGo()
			}
			await Promise.all(closed)
			await Bun.sleep(saveWaits * 3)
			await settle()
			const game = `closed ${order.join()}, saves ${landing}, ${does}`
			for (const [who, names] of Object.entries(have())) if (names.join() !== (does === 'types' ? 'first,hers1,hers2' : 'first,his1')) wrong.push(`${game}: ${who} has ${names.join()}`)
			wrong.push(...copies().map((copy) => `${game}: ${copy}`))
		})
	while (games.length) await Promise.all(games.splice(0, 9).map(play))
	return wrong
}

/** Where the note is closed with something of hers in it, not live, as another program holds its file. */
async function closedHeld(kind: SlowKind, then: (hers: Three['hers'], closed: Promise<void>) => Promise<void>): Promise<string[]> {
	let names: string[] = []
	await slowly(kind, async ({ hers }) => {
		const pane = await hers.open(false)
		pane.add('hers1')
		hers.disk.busy = true
		await then(hers, hers.close(pane))
		names = [...kind.names(hers.disk.text())].sort()
	})
	return names
}

/** The note is closed, its last save failed, and Obsidian quits while the one after it is being written: what is in the file once Obsidian is gone. */
export const quitWhileSaving = (kind: SlowKind) =>
	closedHeld(kind, async ({ disk }, closed) => {
		await closed
		disk.busy = false
		disk.hold()
		await until(() => disk.waiting.includes('view writes'))
		const quits = quitObsidian().then(() => (gone = true))
		let gone = false
		await Bun.sleep(100)
		if (gone) throw new Error('Obsidian quit without waiting for the save')
		disk.letGo()
		await quits
	})

/** Obsidian quits while the last save of a closed tab is still being tried, the file free a moment later: what is in it as Obsidian goes. */
export const quitWhileClosing = async (kind: SlowKind): Promise<string[]> => {
	let atQuit: string[] = []
	await closedHeld(kind, async ({ disk }, closed) => {
		await Bun.sleep(5)
		const quits = quitObsidian()
		disk.busy = false
		await quits
		atQuit = [...kind.names(disk.text())].sort()
		await closed
	})
	return atQuit
}

/** Obsidian quits while something is still being typed in the open note, no change of it yet (`types`): what is in the file as it goes. */
export async function quitWhileTyping(kind: SlowKind, live: boolean): Promise<string[]> {
	let names: string[] = []
	await slowly(kind, async ({ hers }) => {
		const pane = await hers.open(live)
		pane.types('hers1')
		await quitObsidian([pane.view])
		names = [...kind.names(hers.disk.text())].sort()
	})
	return names
}

/** Closed, its last save failed, and the note's file is another one by the time of the next try. */
export const closedThenReplaced = (kind: SlowKind, file: (pane: never) => { deleted?: boolean }) =>
	slowly(kind, async ({ hers }) => {
		const pane = await hers.open(false)
		pane.add('hers1')
		hers.disk.busy = true
		const its = file(pane.view as never)
		await hers.close(pane)
		hers.disk.busy = false
		its.deleted = true
		await Bun.sleep(saveWaits * 4)
	})
