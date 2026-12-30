/*
	──────────────────────────────
	   Starting a build by itself
	──────────────────────────────
	Oxidian that sync put in place on this device runs only once Oxidian is reloaded. The person is offered that
	(sync/self-update.ts); where nobody presses, as nobody looks at that computer, the old code would run on until Obsidian is
	closed. So it is reloaded by itself at the first moment that takes nothing from anybody.

	→ KEY: such a moment is short in a vault that programs write into all day: sync is busy with the next file soon after it was
	  done with the last. So it isn't only looked for each minute (`LOOK_MS`), but also each time sync says how it stands
	  (`look`, called from self-update.ts), which it does right as it is done. Where files change several times a second, or a look
	  at the whole vault takes longer than the minute to the next one, there is no such moment at all: after two hours (`BUSY_MS`)
	  sync is asked to see to it that the server has everything (`SyncEngine.flush`), and it goes once that is so. A server that
	  fails over a note of this device's keeps sync busy just the same, and there it isn't so: nothing is started, however long that
	  takes. What the server doesn't give this device is another matter, and holds nothing back.
	→ KEY: only a build that can run here (`fits`). Sync puts one in place whatever Obsidian it needs, and Oxidian in an Obsidian that
	  is too old for it does nothing but say so: it would sync no more on a computer that nobody looks at.
	→ KEY: never twice for one version, on this device, whatever becomes of it: a build that doesn't start, or a reload that ends up
	  with the old code, would otherwise go round and round, on through restarts of Obsidian. So the version is written down before
	  it is tried (`setTried`), and where that isn't kept, as on a full disk, it isn't tried. From then on only the person starts it.
	→ Only on computers. A phone or tablet in front is in somebody's hand, and one that is only read from says nothing of it. Back
	  from the background is the very moment they want it for something, and in the background the system may stop it halfway, with
	  Oxidian switched off and not on again. It ends Obsidian there often enough by itself, and the next start runs the new code.
*/

/**
 * How long nobody may have done anything in Obsidian, counted from when the build came at the earliest: that is when a computer that
 * was just woken gets it, and what came with it, such as other plugins' code, is put to use first (`PluginSync`).
 * → KEY: long, as this is for computers that nobody looks at, which lose nothing by it. Whoever only left for a while may have
 *   something under way that no code knows of.
 */
export const QUIET_MS = 60 * 60_000
/** How often to look for the moment, besides each time sync says how it stands. */
export const LOOK_MS = 60_000
/** How long it waits for sync to have nothing at all to do, before it asks. */
export const BUSY_MS = 2 * 60 * 60_000
/** How many versions are remembered as tried. */
const TRIED_MAX = 20

/** What it asks and does (see `Updates`; tests stand in). */
export interface ByItselfPorts {
	now(): number
	/** Calls `run` every `ms`, until the function given back is called. */
	every(ms: number, run: () => void): () => void
	/** The version whose code runs. */
	running: string
	/** Whether the person lets it: "Update Oxidian automatically" is on. */
	allowed(): boolean
	/**
	 * `rest`: everything here is saved and sent, and nothing is under way that a reload would cut (`reloadBlocker`). `syncing`: it is but for what
	 * sync is doing just now. `no`: something else is in the way, such as no connection.
	 */
	stands(): 'rest' | 'syncing' | 'no'
	/** Whether `version` is on the disk whole enough to start, and can run here by what its manifest says. */
	fits(version: string): Promise<boolean>
	/** Has sync send all there is; resolves with whether the server has confirmed everything. */
	sent(): Promise<boolean>
	/** Whether somebody uses Obsidian (`InUse`). */
	use: { readonly quietFor: number; openNow(): boolean }
	/** The versions that were tried by themselves on this device. */
	tried(): string[]
	setTried(versions: string[]): void
	/** Reloads Oxidian into `version`, and says so. */
	start(version: string): void
}

/** Starts the build that is in place, at a moment that takes nothing from anybody. */
export class ByItself {
	/** What waits to be started, since when, and whether it can run here (undefined: not looked at yet; null: being looked at). */
	private waiting: { version: string; since: number; fits?: true | null } | null = null
	private stopLooking: (() => void) | null = null
	/** When sync may be asked (again) whether the server has everything. */
	private askAt = 0

	constructor(private readonly ports: ByItselfPorts) {}

	/**
	 * This build is in place, and the code that runs is another. Told again of the same, it goes on waiting.
	 * @param version - its manifest's; null: it names none, so it couldn't be told from one that was tried already
	 */
	inPlace(version: string | null): void {
		if (version !== null && version === this.waiting?.version) return
		this.over()
		if (version === null || version === this.ports.running || this.ports.tried().includes(version)) return
		this.waiting = { version, since: this.ports.now() }
		this.stopLooking = this.ports.every(LOOK_MS, () => {
			// (Read anew: another program may have put yet another build there.)
			if (this.waiting?.fits) delete this.waiting.fits
			this.look()
		})
	}

	/** Starts it if now is the moment. Cheap while nothing waits, and while somebody is there. */
	look(): void {
		const { waiting, ports } = this
		if (!waiting) return
		const waitedFor = ports.now() - waiting.since
		if (waitedFor < QUIET_MS || !this.nobodyMinds()) return
		if (!waiting.fits) return void this.seeIfFits(waiting)
		const stands = ports.stands()
		if (stands === 'rest') this.start(waiting.version)
		else if (stands === 'syncing' && waitedFor >= BUSY_MS) void this.startOnceSent(waiting.version)
	}

	/** Reads whether the build can run here, less than a minute before it is started, and looks again; one that can't is left where it is. */
	private async seeIfFits(waiting: NonNullable<ByItself['waiting']>): Promise<void> {
		if (waiting.fits === null) return
		waiting.fits = null
		// RECOVER: of one that can't be read nothing is known, so it isn't started. It is told of again by the next check for updates.
		const fits = await this.ports.fits(waiting.version).catch(() => false)
		if (this.waiting !== waiting) return
		if (!fits) return this.over()
		waiting.fits = true
		this.look()
	}

	/** Whether the person lets it, and wouldn't notice. */
	private nobodyMinds(): boolean {
		const { ports } = this
		return ports.use.quietFor >= QUIET_MS && ports.allowed() && !ports.use.openNow()
	}

	private start(version: string): void {
		const { ports } = this
		this.over()
		ports.setTried([...ports.tried(), version].slice(-TRIED_MAX))
		// (Obsidian says nothing of what it couldn't keep.)
		if (ports.tried().includes(version)) ports.start(version)
	}

	/** Starts it once the server has everything, if nobody came back meanwhile. Sync looks at all files for that, so it isn't asked all the time. */
	private async startOnceSent(version: string): Promise<void> {
		if (this.ports.now() < this.askAt) return
		// (Not only once it has answered: of a sync that was stopped meanwhile no answer comes.)
		this.askAt = this.ports.now() + QUIET_MS
		// RECOVER: sync that stopped, or can't look, has sent nothing for certain. It is asked again.
		const isSent = await this.ports.sent().catch(() => false)
		if (isSent && this.waiting?.version === version && this.nobodyMinds() && this.ports.stands() !== 'no') this.start(version)
	}

	/** Nothing waits any more: Oxidian is being reloaded, or switched off. */
	over(): void {
		this.stopLooking?.()
		this.stopLooking = null
		this.waiting = null
	}
}
