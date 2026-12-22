/*
	──────────────────────────────
	         Chunk bundles
	──────────────────────────────
	Many chunks in one answer (`POST chunks/bundle`, and a phone's `presync/<code>/chunks/bundle`), so a first
	download of thousands of small attachments costs a request per 32 chunks instead of one per chunk. The vault
	decides what may be sent in one call (core/chunk-bundle.ts); this writes the frames, reading R2 as it goes.

	Frame, one per asked hash, in request order: hash (32 bytes) · flag (1 byte: 1 present, 0 absent) · length
	(8 bytes, big-endian) · that many bytes.

	→ KEY: each body is piped, never read whole, and at most `BUNDLE_READS` R2 reads are open at once: a 16 MiB answer
	  must not need 16 MiB of a 128 MB isolate.
	→ NOTE: one answer costs at most the vault check, one vault call and `LIMITS.chunkBundleMax` R2 reads: under the
	  Workers free plan's 50 subrequests.
	→ GOTCHA: a stream that fails after its frame's header went out can't be taken back, so the whole answer is
	  aborted then; a client must use only frames it read in full, from an answer that ended cleanly.
*/

/** A chunk's bytes as the platform reads them: a stream (R2) or already in memory (the local server). */
export interface BlobBody {
	body: ReadableStream<Uint8Array> | Uint8Array;
	/** Its length in bytes, as the store recorded it. */
	size: number;
}

/** Bytes before each frame's chunk: hash, flag, length. */
export const FRAME_HEAD = 32 + 1 + 8;

/** Most R2 reads open at once: the frame being written and the next ones being fetched. */
export const BUNDLE_READS = 4;

/**
 * @description Which asked chunks an answer sends: in request order, each chunk the vault offered (`sizes`) until
 *   the next would take the answer past `maxBytes`; that one and every hash after it are absent, to be asked for
 *   again. With `maxBytes` at least the largest chunk, the first chunk offered always goes, so asking again for the
 *   absent ones always sends something until none of them can be sent.
 * @param sizes - per asked hash, its size when the caller may read it and the vault holds it, else null
 * @param maxBytes - the most chunk bytes one answer carries (`LIMITS.chunkBundleBytes`)
 * @returns per asked hash, its size when this answer sends it, else null
 * @example bundlePlan([10, null, 10, 10], 25) // [10, null, 10, null]
 */
export function bundlePlan(sizes: readonly (number | null)[], maxBytes: number): (number | null)[] {
	let total = 0;
	let full = false;
	return sizes.map((size) => {
		if (size === null || full) return null;
		if (total + size > maxBytes) {
			full = true;
			return null;
		}
		total += size;
		return size;
	});
}

/**
 * @description A frame's header: the hash as 32 bytes, the flag, and the length as 8 bytes big-endian.
 * @param hash - the chunk's SHA-256 hex (the request schema checked it)
 * @param size - its length when present; null for absent (flag 0, length 0)
 */
export function frameHead(hash: string, size: number | null): Uint8Array {
	const head = new Uint8Array(FRAME_HEAD);
	for (let i = 0; i < 32; i++) head[i] = parseInt(hash.slice(i * 2, i * 2 + 2), 16);
	head[32] = size === null ? 0 : 1;
	new DataView(head.buffer).setBigUint64(33, BigInt(size ?? 0));
	return head;
}

/** A read's outcome as a value, so a read started ahead of its turn never rejects unwatched. */
type Read = { ok: true; blob: BlobBody | null } | { ok: false; error: unknown };

/**
 * @description The answer to a chunk bundle: its frames, streamed as each chunk is read.
 * @param read - reads one chunk from the store (null when it isn't there)
 * @param hashes - the asked hashes, in request order
 * @param plan - per hash, its size when sent (`bundlePlan`), else null
 * @returns an `application/octet-stream` response whose body writes itself; a read that fails, or a body whose length
 *   isn't its recorded size, aborts it (logged here: the response's status already went out)
 */
export function bundleResponse(read: (hash: string) => Promise<BlobBody | null>, hashes: readonly string[], plan: readonly (number | null)[]): Response {
	const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
	void writeFrames(writable.getWriter(), read, hashes, plan);
	return new Response(readable, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } });
}

/**
 * @description Writes every frame in order, keeping up to `BUNDLE_READS` reads open: the one being piped and the
 *   next ones fetched ahead. Ends the stream, or aborts it on any failure (a read, a store answer that doesn't match
 *   the recorded size, or the client going away), cancelling the reads still open.
 */
async function writeFrames(
	writer: WritableStreamDefaultWriter<Uint8Array>,
	read: (hash: string) => Promise<BlobBody | null>,
	hashes: readonly string[],
	plan: readonly (number | null)[]
): Promise<void> {
	const open = new Map<number, Promise<Read>>();
	let next = 0;
	const fill = () => {
		for (; open.size < BUNDLE_READS && next < plan.length; next++) {
			if (plan[next] === null) continue;
			open.set(
				next,
				read(hashes[next]).then(
					(blob): Read => ({ ok: true, blob }),
					(error): Read => ({ ok: false, error })
				)
			);
		}
	};

	// The read this loop has taken and not yet piped in full: the clean-up lets go of it too.
	let current: BlobBody | null = null;
	try {
		for (const [i, hash] of hashes.entries()) {
			// Counts this frame's read among the open ones, then takes it out: with it, the others stay at most
			// `BUNDLE_READS` until the next frame.
			fill();
			const size = plan[i];
			const outcome = size === null ? null : await open.get(i)!;
			open.delete(i);
			if (outcome && !outcome.ok) throw outcome.error;
			current = outcome?.blob ?? null;
			if (size !== null && (!current || current.size !== size)) {
				// The vault holds it, but the store doesn't, or not at this length: sent as absent, worth a look.
				console.error('chunk bundle: the store does not match the vault', hash, size, current?.size ?? null);
				await writer.write(frameHead(hash, null));
			} else {
				await writer.write(frameHead(hash, current ? size : null));
				if (current) await pipeBody(writer, current.body, size!, hash);
			}
			if (current) await cancel(current);
			current = null;
		}
		await writer.close();
	} catch (error) {
		// REPORT: the 200 and some frames already went out, so the answer can only be cut short; the client discards it.
		console.error('chunk bundle failed', error);
		if (current) await cancel(current);
		for (const pending of open.values()) {
			const outcome = await pending;
			if (outcome.ok && outcome.blob) await cancel(outcome.blob);
		}
		await writer.abort(error).catch((e: unknown) => console.error('chunk bundle: aborting the answer failed', e));
	}
}

/**
 * @description Pipes one chunk's body into the answer, piece by piece.
 * @throws Error when the body holds more or fewer bytes than its frame's header said
 */
async function pipeBody(writer: WritableStreamDefaultWriter<Uint8Array>, body: BlobBody['body'], size: number, hash: string): Promise<void> {
	if (body instanceof Uint8Array) {
		if (body.byteLength !== size) throw new Error(`chunk ${hash}: ${body.byteLength} bytes, not ${size}`);
		await writer.write(body);
		return;
	}
	let sent = 0;
	for await (const piece of body as unknown as AsyncIterable<Uint8Array>) {
		sent += piece.byteLength;
		if (sent > size) throw new Error(`chunk ${hash}: more than ${size} bytes`);
		await writer.write(piece);
	}
	if (sent !== size) throw new Error(`chunk ${hash}: ${sent} bytes, not ${size}`);
}

/** Lets go of a body that won't be sent: an R2 stream is cancelled, so its read closes. */
async function cancel(blob: BlobBody): Promise<void> {
	if (blob.body instanceof Uint8Array) return;
	await blob.body.cancel().catch((e: unknown) => console.error('chunk bundle: cancelling a read failed', e));
}
