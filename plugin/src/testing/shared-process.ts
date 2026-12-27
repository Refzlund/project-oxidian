/*
	──────────────────────────────
	  Test files share one process
	──────────────────────────────
	`bun test` runs a folder's files in one process: what one puts on the page, the next one finds there, and a module one has loaded is
	loaded for all of them.
*/

/**
 * @description Puts something on an object that every test file has, such as the page or one of its elements, for as long as it is needed.
 * @returns takes it off again, and puts back what was there (for `onTestFinished` or `afterAll`)
 */
export function lend(to: object, what: Record<string, unknown>): () => void {
	const before = Object.keys(what).map((name) => [name, Object.getOwnPropertyDescriptor(to, name)] as const)
	for (const [name, value] of Object.entries(what)) Object.defineProperty(to, name, { value, writable: true, enumerable: true, configurable: true })
	return () => {
		for (const [name, was] of before) {
			if (was) Object.defineProperty(to, name, was)
			else Reflect.deleteProperty(to, name)
		}
	}
}

/**
 * @description Loads a module once more, by its path from the plugin's `src` folder: for a class in it that is made from one of Obsidian's as it
 *   loads, which keeps the stand-in of the test file that loaded it first.
 */
export const loadAnew = <T>(path: string): Promise<T> => import(`${new URL(`../${path}`, import.meta.url).href}?anew`)
