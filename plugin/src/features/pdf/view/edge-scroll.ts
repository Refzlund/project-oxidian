/*
	──────────────────────────────
	   Scrolling while a handle is held
	──────────────────────────────
	A handle dragged near the editor's edge moves the view that way, faster the nearer it is, as text
	selections do on phones: a page taller than the screen can be marked past what's shown. Each frame the
	view moves, the drag is asked to follow the pointer again, since the page moved under it.

	→ NOTE: only while the pointer is held near the edge: it stops as soon as it moves away, or the drag ends.
	→ NOTE: its speed is per second, not per frame: a 144 Hz screen moved it more than twice as fast as a 60 Hz one.
*/

/** How near the edge the view starts to move (CSS pixels). */
export const edgeReach = 36

/** How fast it moves at most (CSS pixels a second), at the very edge and past it. */
export const edgeSpeed = 900

/** The longest frame counted (ms): after a stall (a busy frame, a hidden window) it doesn't jump. */
const longestFrame = 50

/**
 * @description How fast to move the view for a pointer near a box's edges: toward the edge it's near, faster the
 *   nearer it is, up to `edgeSpeed` at the edge or past it; not at all in the middle.
 * @param pointer - where the pointer is (client pixels)
 * @param box - the editor's box (client pixels)
 * @returns how fast to move the content (screen pixels a second): negative moves it up or left, showing what's
 *   below or right
 * @example edgePan({ x: 100, y: 591 }, { left: 0, top: 0, right: 800, bottom: 600 }) // { dx: 0, dy: -675 }
 */
export function edgePan(pointer: { x: number; y: number }, box: { left: number; top: number; right: number; bottom: number }): { dx: number; dy: number } {
	const along = (at: number, start: number, end: number) => {
		const share = (reach: number) => Math.min(1, Math.max(0, (edgeReach - reach) / edgeReach))
		return Math.round((share(at - start) - share(end - at)) * edgeSpeed)
	}
	return { dx: along(pointer.x, box.left, box.right), dy: along(pointer.y, box.top, box.bottom) }
}

/** The loop that moves the view while a handle is held near the edge. */
export class EdgeScroll {
	#pointer: { x: number; y: number } | null = null
	#frame: number | null = null
	/** When the last frame moved the view (`requestAnimationFrame`'s time), or null before the first. */
	#last: number | null = null

	/**
	 * @param win - the editor's window (its frames)
	 * @param box - the editor's box now (client pixels)
	 * @param pan - moves the content by screen pixels
	 * @param follow - the view moved: the drag follows the pointer again (client pixels)
	 */
	constructor(
		private win: () => Window | null,
		private box: () => DOMRect | null,
		private pan: (dx: number, dy: number) => void,
		private follow: (clientX: number, clientY: number) => void
	) {}

	/** The pointer moved while a handle is held: the view moves while it's near an edge. */
	moved(clientX: number, clientY: number): void {
		this.#pointer = { x: clientX, y: clientY }
		const win = this.win()
		if (this.#frame === null && win) this.#frame = win.requestAnimationFrame((at) => this.#tick(at))
	}

	/** The drag ended: the view stops. */
	stop(): void {
		const win = this.win()
		if (this.#frame !== null) win?.cancelAnimationFrame(this.#frame)
		this.#frame = null
		this.#pointer = null
		this.#last = null
	}

	/**
	 * One frame (at `at` ms): moves the view as far as its speed goes since the last, when the pointer is near an
	 * edge, and comes again; otherwise stops until the pointer moves.
	 */
	#tick(at: number): void {
		const pointer = this.#pointer
		const box = this.box()
		const win = this.win()
		this.#frame = null
		const { dx, dy } = pointer && box ? edgePan(pointer, box) : { dx: 0, dy: 0 }
		if (!pointer || !win || (!dx && !dy)) {
			this.#last = null
			return
		}
		// (The first frame near the edge only starts the clock: a frame's worth of time hasn't passed there yet.)
		const seconds = this.#last === null ? 0 : Math.min(at - this.#last, longestFrame) / 1000
		this.#last = at
		if (seconds > 0) {
			this.pan(dx * seconds, dy * seconds)
			this.follow(pointer.x, pointer.y)
		}
		this.#frame = win.requestAnimationFrame((next) => this.#tick(next))
	}
}
