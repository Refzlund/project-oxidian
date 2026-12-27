import { doc as page } from './obsidian-dom'

/*
	The page a real Markdown editor stands on (`markdown-pane.ts`), as the globals Obsidian's window gives it. Imported for that,
	before anything that loads the editor.
*/

const window = page.defaultView!
Object.assign(globalThis, {
	window,
	document: page,
	navigator: window.navigator,
	MutationObserver: (window as never as typeof globalThis).MutationObserver,
	getComputedStyle: window.getComputedStyle.bind(window),
	requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
	cancelAnimationFrame: clearTimeout
})
// (One clock for all, so a test can hold it.)
Object.assign(window, { setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args), clearTimeout: (timer: never) => globalThis.clearTimeout(timer) })
