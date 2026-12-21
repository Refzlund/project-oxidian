import type { DrawingCamera, HostTool } from '../../drawings/session.svelte'
import type { DisplayBox, DisplayPoint } from '../core/coords'
import type { TextMarkStyle } from '../core/types'

/*
	──────────────────────────────
	   The PDF view's own tools
	──────────────────────────────
	Tools the PDF view adds to the drawing editor (`DrawingHost.hostTools`): *Select text*, which lets presses
	through to the pages' text layer, and *Zoom to area*, which fits a dragged rectangle (design → The canvas:
	zoom to area, and *Back*). Their keys are checked against the editor's in `keys.test.ts`.
*/

/** *Select text*: presses go to the pages' text layer, so text is selected as in any reader (and on phones). */
export const selectTextTool: HostTool = { id: 'pdf-select-text', icon: 'lucide-text-cursor', label: 'Select text', key: 'x', group: 'text', passThrough: true, cursor: 'text' }

/**
 * The text-marking tools (design → The controls: the Text group): held, each selection is marked at once in
 * the tool's style and the last colour picked. They select text as *Select text* does. No keys of their own:
 * 1–6 over selected text pick a colour instead (`keys.ts`).
 */
export const markTools: readonly (HostTool & { style: TextMarkStyle })[] = [
	{ id: 'pdf-highlight', icon: 'lucide-highlighter', label: 'Highlight text', group: 'text', passThrough: true, cursor: 'text', style: 'highlight' },
	{ id: 'pdf-underline', icon: 'lucide-underline', label: 'Underline text', group: 'text', passThrough: true, cursor: 'text', style: 'underline' },
	{ id: 'pdf-strike', icon: 'lucide-strikethrough', label: 'Strike text through', group: 'text', passThrough: true, cursor: 'text', style: 'strike' },
	{ id: 'pdf-squiggle', icon: 'lucide-spline', label: 'Squiggle under text', group: 'text', passThrough: true, cursor: 'text', style: 'squiggly' }
]

/** The style a text-marking tool marks in; null for any other tool. */
export const markStyleOf = (tool: string): TextMarkStyle | null => markTools.find((t) => t.id === tool)?.style ?? null

/** Whether a tool selects the pages' text (its presses reach the text layer). */
export const selectsText = (tool: string): boolean => tool === selectTextTool.id || markStyleOf(tool) !== null

/** The most zooms *Back* remembers. */
const maxBack = 20

/** A drag shorter than this many screen pixels each way is a click, not an area (*Zoom to area*, *Clear area*, *Redact*). */
export const minDrag = 6

/** What *Zoom to area* needs from the view. */
export interface ZoomAreaHost {
	/** Shows the rectangle being dragged (world units), or none. */
	marquee(box: DisplayBox | null): void
	/** Fits a world box into view (`DrawingSession.fitBox`). */
	fit(box: DisplayBox): void
	/** The camera now. */
	camera(): DrawingCamera
	/** Moves the camera (`DrawingSession.setCamera`). */
	setCamera(camera: DrawingCamera): void
	/** Whether there is a zoom to go back to changed (the *Back* button shows then). */
	canGoBack(can: boolean): void
}

/** *Zoom to area* and its *Back*: drag a rectangle and the view fits it; Z or *Back* returns to the zoom before. */
export class ZoomArea {
	#from: DisplayPoint | null = null
	#back: DrawingCamera[] = []
	/** Someone waiting for the next area dragged (*Sign*'s area), or null. */
	#picking: ((area: DisplayBox | null) => void) | null = null

	constructor(private host: ZoomAreaHost) {}

	/** The tool, for `DrawingHost.hostTools`. */
	readonly tool: HostTool = {
		id: 'pdf-zoom-area',
		icon: 'lucide-zoom-in',
		label: 'Zoom to area',
		group: 'pointer',
		cursor: 'zoom-in',
		down: (p) => {
			this.#from = p
		},
		move: (p) => {
			if (this.#from) this.host.marquee(boxBetween(this.#from, p))
		},
		up: (p) => {
			const from = this.#from
			this.#from = null
			this.host.marquee(null)
			if (!from) return
			const area = boxBetween(from, p)
			const zoom = this.host.camera().zoom
			const picked = this.#picking
			if (area.w * zoom < minDrag && area.h * zoom < minDrag) {
				// (A click: nothing to zoom to, but a place all the same for whoever waits for one.)
				this.#picking = null
				picked?.({ ...p, w: 0, h: 0 })
				return
			}
			this.#remember()
			this.host.fit(area)
			this.#picking = null
			picked?.(area)
		},
		cancel: () => {
			this.#from = null
			this.host.marquee(null)
		}
	}

	/** Whether a zoom to go back to is remembered. */
	get canGoBack(): boolean {
		return this.#back.length > 0
	}

	/** Back to the zoom before the last zoom to area; false when there's none. */
	back(): boolean {
		const camera = this.#back.pop()
		if (!camera) return false
		this.host.setCamera(camera)
		this.host.canGoBack(this.canGoBack)
		return true
	}

	/**
	 * Waits for the next area dragged with the tool (the caller picks the tool): resolves with it once the view
	 * has zoomed to it, with an empty box where it was only clicked (no zoom), or with null when given up (`cancelPick`). Asking again gives up the earlier wait.
	 */
	pick(): Promise<DisplayBox | null> {
		this.cancelPick()
		return new Promise((resolve) => (this.#picking = resolve))
	}

	/** Gives up waiting for an area (another tool was picked, Escape): the wait resolves with null. */
	cancelPick(): void {
		const picked = this.#picking
		this.#picking = null
		picked?.(null)
	}

	/** Forgets every zoom (another PDF is shown). */
	clear(): void {
		this.#back = []
		this.host.canGoBack(false)
	}

	#remember(): void {
		this.#back.push({ ...this.host.camera() })
		if (this.#back.length > maxBack) this.#back.shift()
		this.host.canGoBack(true)
	}
}

/** The box between two corners. */
export const boxBetween = (a: DisplayPoint, b: DisplayPoint): DisplayBox => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) })
