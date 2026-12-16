import { chunkStream, contentHash, sha256, DEFAULT_CHUNKING, type ChunkerOptions } from '@oxidian/content';
import { SyncError, type ChunkRef, type FileMeta } from '@oxidian/protocol';
import type { Api } from './api';
import type { Progress } from './progress';
import type { VaultFs } from './ports';

export interface Uploaded {
	hash: string;
	size: number;
	chunks: ChunkRef[];
}

/** Chunk uploads and downloads. One chunk is held in memory at a time, so a file's size never matters. */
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

	/** Streams a file up chunk by chunk, sending only chunks the server doesn't have. */
	async upload(path: string): Promise<Uploaded> {
		const chunks: ChunkRef[] = [];
		for await (const c of chunkStream(this.fs.read(path), this.chunking)) {
			chunks.push({ hash: c.hash, size: c.size });
			const missing = await this.api.missing([c.hash]);
			if (missing.length) {
				await this.api.putChunk(c.hash, c.bytes);
				if (this.progress) this.progress.uploaded.bytes += c.size;
			}
		}
		return { hash: await contentHash(chunks), size: chunks.reduce((n, c) => n + c.size, 0), chunks };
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
		// Its own entry, so a later download can't be cleared by this one's end (only one runs at a time today).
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
