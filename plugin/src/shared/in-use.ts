/*
	──────────────────────────────
	   Whether Obsidian is in use
	──────────────────────────────
	For what may only happen while nobody is at it, such as Oxidian starting itself anew after an update. There are two ways to
	be in use: somebody did something a short while ago, in any window (`quietFor`), or something is open in front of them
	(`openNow`): a dialog, a field with words in it that has the focus, a video that plays. In doubt it is in use: whoever asks can wait.

	→ KEY: this is only what a page shows. What somebody made and hasn't saved may be in a tab that isn't in front: whoever holds
	  it says so (`held-work.ts`).

	→ KEY: heard on the window, before anything on the page: Oxidian's own editors (a drawing, a sheet, the calendar's hours, a
	  PDF) keep keys and strokes to themselves, so on the page itself most of it would never be heard.
	→ GOTCHA: Chromium makes up pointer moves when the page under a pointer that lies still changes, as it does when notes
	  arrive. Only a pointer that is somewhere else than before was moved by somebody.
	→ NOTE: what is done inside a web page shown in Obsidian (its web viewer, a video from a site) isn't heard here. One that has the
	  focus counts as open while its window is in front.
*/
import type OxidianPlugin from '../main'

/** What somebody does, wherever it goes. `input` too: words that are spoken or written by hand come with no key. */
const doings = ['keydown', 'input', 'pointerdown', 'pointerup', 'pointermove', 'wheel'] as const

/** What lies open over the page: Obsidian's, other plugins' and Oxidian's own. */
const opened = [
	'.modal-container',
	'.menu',
	'.suggestion-container',
	'[role="dialog"]',
	// (These two say nothing of what they are: a formula's field, and scrolling with the middle button.)
	'.oxidian-maths-popover',
	'.oxidian-autoscroll'
].join(', ')

/** Fields that hold no words: a switch, a colour. */
const noWords = /^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/

/** Whether an element is in something of Oxidian's, by its classes (the body's say how the whole window looks). */
function isOwn(el: Element | null): boolean {
	for (; el && el !== el.ownerDocument.body; el = el.parentElement) if (/(^|\s)(oxi(dian)?|oxc)-/.test(el.getAttribute('class') ?? '')) return true
	return false
}

/** The words in a field; '' where it isn't one. */
function wordsIn(el: Element): string {
	const tag = el.tagName.toLowerCase()
	if (tag === 'textarea' || (tag === 'input' && !noWords.test((el as HTMLInputElement).type))) return (el as HTMLInputElement).value.trim()
	return el.matches('[contenteditable=""], [contenteditable="true"]') ? (el.textContent ?? '').trim() : ''
}

/** Whether a field is for searching: its words are typed again in a moment, and a computer that nobody looks at would wait on them for ever. */
const isSearch = (el: Element): boolean => el.matches('input[type="search"]') || el.closest('[role="search"]') !== null

/** (A page that isn't laid out, as in tests, can't say.) */
const isShown = (el: Element & { checkVisibility?(): boolean }): boolean => el.checkVisibility?.() ?? true

/** How often to look whether the computer slept. */
const TICK_MS = 60_000
/** Longer without a look, it slept: somebody woke it, though they haven't done anything in Obsidian yet. */
const SLEPT_MS = 5 * TICK_MS

/** Knows whether somebody uses Obsidian, in the windows it `watch`es. */
export class InUse {
	/** When somebody last did something. It begins as if they had: Oxidian has just started. */
	private last: number
	/** When it was last looked whether the computer slept. */
	private awake: number
	/** Where the pointer was, on the screen. */
	private at = ''
	private readonly windows = new Set<Window>()

	/** @param now - the time in milliseconds */
	constructor(private readonly now: () => number) {
		this.last = this.awake = now()
	}

	/** Looks whether the computer slept: to be called every `TICK_MS`, as nothing tells a page of it. */
	tick(): void {
		const now = this.now()
		if (now - this.awake > SLEPT_MS) this.last = now
		this.awake = now
	}

	/** Somebody is there now. */
	private seen(): void {
		this.last = this.now()
	}

	/** How long nobody has done anything, in milliseconds. */
	get quietFor(): number {
		// (Whoever asks may be the first to run on a computer that was just woken.)
		this.tick()
		return this.now() - this.last
	}

	/** Watches a window, until the function given back is called. */
	watch(win: Window): () => void {
		if (this.windows.has(win)) return () => {}
		this.windows.add(win)
		const did = (event: Event) => {
			if (event.type === 'pointermove' && !this.moved(event as PointerEvent)) return
			this.seen()
		}
		const seen = () => this.seen()
		const early = { capture: true, passive: true }
		for (const type of doings) win.addEventListener(type, did, early)
		// (Not early: heard so, each field that takes the focus would count, also one that the page itself gives it.)
		win.addEventListener('focus', seen)
		win.document.addEventListener('visibilitychange', seen)
		return () => {
			this.windows.delete(win)
			for (const type of doings) win.removeEventListener(type, did, early)
			win.removeEventListener('focus', seen)
			win.document.removeEventListener('visibilitychange', seen)
		}
	}

	/** Whether the pointer is somewhere else than it was. */
	private moved(event: PointerEvent): boolean {
		const at = `${event.screenX},${event.screenY}`
		const moved = at !== this.at
		this.at = at
		return moved
	}

	/** Whether something is open in a window: see the file's notes. */
	openNow(): boolean {
		return [...this.windows].some(({ document }) => openIn(document))
	}
}

function openIn(doc: Document): boolean {
	if (doc.fullscreenElement) return true
	if ([...doc.querySelectorAll(opened)].some(isShown)) return true
	if ([...doc.querySelectorAll('video, audio')].some((media) => !(media as HTMLMediaElement).paused)) return true

	const focused = doc.activeElement
	if (!focused) return false
	if (/^(iframe|webview)$/i.test(focused.tagName)) return doc.hasFocus()
	return isOwn(focused) && !isSearch(focused) && wordsIn(focused) !== ''
}

/** Watches every window of Obsidian's, pop-outs included, for as long as the plugin runs. */
export function watchUse(plugin: OxidianPlugin, now: () => number): InUse {
	const { workspace } = plugin.app
	const use = new InUse(now)
	const stops = new Map<Window, () => void>()
	const watch = (win: Window | null) => {
		if (win && !stops.has(win)) stops.set(win, use.watch(win))
	}

	watch(window)
	plugin.registerInterval(window.setInterval(() => use.tick(), TICK_MS))
	workspace.onLayoutReady(() => workspace.iterateAllLeaves((leaf) => watch(leaf.view.containerEl.ownerDocument.defaultView)))
	plugin.registerEvent(workspace.on('window-open', (_, win) => watch(win)))
	plugin.registerEvent(
		workspace.on('window-close', (_, win) => {
			stops.get(win)?.()
			stops.delete(win)
		})
	)
	plugin.register(() => {
		for (const stop of stops.values()) stop()
		stops.clear()
	})
	return use
}
