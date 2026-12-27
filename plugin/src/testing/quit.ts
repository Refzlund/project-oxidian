import { registerQuitSaves } from '../shared/quit-saves'

/** Asked as Obsidian quits, given somewhere to hand what it must wait for (`Tasks`). */
type QuitHandler = (tasks: { addPromise(promise: Promise<unknown>): void }) => void

/**
 * Obsidian quitting with `panes` open: it begins its own saves of them, then asks whoever listens for `quit`, and waits
 * for all of that. Nothing is closed, and nothing that waits runs any more.
 */
export async function quitObsidian(panes: { save(): Promise<void> }[] = []): Promise<void> {
	const handlers: QuitHandler[] = []
	const workspace = {
		on: (name: string, handler: QuitHandler) => (name === 'quit' && handlers.push(handler), {}),
		iterateAllLeaves: (each: (leaf: { view: unknown }) => void) => panes.forEach((view) => each({ view }))
	}
	registerQuitSaves({ app: { workspace }, registerEvent() {}, registerDomEvent() {} } as never)
	const waits: Promise<unknown>[] = panes.map((pane) => pane.save())
	for (const handler of handlers) handler({ addPromise: (promise) => void waits.push(promise) })
	await Promise.all(waits)
}
