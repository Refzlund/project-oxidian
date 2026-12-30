/*
	──────────────────────────────
	   Copies of Private notes that others see
	──────────────────────────────
	Files that look like backups or copies of ones that this person marked Private, and that others see. Their person is asked about them in one
	notice, once on each device; where files are still to come down, at each start until all are here. Which files those are says the sync client (`copiesOthersSee`, packages/sync-client/src/open-copies.ts).

	→ KEY: only a question. A file is made Private by the person's press, by the same mark as in the Sharing view, and nothing else is changed.
	  What they leave stays as it is. Only a button answers: a notice that is closed otherwise comes again at the next start.
*/

import { markedText, whyNotMarked } from './wording'

/** A file that looks like a copy: its name is all that's shown of it. */
export interface OpenCopy {
	fileId: string
	path: string
}

/** What this device keeps: the files its person chose to leave, while others aren't answered yet; `true`: there is nothing left to ask. */
export type CopiesAsked = true | string[]

export interface OpenCopiesPorts {
	asked(): CopiesAsked
	setAsked(now: CopiesAsked): void
	/** Whether sync is through, but for files that may still have to come down: what others see can be told then. */
	isReady(): boolean
	/** Whether sync waits for none that is to be here: one that isn't yet can't be looked at. */
	isWhole(): boolean
	/** @param left - those that are answered already. @returns some of them, and whether there are more */
	find(left: readonly string[]): Promise<{ copies: OpenCopy[]; isMore: boolean }>
	/** Shows the notice. Once all of them have their answer, `answered` is to be called. */
	show(copies: readonly OpenCopy[], isMore: boolean): void
}

export class OpenCopies {
	private hasLooked = false
	/** Whether sync waited for no file at the last look. */
	private sawAll = false

	constructor(private readonly ports: OpenCopiesPorts) {}

	/**
	 * @description Looks for them, and asks the person if there are any. Once in a start, as soon as sync is through; at the next one again if it failed, if
	 *   not all of them were answered, or if files were still to come.
	 * → KEY: it doesn't wait for those: over one that never comes, nobody would ever be asked.
	 * @throws what the server or the disk answered
	 */
	async look(): Promise<void> {
		const { ports } = this
		const asked = ports.asked()
		if (this.hasLooked || asked === true || !ports.isReady()) return
		this.hasLooked = true
		this.sawAll = ports.isWhole()
		const { copies, isMore } = await ports.find(asked)
		if (copies.length) ports.show(copies, isMore)
		else this.nothingLeft()
	}

	/** All that the notice named have their answer. Where there are more, those are looked for now. */
	async answered(isMore: boolean): Promise<void> {
		if (!isMore) return this.nothingLeft()
		this.hasLooked = false
		await this.look()
	}

	/** There is nothing left to ask, on this device for good if sync waited for no file. */
	private nothingLeft(): void {
		if (this.sawAll) this.ports.setAsked(true)
	}
}

export const openCopiesIntro = (count: number): string =>
	count === 1 ? 'This file looks like a backup of a note that you marked Private, and others can see it:' : 'These files look like backups of notes that you marked Private, and others can see them:'

/** Under the files, where there are more of them. */
export const moreCopiesText = (count: number): string => `There are more than these ${count}. You’re asked about the others once you’ve answered for these.`

/** What is said once all have their answer; null: none was made Private. */
export const madePrivateText = (made: readonly OpenCopy[]): string | null => (!made.length ? null : made.length === 1 ? markedText(`“${made[0].path}”`) : `${made.length} files are Private now.`)

export interface OpenCopiesActions {
	/** Marks one Private; it throws when that didn't work. */
	makePrivate(copy: OpenCopy): Promise<void>
	leave(copy: OpenCopy): void
	/** Says why a file isn't Private. */
	failed(message: string): void
	/** Every file has its answer. @param made - those that are Private now */
	done(made: readonly OpenCopy[]): void
}

/**
 * @description The notice's content: each file with both answers, and both for all of them. An answered file says so in its buttons' place.
 * → KEY: a click in it that is on no button does nothing. It would close the notice, for somebody who only wanted to see the file.
 * @param isMore - there are others that aren't named here
 */
export function openCopiesBody(copies: readonly OpenCopy[], isMore: boolean, actions: OpenCopiesActions): HTMLElement {
	const body = document.createElement('div')
	body.addEventListener('click', (event) => event.stopPropagation())
	const add = <K extends keyof HTMLElementTagNameMap>(to: Node, tag: K, words = '', cls = ''): HTMLElementTagNameMap[K] => {
		const el = to.appendChild(document.createElement(tag))
		el.textContent = words
		el.className = cls
		return el
	}
	const button = (to: Node, words: string, run: () => void, cls = ''): HTMLButtonElement => {
		const el = add(to, 'button', words, cls)
		el.addEventListener('click', run)
		return el
	}
	const open = new Map<OpenCopy, { answers: HTMLElement; buttons: HTMLButtonElement[] }>()
	const made: OpenCopy[] = []
	const answered = (copy: OpenCopy, words: string) => {
		const row = open.get(copy)
		if (!row) return
		row.answers.textContent = words
		open.delete(copy)
		if (!open.size) actions.done(made)
	}
	const leave = (copy: OpenCopy) => {
		actions.leave(copy)
		answered(copy, 'Left as it is.')
	}
	/** One after the other: there may be fifty. What failed is said once, and those stay to be answered. */
	const makePrivate = async (those: readonly OpenCopy[]) => {
		const buttons = [...those.flatMap((copy) => open.get(copy)?.buttons ?? []), ...all]
		for (const each of buttons) each.disabled = true
		let [failed, why] = [0, '']
		for (const copy of those) {
			try {
				await actions.makePrivate(copy)
				made.push(copy)
				answered(copy, 'Private now.')
			} catch (e) {
				failed++
				why = whyNotMarked(e)
			}
		}
		for (const each of buttons) each.disabled = false
		if (failed) actions.failed(`${failed === 1 ? 'One file is' : `${failed} files are`} NOT Private: that didn’t work (${why}). Others see ${failed === 1 ? 'it' : 'them'} as before. Please try again.`)
	}

	add(body, 'div', openCopiesIntro(copies.length))
	const list = add(body, 'div', '', 'oxidian-open-copies')
	const isOne = copies.length === 1
	for (const copy of copies) {
		const row = add(list, 'div')
		add(row, 'div', copy.path, 'oxidian-open-copies-path')
		const answers = add(row, 'div', '', 'oxidian-open-copies-answers')
		open.set(copy, { answers, buttons: isOne ? [] : [button(answers, 'Make Private', () => void makePrivate([copy])), button(answers, 'Leave it', () => leave(copy))] })
	}
	if (isMore) add(body, 'div', moreCopiesText(copies.length))
	const both = add(body, 'div', '', 'oxidian-open-copies-answers')
	const all = [
		button(both, isOne ? 'Make it Private' : 'Make them Private', () => void makePrivate([...open.keys()]), 'mod-cta'),
		button(both, isOne ? 'Leave it' : 'Leave them', () => [...open.keys()].forEach(leave))
	]
	return body
}
