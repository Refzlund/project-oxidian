/*
	──────────────────────────────
	   Sync keeps its pace while Obsidian isn't seen
	──────────────────────────────
	Once no window of Obsidian can be seen (minimised, or covered whole by others), Chromium gives its process Windows' lowest
	priority. Such a process gets the processor only when no other program wants it: with the PC at its limit each small step of
	sync waits for seconds, and a file takes minutes. This gives the process the ordinary priority back.

	→ KEY: it isn't the timers. Obsidian tells Chromium not to slow those (`disable-background-timer-throttling`), and a worker, or
	  Node's timers, would be of the same process and wait just as long.
	→ KEY: only the lowest priority is undone. "Low", or "Efficiency mode", chosen in the Task Manager for this process looks the same, and
	  is undone too. Any other priority stays until Chromium changes it.
	→ NOTE: nothing is put back when sync goes off: Chromium sets the priority itself the next time the window is hidden or seen. Lowered
	  here, a window that somebody looks at at that very moment could stay slow.
	→ NOTE: looked at by a timer: Chromium lowers it from another process, some time after the page hears that it's hidden, and only
	  once each time. Seen again, it has the ordinary priority anyway.
	→ NOTE: Windows' power saving for a process (EcoQoS), which Chromium switches on with it, stays: a laptop's processor may still run slower.
*/

/** What this uses of Node's `os`. */
export type ProcessPriority = Pick<typeof import('node:os'), 'getPriority' | 'setPriority'>

/** This process, for Node's `os`. */
const OWN = 0
/** Windows' lowest and ordinary priority, as Node's `os` counts them (`os.constants.priority`). */
const [LOWEST, ORDINARY] = [19, 0]
/** How often the priority is looked at. */
export const PRIORITY_EVERY_MS = 2000

/** Gives this process the ordinary priority back whenever it was given the lowest. */
export class OwnPriority {
	/** Windows refused: not tried again, and said once. */
	private refused = false

	constructor(private readonly os: ProcessPriority) {}

	/** Looks once. Never throws. */
	tick(): void {
		if (this.refused) return
		try {
			if (this.os.getPriority(OWN) === LOWEST) this.os.setPriority(OWN, ORDINARY)
		} catch (e) {
			this.refused = true
			// REPORT: sync goes on, only slower while nobody sees Obsidian.
			console.warn("Oxidian: couldn't keep Obsidian's ordinary priority in the background", e)
		}
	}
}
