import { randomId } from '@oxidian/protocol';

/**
 * A freshly deployed server sets itself up: it makes its own signing secret, and for its first hour it offers a
 * one-time claim code on its setup page. Whoever opens that page and taps "Open in Obsidian" first becomes the
 * first admin. After the hour, or once claimed, the code is gone (a `SETUP_KEY` secret still works if set).
 */
export const CLAIM_WINDOW_MS = 60 * 60_000;

export interface ServerState {
	/** When the setup page was first opened; the claim window counts from here. Null until then. */
	firstSeen: number | null;
	/** Signs session tokens and socket tickets, unless a SESSION_SECRET is configured. */
	secret: string;
	claimCode: string;
	claimed: boolean;
	/** Who claimed it, so a setup whose answer was lost can be retried by the same device. */
	claimedBy?: { vault: string; publicKey: string; personId: string; deviceId: string };
	/** Whether the scheduled "Update Oxidian server" workflow may update this server (missing: yes). */
	autoUpdate?: boolean;
}

/** A tiny key-value store with compare-and-swap: R2 on Cloudflare (ETags), a Map locally. */
export interface StateStore {
	get(): Promise<{ value: string; etag: string } | null>;
	/** Writes only if the stored copy still has `etag` (null: only if nothing is stored). Returns false if not. */
	putIf(value: string, etag: string | null): Promise<boolean>;
}

export class ServerSetup {
	private cached: ServerState | null = null;

	constructor(
		private readonly store: StateStore,
		private readonly now: () => number = Date.now
	) {}

	async state(): Promise<ServerState> {
		if (this.cached?.claimed) return this.cached;
		const stored = await this.store.get();
		if (stored) return (this.cached = JSON.parse(stored.value) as ServerState);
		const fresh: ServerState = { firstSeen: null, secret: randomId(32), claimCode: randomId(18), claimed: false };
		await this.store.putIf(JSON.stringify(fresh), null);
		// Two first requests at once: whichever write won is the server's state.
		const again = await this.store.get();
		return (this.cached = again ? (JSON.parse(again.value) as ServerState) : fresh);
	}

	async secret(): Promise<string> {
		return (await this.state()).secret;
	}

	/** The setup page was opened: the hour starts now, if it hasn't yet. Returns the state as it is then. */
	async pageOpened(): Promise<ServerState> {
		for (let i = 0; i < 3; i++) {
			const stored = await this.store.get();
			if (!stored) {
				await this.state();
				continue;
			}
			const s = JSON.parse(stored.value) as ServerState;
			if (s.claimed || s.firstSeen !== null) return s;
			const next = { ...s, firstSeen: this.now() };
			if (await this.store.putIf(JSON.stringify(next), stored.etag)) return next;
		}
		return this.state();
	}

	/** Whether the claim code is still on offer: unclaimed, and within an hour of the page first opening. */
	open(s: ServerState): boolean {
		return !s.claimed && (s.firstSeen === null || this.now() - s.firstSeen < CLAIM_WINDOW_MS);
	}

	/** Whether `code` would claim the server now, without using it up. */
	async check(code: string): Promise<boolean> {
		const s = await this.freshState();
		return !!s && s.firstSeen !== null && this.open(s) && !!code && timingSafeEqual(code, s.claimCode);
	}

	/** Uses the claim code, once: true only for the first valid claim within the window. */
	async claim(code: string, by: NonNullable<ServerState['claimedBy']>): Promise<boolean> {
		const stored = await this.store.get();
		if (!stored) return false;
		const s = JSON.parse(stored.value) as ServerState;
		if (!(s.firstSeen !== null && this.open(s) && code && timingSafeEqual(code, s.claimCode))) return false;
		const next: ServerState = { ...s, claimed: true, claimCode: '', claimedBy: by };
		if (!(await this.store.putIf(JSON.stringify(next), stored.etag))) return false;
		this.cached = next;
		return true;
	}

	/** A setup the same device already completed (its answer was lost): the same ids again. */
	async retried(vault: string, publicKey: string): Promise<{ personId: string; deviceId: string } | null> {
		const by = (await this.freshState())?.claimedBy;
		return by && by.vault === vault && by.publicKey === publicKey ? { personId: by.personId, deviceId: by.deviceId } : null;
	}

	/** Read fresh each time: another Worker instance may have changed it. */
	async autoUpdate(): Promise<boolean> {
		return (await this.freshState())?.autoUpdate !== false;
	}

	async setAutoUpdate(on: boolean): Promise<void> {
		for (let i = 0; i < 5; i++) {
			const stored = await this.store.get();
			if (!stored) {
				await this.state();
				continue;
			}
			const s = JSON.parse(stored.value) as ServerState;
			const next: ServerState = { ...s, autoUpdate: on };
			if (await this.store.putIf(JSON.stringify(next), stored.etag)) {
				if (this.cached) this.cached = { ...this.cached, autoUpdate: on };
				return;
			}
		}
		throw new Error('bad-request');
	}

	private async freshState(): Promise<ServerState | null> {
		const stored = await this.store.get();
		return stored ? (JSON.parse(stored.value) as ServerState) : null;
	}
}

export function timingSafeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

export function memoryStateStore(): StateStore {
	let value: { value: string; etag: string } | null = null;
	let n = 0;
	return {
		async get() {
			return value;
		},
		async putIf(v, etag) {
			if ((value?.etag ?? null) !== etag) return false;
			value = { value: v, etag: String(++n) };
			return true;
		}
	};
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The page a freshly deployed server shows at its address. */
export function setupPage(origin: string, state: ServerState, open: boolean): string {
	const link = `obsidian://oxidian-setup?${new URLSearchParams({ server: origin, code: state.claimCode })}`;
	const body = state.claimed
		? `<p>This server is set up. To add a device or a person, use an invite from <b>Oxidian → Settings → Sync</b>.</p>`
		: open
			? `<p>Your Oxidian sync server is running. Finish in Obsidian on the device you'll use most:</p>
			<p><a class="button" href="${escape(link)}">Open in Obsidian</a></p>
			<p class="small">Nothing happens? In Obsidian, open <b>Settings → Oxidian → Sync → Set up a new vault</b> and paste:<br><code>${escape(link)}</code></p>
			<p class="small">Whoever uses this first becomes the server's first admin. It works once, within an hour of this page first opening. Until then, anyone who finds this address could claim the server: if Oxidian ever says it's already set up when you didn't, delete the Worker and its R2 bucket in Cloudflare and deploy again.</p>`
			: `<p>The hour for setting this server up has passed, and nobody claimed it.</p>
			<p class="small">Add a <code>SETUP_KEY</code> secret to the Worker in Cloudflare (Settings → Variables and Secrets) and use it in Oxidian under <b>Settings → Sync → Set up with a setup key</b>. Or delete the Worker and its R2 bucket and deploy again.</p>`;
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Oxidian sync</title><style>
body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1rem;color:#222}
h1{font-size:1.6rem}.button{display:inline-block;background:#7c3aed;color:#fff;padding:.8rem 1.4rem;border-radius:.6rem;text-decoration:none;font-weight:600}
.small{font-size:.9rem;color:#555}code{word-break:break-all;background:#f3f0ff;padding:.1rem .3rem;border-radius:.3rem}
@media (prefers-color-scheme:dark){body{background:#1e1e1e;color:#ddd}.small{color:#aaa}code{background:#2d2640}}
</style></head><body><h1>Oxidian sync</h1>${body}</body></html>`;
}
