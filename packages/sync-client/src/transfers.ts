import { chunkStream, contentHash, sha256, DEFAULT_CHUNKING, type ChunkerOptions } from '@oxidian/content';
import { LIMITS, SyncError, type ChunkRef, type FileMeta } from '@oxidian/protocol';
import type { Api } from './api';
import type { Progress } from './progress';
import type { VaultFs } from './ports';

export interface Uploaded {
	hash: string;
	size: number;
	chunks: ChunkRef[];
}

/** Chunk uploads and downloads. One chunk of a file is held in memory at a time, so a file's size never matters. */
export class Transfers {
	constructor(
		private readonly api: Api,
		private readonly fs: VaultFs,
		private readonly chunking: ChunkerOptions = DEFAULT_CHUNKING,
		private readonly progress: Progress | null = null
	) {}

	/** Hashes a file without uploading it. */
	async hashFile(path: string): Promise<Uploaded> {
		const chunks: ChunkRef[] = [];
		for await (const c of chunkStream(this.fs.read(path), this.chunking)) chunks.push({ hash: c.hash, size: c.size });
		return { hash: await contentHash(chunks), size: chunks.reduce((n, c) => n + c.size, 0), chunks };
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
	 * Downloads a file's chunks, checking each hash, into a temporary file renamed into place. The chunk list must
	 * add up to the file's recorded size and hash first: a list that doesn't is refused, never written. While it
	 * runs, `Progress.file` names it with its bytes so far.
	 */
	async download(meta: FileMeta, path: string): Promise<void> {
		const api = this.api;
		const progress = this.progress;
		const chunks = meta.chunks ?? [];
		if (chunks.reduce((n, c) => n + c.size, 0) !== meta.size || (await contentHash(chunks)) !== meta.hash) throw new SyncError('bad-hash');
		// Its own entry, so a later download can't be cleared by this one's end: several run at once (a pass's pool),
		// and `Progress.file` names the one started last.
		const file = { path, bytesDone: 0, bytesTotal: meta.size };
		async function* pieces(): AsyncGenerator<Uint8Array> {
			for (const c of chunks) {
				const bytes = await api.getChunk(c.hash);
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
			await this.fs.write(path, pieces());
		} finally {
			if (progress?.file === file) progress.file = null;
		}
	}

	async text(meta: FileMeta): Promise<string> {
		const parts: Uint8Array[] = [];
		for (const c of meta.chunks ?? []) parts.push(await this.api.getChunk(c.hash));
		const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
		let o = 0;
		for (const p of parts) {
			out.set(p, o);
			o += p.length;
		}
		return new TextDecoder().decode(out);
	}
}
