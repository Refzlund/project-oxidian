/*
	──────────────────────────────
	   Presses that move the view
	──────────────────────────────
	Which presses the editor takes as a pan rather than its tool's: the hand tool, the middle button, a finger once
	palm rejection has seen a pen (`pen.ts`), and, where the host asks for it (`DrawingHost.fingerPans`, a PDF's
	pages), a finger with Select away from what's selected. That last one is only a pan once it moves: let go in
	place, it is a tap, which selects what's under it as a click would.

	→ KEY: a drawing never sets `fingerPans`, so for a drawing this is exactly the editor's rule before it existed.
*/

/** How far a finger may move (screen pixels) and still tap: a long-press and a link's click allow as much. */
export const tapReach = 10

/** What decides whether a press pans. */
export interface PanPress {
	pointerType: string
	button: number
	/** The editor's tool in use (`tools.ts`), or a host's tool's id. */
	tool: string
	/** Palm rejection's answer for this pointer (`PalmRejection.down`): 'pan' once a pen has been seen. */
	role: 'tool' | 'pan' | 'ignore'
	/** A host's tool is in use: its presses are its own. */
	hostTool: boolean
	/** The host asks a finger with Select to pan (`DrawingHost.fingerPans`). */
	fingerPans: boolean
	/**
	 * Whether the press is on something that answers it with Select itself: an element selected, the selection's
	 * handles, an image's crop, a task's box, an idea's buttons. Asked only for a finger that would otherwise pan.
	 */
	onOwn(): boolean
}

/**
 * @description How a press moves the view: `pan` (it follows the press from the start), `tap-or-pan` (a finger
 *   with Select where the host asks for it: a pan once it has moved past `tapReach`, else a tap), or null (the
 *   tool takes it).
 * @example pressPan({ pointerType: 'touch', button: 0, tool: 'select', role: 'tool', hostTool: false, fingerPans: true, onOwn: () => false }) // 'tap-or-pan'
 */
export function pressPan(press: PanPress): 'pan' | 'tap-or-pan' | null {
	if (press.role === 'pan' || press.tool === 'hand' || press.button === 1) return 'pan'
	const finger = press.pointerType === 'touch' && press.button === 0
	if (press.fingerPans && finger && press.tool === 'select' && !press.hostTool && !press.onOwn()) return 'tap-or-pan'
	return null
}
