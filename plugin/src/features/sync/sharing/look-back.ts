/*
	──────────────────────────────
	   Private folders with nothing in them
	──────────────────────────────
	A folder marked Private may have nothing in it any more: emptied, deleted, or under another name. Its person is asked about all of
	those in one notice, once on each device, by what the server says of them (`lookBack`, server/src/core/look-back.ts).

	→ KEY: only a question. A folder is made Private by the person's press, and nothing is opened, moved or unmarked here.
*/

import type { LeftMark } from '@oxidian/protocol'
import { filesIn, findNode, type FolderNode } from './tree'
import { markedText, standsAs, wentOnText, whyNotMarked } from './wording'

/** So many folders are named in the notice; the Sharing view has them all. */
const NAMED = 5

/** A folder to make Private, and the files that is for (`LeftMark.files`). */
export type Offer = { folder: string; files: readonly string[] }

/** What the notice says, a line for each folder. */
export interface LookBackText {
	intro: string
	/** `offer`: the folder to offer to make Private. Those that have one come first. */
	folders: { text: string; offer: Offer | null }[]
	more: string | null
	ask: string
}

export function lookBackText(marks: readonly LeftMark[]): LookBackText {
	const one = marks.length === 1
	const rest = marks.length - NAMED
	const folders = [...marks.filter((mark) => mark.now), ...marks.filter((mark) => !mark.now)]
	return {
		intro: one ? 'A folder you marked Private has nothing in it any more:' : `${marks.length} folders you marked Private have nothing in them any more:`,
		folders: folders.slice(0, NAMED).map(({ folder, now, files }) => (now ? { text: `“${folder}”. Its files seem to be in “${now}” now, which isn’t marked Private.`, offer: { folder: now, files } } : { text: `“${folder}”`, offer: null })),
		more: rest > 0 ? `and ${rest} more` : null,
		ask: `${one ? 'If it has another name now, you can make that folder' : 'If they have other names now, you can make those folders'} Private in the Sharing view. Otherwise there’s nothing to do.`
	}
}

export interface LookBackPorts {
	/** Whether this device's person has seen to it already, or there was nothing to ask; `setAsked` remembers it. */
	asked(): boolean
	setAsked(): void
	marks(): Promise<LeftMark[]>
	/** Whether a folder is on this device's disk. */
	isHere(folder: string): Promise<boolean>
	/** Shows the notice until the person closes it: `setAsked` is to be called then. (After a press only, what else it asks isn't answered yet.) */
	show(text: LookBackText): void
}

export class LookBack {
	private hasLooked = false

	constructor(private readonly ports: LookBackPorts) {}

	/**
	 * @description Asks the server, and the person if there is something to ask. Once in a start, however that goes; at the next one again
	 *   if it failed, also at a server that doesn't know the question yet, or if the person hasn't closed the notice.
	 * @throws what the server or the disk answered
	 */
	async look(): Promise<void> {
		const { ports } = this
		if (this.hasLooked || ports.asked()) return
		this.hasLooked = true
		const ask: LeftMark[] = []
		// (One that is there, empty, and whose files are nowhere else is only an empty folder.)
		for (const mark of await ports.marks()) if (mark.now || !(await ports.isHere(mark.folder))) ask.push(mark)
		if (ask.length) ports.show(lookBackText(ask))
		else ports.setAsked()
	}
}

/**
 * @description Makes a folder Private at the person's press: the one the notice names, if most of the files it was named for are in it still.
 * @param ports - `tree`: the Sharing view's, asked for anew. `mark`: marks a folder Private; it throws when that didn't work
 * @returns what to say of it, and whether it is Private now
 */
export async function makePrivate({ folder, files }: Offer, ports: { tree(): Promise<FolderNode>; mark(folder: string): Promise<void> }): Promise<{ text: string; isPrivate: boolean }> {
	const name = `“${folder}”`
	try {
		const there = findNode(await ports.tree(), folder)
		const still = there?.kind === 'folder' ? filesIn(there).filter((file) => files.includes(file.fileId)) : []
		if (there?.kind !== 'folder' || still.length * 2 <= files.length) return { text: wentOnText(name), isPrivate: false }
		await ports.mark(folder)
		return { text: markedText(name) + (there.counts.others.size ? ' Other people’s files in it stay as their owners set them.' : ''), isPrivate: true }
	} catch (e) {
		// RECOVER: said to the person, by how the folder stands now.
		const [text, stays] = standsAs(await ports.tree().catch(() => null), { path: folder, name }, whyNotMarked(e))
		return { text, isPrivate: !stays }
	}
}

/** What the notice's buttons do; each stops the click, which would close the notice. */
export interface LookBackActions {
	makePrivate(offer: Offer): ReturnType<typeof makePrivate>
	/** Says why a folder isn't Private. */
	failed(message: string): void
	openSharing(): void
}

/** The notice's content. A folder made Private says so in its button's place. */
export function lookBackBody(text: LookBackText, actions: LookBackActions): DocumentFragment {
	const body = document.createDocumentFragment()
	const add = (tag: 'div' | 'button', words: string): HTMLElement => {
		const el = body.appendChild(document.createElement(tag))
		el.textContent = words
		return el
	}
	const onPress = (button: HTMLElement, run: () => void) =>
		button.addEventListener('click', (event) => {
			event.stopPropagation()
			run()
		})

	add('div', text.intro)
	for (const { text: line, offer } of text.folders) {
		add('div', line)
		if (!offer) continue
		const button = add('button', `Make “${offer.folder}” Private`) as HTMLButtonElement
		onPress(button, () => {
			button.disabled = true
			void actions.makePrivate(offer).then(({ text, isPrivate }) => {
				button.disabled = false
				if (!isPrivate) return actions.failed(text)
				const done = document.createElement('div')
				done.textContent = text
				button.replaceWith(done)
			})
		})
	}
	if (text.more) add('div', text.more)
	add('div', text.ask)
	onPress(add('button', 'Open the Sharing view'), actions.openSharing)
	return body
}
