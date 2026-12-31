import { chunkStream, contentHash, sha256, DEFAULT_CHUNKING, type ChunkerOptions } from '@oxidian/content';
import { LIMITS, SyncError, type ChunkRef, type FileMeta } from '@oxidian/protocol';
import { Ahead, AHEAD_MS } from './ahead';
import type { Api } from './api';
import { WaitingForWifi } from './mobile-data';
import type { Progress } from './progress';
import type { Landing, VaultFs } from './ports';

/**
 * What a transfer asks before it starts and tells after (the mobile-data limits: `MobileData`). Notes' live documents
 * never come through here, so they are never limited.
 */
export interface TransferGate {
	/** The limits that hold now; null: there are none, and `check` lets everything go. */
	limits(): object | null;
	/** @throws when the file at `path`, `bytes` long, must not travel now (`WaitingForWifi`) */
	check(path: string, bytes: number): Promise<void>;
	/** Counts bytes that travelled. */
	spent(bytes: number): Promise<void>;
	/** The file at `path` travelled whole. */
	passed(path: string): void;
}

export interface Uploaded {
	hash: string;
	size: number;
	chunks: ChunkRef[];
}

/** The largest file `Transfers.bringAhead` fetches. For a larger one it's the bytes that take their time, not the asking. */
export const SMALL_FILE = 1024 * 1024;
/** How many bundles it asks for at once, and the bytes each may have. */
const BUNDLES_AT_ONCE = 4;
const BUNDLE_BYTES = LIMITS.aheadBytes / BUNDLES_AT_ONCE;

/** Chunk uploads and downloads. One chunk of a file is held in memory at a time, so a file's size never matters. */
export class Transfers {
	/** Chunks of small files, fetched before their turn, each with when it came and how many of those files' chunks it still is. */
	private readonly ahead = new Ahead<{ bytes: Uint8Array; uses: number; at: number }>(LIMITS.aheadBytes, () => this.api.news);

	constructor(
		private readonly api: Api,
		private readonly fs: VaultFs,
		private readonly chunking: ChunkerOptions = DEFAULT_CHUNKING,
		private readonly progress: Progress | null = null,
		private readonly gate: TransferGate | null = null,
		private readonly now: () => number = Date.now
	) {}

	/**
	 * @description Asks the gate, before anything else is done for it, whether the file at `path` (`bytes` long) may
	 *   travel now: for work with steps before its transfer (a conflict's rename, a new file's hashing).
	 * @throws what the gate throws (`WaitingForWifi`)
	 */
	async allow(path: string, bytes: number): Promise<void> {
		await this.gate?.check(path, bytes);
	}

	/**
	 * @description `allow` as a question: whether the file at `path` (`bytes` long) must wait for Wi-Fi. Any other
	 *   failure of the gate is thrown.
	 */
	async waits(path: string, bytes: number): Promise<boolean> {
		try {
			await this.allow(path, bytes);
			return false;
		} catch (e) {
			if (e instanceof WaitingForWifi) return true;
			throw e;
		}
	}

	/**
	 * Hashes a file without uploading it.
	 * @param each - also given its bytes, a chunk at a time in order: for somebody who needs them of this very read. The next are read once it's done
	 */
	async hashFile(path: string, each?: (bytes: Uint8Array) => void | Promise<void>): Promise<Uploaded> {
		const chunks: ChunkRef[] = [];
		for await (const c of chunkStream(this.fs.read(path), this.chunking)) {
			chunks.push({ hash: c.hash, size: c.size });
			if (each) await each(c.bytes);
		}
		return { hash: await contentHash(chunks), size: chunks.reduce((n, c) => n + c.size, 0), chunks };
	}

	/** The hash that a file has with just this text in it, as `hashFile` would say. */
	async hashText(text: string): Promise<string> {
		const bytes = new TextEncoder().encode(text);
		const whole = (async function* () {
			yield bytes;
		})();
		const chunks: ChunkRef[] = [];
		for await (const c of chunkStream(whole, this.chunking)) chunks.push({ hash: c.hash, size: c.size });
		return contentHash(chunks);
	}

	/**
	 * Streams a file up chunk by chunk, sending only chunks the server doesn't have. The file is read twice: once to
	 * hash its chunks and ask which are missing in one request (`missingBatch` at a time), once to send those. A chunk
	 * the second read finds that the first didn't (the file changed in between) is sent anyway: the server checks it.
	 * @param known - chunks already asked about (a batch of new files asks for all of them at once): the hashes, and
	 *   which of them the server lacks. Whatever this upload sends is taken out of `known.missing`, so another
	 *   file holding the same chunk doesn't send it again.
	 */
	async upload(path: string, known?: { hashes: Set<string>; missing: Set<string> }): Promise<Uploaded> {
		// Asked by the whole file's size: which of its chunks the server lacks isn't known yet, and a limit is a ceiling.
		if (this.gate) await this.gate.check(path, (await this.fs.stat(path))?.size ?? 0);
		let sent = 0;
		try {
			const up = await this.send(path, known, (bytes) => (sent += bytes));
			this.gate?.passed(path);
			return up;
		} finally {
			await this.gate?.spent(sent);
		}
	}

	/** `upload`'s two reads, telling `sent` each chunk's bytes as it goes. */
	private async send(path: string, known: { hashes: Set<string>; missing: Set<string> } | undefined, sent: (bytes: number) => void): Promise<Uploaded> {
		let asked = known;
		if (!asked) {
			const hashes = new Set((await this.hashFile(path)).chunks.map((c) => c.hash));
			asked = { hashes, missing: await this.missing([...hashes]) };
		}
		const chunks: ChunkRef[] = [];
		for await (const c of chunkStream(this.fs.read(path), this.chunking)) {
			chunks.push({ hash: c.hash, size: c.size });
			if (asked.hashes.has(c.hash) && !asked.missing.has(c.hash)) continue;
			asked.missing.delete(c.hash);
			asked.hashes.add(c.hash);
			await this.api.putChunk(c.hash, c.bytes);
			sent(c.size);
			if (this.progress) this.progress.uploaded.bytes += c.size;
		}
		return { hash: await contentHash(chunks), size: chunks.reduce((n, c) => n + c.size, 0), chunks };
	}

	/** Which of `hashes` the server doesn't have, asking `LIMITS.missingBatch` at a time. */
	async missing(hashes: string[]): Promise<Set<string>> {
		const out = new Set<string>();
		for (let i = 0; i < hashes.length; i += LIMITS.missingBatch) for (const h of await this.api.missing(hashes.slice(i, i + LIMITS.missingBatch))) out.add(h);
		return out;
	}

	/**
	 * @description Fetches the chunks of small files before their turn, many with one request: `download` and `text` find them here then, once.
	 *   What doesn't come this way they fetch by themselves, so nothing that fails here is told of: whoever needs a file meets it again.
	 * → NOTE: not while a limit on mobile data holds, which is asked for one file at a time, as it goes.
	 * @param files - in the order they are about to be fetched. Left out: larger ones, notes, and what is past `LIMITS.aheadBytes`
	 */
	async bringAhead(files: readonly FileMeta[]): Promise<void> {
		if (!this.ahead.isWorthAsking || (this.gate && this.gate.limits())) return;
		const { round } = this.ahead;
		const bundles = bundlesOf(files, (hash) => !!this.brought(hash)).values();
		let came = 0;
		let failure: { why: unknown } | null = null;
		const bring = async () => {
			for (const wanted of bundles) {
				try {
					const chunks = await this.api.chunkBundle([...wanted.keys()]);
					const bytes = [...chunks.values()].reduce((n, chunk) => n + chunk.length, 0);
					came += bytes;
					await this.gate?.spent(bytes);
					for (const [hash, uses] of wanted) {
						const bytes = chunks.get(hash);
						if (bytes && (await sha256(bytes)) === hash) this.ahead.put(round, hash, { bytes, uses, at: this.now() }, bytes.length);
					}
				} catch (e) {
					// RECOVER: see above.
					failure ??= { why: e };
				}
				if (failure || round !== this.ahead.round) return;
			}
		};
		await Promise.all(Array.from({ length: BUNDLES_AT_ONCE }, bring));
		// (Together they count as one question: a moment without a connection fails all that are on their way.)
		if (came) this.ahead.answered();
		else if (failure) this.ahead.failed((failure as { why: unknown }).why);
	}

	/** Whether a file is here already, all of it (`bringAhead`), and not too old, for whoever fetches it next. */
	isHere(file: FileMeta): boolean {
		return !!file.chunks && file.chunks.every(({ hash }) => !!this.brought(hash));
	}

	/** A chunk that `bringAhead` fetched, if it may still be used (`AHEAD_MS`): one that is too old is let go of. */
	private brought(hash: string): { bytes: Uint8Array; uses: number } | undefined {
		const chunk = this.ahead.get(hash);
		if (!chunk || this.now() - chunk.at <= AHEAD_MS) return chunk;
		this.ahead.drop(hash);
		return undefined;
	}

	/** Lets go of what `bringAhead` fetched and nobody took. */
	forgetAhead(): void {
		this.ahead.clear();
	}

	/** One chunk's bytes, fetched now unless they are here already. @param travelled - told how many came for this */
	private async chunk(hash: string, travelled: (bytes: number) => void): Promise<Uint8Array> {
		const brought = this.brought(hash);
		if (brought) {
			if (--brought.uses <= 0) this.ahead.drop(hash);
			return brought.bytes;
		}
		const bytes = await this.api.getChunk(hash);
		travelled(bytes.length);
		return bytes;
	}

	/**
	 * Downloads a file's chunks, checking each hash, into a temporary file renamed into place. The chunk list must
	 * add up to the file's recorded size and hash first: a list that doesn't is refused, never written. While it
	 * runs, `Progress.file` names it with its bytes so far.
	 * @param where - asked once it has all arrived (`VaultFs.write`): the file at `path` may have been saved meanwhile.
	 *   Left out only where nothing but sync writes at `path`
	 * @returns where it went, or null when `where` dropped it
	 */
	async download(meta: FileMeta, path: string, where?: () => Promise<Landing | null>): Promise<string | null> {
		await this.gate?.check(path, meta.size);
		const progress = this.progress;
		const chunks = meta.chunks ?? [];
		if (chunks.reduce((n, c) => n + c.size, 0) !== meta.size || (await contentHash(chunks)) !== meta.hash) throw new SyncError('bad-hash');
		// Its own entry, so a later download can't be cleared by this one's end: several run at once (a pass's pool),
		// and `Progress.file` names the one started last.
		const file = { path, bytesDone: 0, bytesTotal: meta.size };
		let got = 0;
		const chunk = (hash: string) => this.chunk(hash, (bytes) => (got += bytes));
		async function* pieces(): AsyncGenerator<Uint8Array> {
			for (const c of chunks) {
				const bytes = await chunk(c.hash);
				if (bytes.length !== c.size || (await sha256(bytes)) !== c.hash) throw new SyncError('bad-hash');
				if (progress) {
					progress.downloaded.bytes += bytes.length;
					file.bytesDone += bytes.length;
				}
				yield bytes;
			}
		}
		if (progress) progress.file = file;
		try {
			const at = await this.fs.write(path, pieces(), where);
			this.gate?.passed(path);
			return at;
		} finally {
			if (progress?.file === file) progress.file = null;
			await this.gate?.spent(got);
		}
	}

	/** A text file's content, read into memory (a conflict's other side): counted, never refused (see `TransferGate`). */
	async text(meta: FileMeta): Promise<string> {
		const parts: Uint8Array[] = [];
		let got = 0;
		try {
			for (const c of meta.chunks ?? []) parts.push(await this.chunk(c.hash, (bytes) => (got += bytes)));
		} finally {
			await this.gate?.spent(got);
		}
		const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
		let o = 0;
		for (const p of parts) {
			out.set(p, o);
			o += p.length;
		}
		return new TextDecoder().decode(out);
	}
}

/**
 * @description The chunks of small files in bundles as they are asked for, each hash with how often it is wanted: once for each time a file has it.
 *   The first file for which there is no room ends them (`LIMITS.aheadBytes`).
 * @param isHere - whether a chunk needs no asking for
 */
function bundlesOf(files: readonly FileMeta[], isHere: (hash: string) => boolean): Map<string, number>[] {
	const wanted = new Map<string, { size: number; uses: number }>();
	let room: number = LIMITS.aheadBytes;
	for (const { kind, deleted, size, chunks = [] } of files) {
		if (kind !== 'blob' || deleted || size > SMALL_FILE) continue;
		const fresh = chunks.filter(({ hash }) => !isHere(hash));
		room -= fresh.reduce((n, chunk) => n + (wanted.has(chunk.hash) ? 0 : chunk.size), 0);
		if (room < 0) break;
		for (const { hash, size } of fresh) wanted.set(hash, { size, uses: (wanted.get(hash)?.uses ?? 0) + 1 });
	}

	const bundles: Map<string, number>[] = [];
	let bytes = Infinity;
	for (const [hash, { size, uses }] of wanted) {
		if (bytes + size > BUNDLE_BYTES || bundles.at(-1)!.size === LIMITS.chunkBundleMax) {
			bundles.push(new Map());
			bytes = 0;
		}
		bundles.at(-1)!.set(hash, uses);
		bytes += size;
	}
	return bundles;
}
