import { toHex, type ChunkRef, type Hash } from '@oxidian/protocol';

export async function sha256(bytes: Uint8Array): Promise<Hash> {
	const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
	return toHex(new Uint8Array(digest));
}

/**
 * A whole file's hash: SHA-256 over its chunk hashes, in order. It needs only the chunk list, so neither end ever
 * hashes a large file in one piece. An empty file hashes the empty list.
 */
export async function contentHash(chunks: readonly ChunkRef[]): Promise<Hash> {
	return sha256(new TextEncoder().encode(chunks.map((c) => c.hash).join('\n')));
}

export interface HashedChunk extends ChunkRef {
	bytes: Uint8Array;
}

export async function hashChunk(bytes: Uint8Array): Promise<HashedChunk> {
	return { hash: await sha256(bytes), size: bytes.length, bytes };
}
