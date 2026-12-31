/*
	──────────────────────────────
	   What may go up now
	──────────────────────────────
	The one place every way content leaves this device asks first: a pass, a vault event, a batch of new files, a
	plugin's files together, a note's disk edit (`OutgoingGate.mayGo`). It asks `Ports.outgoing`, and remembers what stays
	here and why, for `SyncEngine.flush` and the status.

	→ KEY: what is held is never lost or half done. The file stays on the disk exactly as it is, its record keeps saying
	  what was last synced, so every later pass finds it changed and asks again.
	→ KEY: asked only about content that differs from what was last synced, and never about deletes and moves. One yes
	  stands until that content has gone or changed again, however many tries it takes: a program that answers "one file at
	  most every 10 seconds" would otherwise refuse its own retry.
	→ NOTE: a person's device gives no `Ports.outgoing` and no claim ever stops it, so nothing is asked or held there but
	  files the server refused it.
*/
import type { Claim } from '@oxidian/protocol';
import { within } from './device-modes';
import type { Emitter } from './events';
import { sameStat } from './landing';
import type { Clock, Outgoing, Stat, VaultFs } from './ports';

/**
 * Why a file's content here isn't on the server though nothing failed: `wait`, something still writes to it;
 * `refused`, `Ports.outgoing` said never as it is; `claimed`, another agent's machine holds the folder; `forbidden`,
 * the server doesn't let this person or workspace change it; `moved`, the vault doesn't have its move, or its folder's
 * (owed-moves.ts), or it may be a file that went missing (lately-gone.ts).
 */
export type HeldKind = 'wait' | 'refused' | 'claimed' | 'forbidden' | 'moved';

/** A file held here (see `HeldKind`), and the sentence that says so. */
export interface HeldFileHere {
	path: string;
	kind: HeldKind;
	why: string;
}

/** Held back by `Ports.outgoing`: which content it was, so the same content isn't reported twice. */
interface Told {
	stat: Stat;
	hash: string;
	why: string;
}

/**
 * How long a claim another machine holds is believed without asking the server again: a file in its folder isn't tried
 * meanwhile. Counted on this device's clock from when it was learned, never against the claim's own end, which is the
 * server's time.
 */
const CLAIM_BELIEVED_MS = 2 * 60_000;

export class OutgoingGate {
	private readonly held = new Map<string, Omit<HeldFileHere, 'path'>>();
	/** Paths waiting when the scan under way began: they're asked about before they're read (`stillWaits`). */
	private waitedBefore = new Set<string>();
	/** Paths the server had said no to when the scan under way began (`forbid`). */
	private forbiddenBefore = new Set<string>();
	/** Content that may go and hasn't yet, by path. */
	private readonly passed = new Map<string, Stat>();
	private readonly told = new Map<string, Told>();
	private claims: { claim: Claim; learned: number }[] = [];
	/** The claim each path was last reported held by, so each is reported once. */
	private readonly toldClaims = new Map<string, string>();
	/** Why nothing at a path may go up yet, whatever it holds (null: nothing in the way): see `OwedMoves.whyAt`. */
	unmoved: (path: string) => string | null = () => null;
	/** Asked last, once the content at a path may go: why it may not yet all the same (null: it goes). See `LatelyGone.why`. */
	last: ((path: string, stat: Stat) => Promise<string | null>) | null = null;

	/**
	 * @param ask - `Ports.outgoing`; none: everything goes at once
	 * @param onWait - a file was told to wait (the engine looks at it again soon)
	 */
	constructor(
		private readonly ask: ((path: string, stat: Stat) => Promise<Outgoing>) | undefined,
		private readonly fs: Pick<VaultFs, 'stat'>,
		private readonly events: Emitter,
		private readonly clock: Clock,
		private readonly hashOf: (path: string) => Promise<string>,
		private readonly onWait: () => void
	) {}

	/**
	 * @description Whether the content at `path` may go up now. When not, the file is remembered as held, and a refusal is
	 *   reported (`held-back`) once per content.
	 * @param stat - the file as it was when the caller read what it is about to send
	 * @param hash - its content's hash, when the caller has it (any hash that is the same for the same content)
	 */
	async mayGo(path: string, stat: Stat, hash?: string): Promise<boolean> {
		if (!(await this.mayGoNow(path, stat, hash))) return false;
		const why = this.last && (await this.last(path, stat));
		if (!why) return true;
		this.held.set(path, { kind: 'moved', why });
		return false;
	}

	private async mayGoNow(path: string, stat: Stat, hash?: string): Promise<boolean> {
		this.held.delete(path);
		const unmoved = this.unmoved(path);
		if (unmoved !== null) {
			this.held.set(path, { kind: 'moved', why: unmoved });
			return false;
		}
		const claim = this.claimOn(path);
		if (claim) {
			this.refusedByClaim(path, claim);
			return false;
		}
		if (!this.ask) return true;

		const answer = sameStat(this.passed.get(path) ?? null, stat) ? 'send' : await this.ask(path, stat);
		// Written to since it was judged: what the caller read may not be that content.
		if (answer === 'wait' || !sameStat(await this.fs.stat(path), stat)) {
			this.wait(path);
			return false;
		}
		if (answer === 'send') {
			this.passed.set(path, stat);
			return true;
		}
		this.held.set(path, { kind: 'refused', why: answer.refuse });
		await this.tell(path, stat, answer.refuse, hash);
		return false;
	}

	/**
	 * @description For a file already told to wait: whether it still must, asked before anything of it is read (a log that
	 *   grows all the time would otherwise be hashed whole at every look).
	 */
	async stillWaits(path: string, stat: Stat): Promise<boolean> {
		return (this.held.get(path)?.kind === 'wait' || this.waitedBefore.has(path)) && this.hasToWait(path, stat);
	}

	/** Whether something writes to a file, by a question about it now, whether or not it was told to wait before. It is told to then. */
	async hasToWait(path: string, stat: Stat): Promise<boolean> {
		if (!this.ask || sameStat(this.passed.get(path) ?? null, stat)) return false;
		const answer = await this.ask(path, stat);
		if (answer === 'send') this.passed.set(path, stat);
		if (answer !== 'wait') return false;
		this.wait(path);
		return true;
	}

	/**
	 * Whether a new file stays here whatever it may be (`last`): its content is refused, or the server lets nothing go there. Asked anew, as
	 * a scan begins by forgetting what was held.
	 */
	async staysAnyway(path: string, stat: Stat): Promise<boolean> {
		if (this.held.get(path)?.kind === 'forbidden' || this.forbiddenBefore.has(path) || this.claimOn(path)) return true;
		const answer = !this.ask || sameStat(this.passed.get(path) ?? null, stat) ? 'send' : await this.ask(path, stat);
		if (answer === 'send') this.passed.set(path, stat);
		return typeof answer === 'object';
	}

	/** The content at `path` is on the server: nothing of it is held, and the next content is asked about anew. */
	went(path: string): void {
		this.held.delete(path);
		this.passed.delete(path);
		this.told.delete(path);
		this.toldClaims.delete(path);
	}

	/** The server doesn't let this device send the file at `path`, or (as `why` then says) delete it. */
	forbid(path: string, why = 'You may only read there, so it stays on this device.'): void {
		this.held.set(path, { kind: 'forbidden', why });
	}

	/** A look at `path` begins: what was held is decided again. */
	release(path: string): void {
		if (this.held.get(path)?.kind === 'wait') this.waitedBefore.add(path);
		this.held.delete(path);
	}

	/**
	 * @description A scan begins: it looks at every file whose disk differs from its record, so what is held is decided
	 *   again, each file once.
	 * @param onDisk - every path in the vault: what was remembered about a file that's gone goes too
	 */
	begin(onDisk: ReadonlySet<string>): void {
		this.waitedBefore = new Set(this.waiting());
		this.forbiddenBefore = new Set([...this.held].filter(([, h]) => h.kind === 'forbidden').map(([path]) => path));
		this.held.clear();
		this.passed.clear();
		for (const path of this.told.keys()) if (!onDisk.has(path)) this.told.delete(path);
	}

	/** Everything held now, by path. */
	list(): HeldFileHere[] {
		return [...this.held].map(([path, h]) => ({ path, ...h })).sort((a, b) => a.path.localeCompare(b.path));
	}

	/** The paths told to wait: worth another look soon. */
	waiting(): string[] {
		return [...this.held].filter(([, h]) => h.kind === 'wait').map(([path]) => path);
	}

	/** Paths held by a claim that isn't known to hold any more (it was given back, or forgotten). */
	unclaimed(): string[] {
		return [...this.held].filter(([path, h]) => h.kind === 'claimed' && !this.claimOn(path)).map(([path]) => path);
	}

	/** Paths a move was in the way of that no longer is. */
	cleared(): string[] {
		return [...this.held].filter(([path, h]) => h.kind === 'moved' && this.unmoved(path) === null).map(([path]) => path);
	}

	// ── Claims (agents' machines only: people are never held back by one) ──

	/** The claims other machines hold, as the server just listed them. */
	setClaims(claims: readonly Claim[]): void {
		const learned = this.clock.now();
		this.claims = claims.filter((c) => !c.mine).map((claim) => ({ claim, learned }));
		// (Told by the holding, not by the file: a deleted one is held too.)
		const held = new Set(this.claims.map((c) => claimKey(c.claim)));
		for (const [path, key] of this.toldClaims) if (!held.has(key)) this.toldClaims.delete(path);
	}

	/** Forgets who holds what, so each file is tried again rather than taken as still held (`SyncEngine.flush`). */
	forgetClaims(): void {
		this.claims = [];
	}

	/**
	 * @description The server refused a write at `path` because another machine holds its folder. The file waits, and other
	 *   files there aren't tried until the claim is likely over. Reported (`refused`, `claimed`) once per file and claim.
	 */
	refusedByClaim(path: string, claim: Claim): void {
		if (!this.claims.some((c) => sameClaim(c.claim, claim))) this.claims.push({ claim, learned: this.clock.now() });
		this.held.set(path, { kind: 'claimed', why: `${claim.name} is working in ${claim.folder} (on ${claim.machine}); it goes once that folder is free.` });
		const key = claimKey(claim);
		if (this.toldClaims.get(path) === key) return;
		this.toldClaims.set(path, key);
		this.events.emit('refused', { path, code: 'claimed', claim });
	}

	/** The claim another machine is believed to have on a path, or null. A lane of ours inside the claimed folder isn't held by it. */
	claimOn(path: string): Claim | null {
		const now = this.clock.now();
		this.claims = this.claims.filter((c) => now - c.learned < CLAIM_BELIEVED_MS);
		return this.claims.find(({ claim }) => within(path, claim.folder) && !claim.lanes?.some((lane) => within(path, lane)))?.claim ?? null;
	}

	private wait(path: string): void {
		this.held.set(path, { kind: 'wait', why: 'Something is still writing to it.' });
		this.onWait();
	}

	/** Reports a refusal, unless this very content was refused for the same reason before. */
	private async tell(path: string, stat: Stat, why: string, known?: string): Promise<void> {
		const before = this.told.get(path);
		if (before?.why === why && sameStat(before.stat, stat)) return;
		const hash = known ?? (await this.hashOf(path));
		this.told.set(path, { stat, hash, why });
		if (before?.why !== why || before.hash !== hash) this.events.emit('held-back', { path, why });
	}
}

/** One holding of a folder: the same machine taking it again later is another. */
const claimKey = (c: Claim): string => `${c.folder}\n${c.agentId}\n${c.machine}\n${c.since}`;
const sameClaim = (a: Claim, b: Claim): boolean => claimKey(a) === claimKey(b);
