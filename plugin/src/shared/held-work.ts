/*
	──────────────────────────────
	   Work that is held in memory
	──────────────────────────────
	Whoever holds something a person made that isn't saved yet, or does something for them that must not be cut short,
	says so here: pages moved about but not applied, a chart before *Done*, a reply before *Send*, an import under way. What
	would throw it away without asking asks here first, such as Oxidian starting itself anew after an update.

	→ KEY: it is said by who holds it, never told from the page. Of what stands in a tab that isn't in front, or in no field
	  at all, the page shows nothing.
	→ What saves itself as it is typed, or as its field is left, isn't held: the field having the focus tells of it
	  (`in-use.ts`). What an open view hasn't written yet is said in `quit-saves.ts`, which can save it too.
	→ GOTCHA: `held-work.test.ts` lists every dialog and every place with a field, and what each of them is. A new one fails it until
	  it is said there. What is kept in a variable, a Map or a timer alone it can't see: whoever writes that says so here unasked.
*/
import type { Modal } from 'obsidian'

/** What is held, in words, by who holds it. */
const held = new Map<() => boolean, string>()

/**
 * Says that something is held for as long as `holds` says so, until the function given back is called.
 * @param what - what it is, in words
 * @param holds - whether there is anything now; left out: until it's ended
 */
export function holdsWork(what: string, holds: () => boolean = () => true): () => void {
	// (One of its own each time: two may be told of by the same function.)
	const asked = () => holds()
	held.set(asked, what)
	return () => void held.delete(asked)
}

/** For how long something that was cut is held: whoever left it for the night, or over a weekend, finds it as it was. */
export const CUT_MS = 3 * 24 * 60 * 60_000

/**
 * What was cut is held until it's pasted, but not for ever, as it may never be: for `CUT_MS` from when it's first asked for, which is
 * when nobody has been there for a while. The clipboard keeps the words; what is held is what only Oxidian knows of them.
 * @param what - what it is, in words
 * @param cut - the cut that waits to be pasted, each one an object of its own; null when none does
 */
export function holdsCut(what: string, cut: () => object | null | undefined): () => void {
	let seen: object | null = null
	let since = 0
	return holdsWork(what, () => {
		const now = cut() ?? null
		if (now !== seen) [seen, since] = [now, Date.now()]
		return seen !== null && Date.now() - since < CUT_MS
	})
}

/** What is held now, in words; empty when nothing is. */
export const workHeld = (): string[] => [...held].filter(([holds]) => holds()).map(([, what]) => what)

/**
 * A dialog holds what is chosen and typed in it until it closes. To be called as it opens, once its `onClose` is set.
 * @param what - what it is, in words
 */
export function holdsWhileOpen(modal: Pick<Modal, 'containerEl' | 'onClose'>, what: string): void {
	const { onClose } = modal
	// (Gone from the page it is closed, whatever became of `onClose` since.)
	const end = holdsWork(what, () => modal.containerEl?.isConnected !== false)
	modal.onClose = function (this: Modal) {
		end()
		return onClose?.call(modal)
	}
}

/**
 * Runs what must not be cut short.
 * @param what - what it is, in words
 * @returns what `run` returns
 * @throws what `run` throws
 */
export async function whileWorking<T>(what: string, run: () => Promise<T>): Promise<T> {
	const end = holdsWork(what)
	try {
		return await run()
	} finally {
		end()
	}
}
