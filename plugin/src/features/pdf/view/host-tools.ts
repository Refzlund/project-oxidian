import type { DrawingCamera, HostTool } from '../../drawings/session.svelte'
import type { DisplayBox, DisplayPoint } from '../core/coords'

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

/** The most zooms *Back* remembers. */
const maxBack = 20

/** A drag shorter than this many screen pixels each way is a click, not an area. */
const minDrag = 6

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
			if (this.#from) this.host.marquee(box(this.#from, p))
		},
		up: (p) => {
			const from = this.#from
			this.#from = null
			this.host.marquee(null)
			if (!from) return
			const area = box(from, p)
			const zoom = this.host.camera().zoom
			if (area.w * zoom < minDrag && area.h * zoom < minDrag) return
			this.#remember()
			this.host.fit(area)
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
const box = (a: DisplayPoint, b: DisplayPoint): DisplayBox => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) })
