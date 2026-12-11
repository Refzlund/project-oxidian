import { createChunker, DEFAULT_CHUNKING, type ChunkerOptions } from './chunker';
import { hashChunk, type HashedChunk } from './hash';

/** Cuts a stream of pieces into hashed chunks, holding at most one chunk at a time. */
export async function* chunkStream(
	pieces: AsyncIterable<Uint8Array>,
	options: ChunkerOptions = DEFAULT_CHUNKING
): AsyncGenerator<HashedChunk> {
	const chunker = createChunker(options);
	for await (const piece of pieces) {
		for (const chunk of chunker.push(piece)) yield await hashChunk(chunk);
	}
	for (const chunk of chunker.end()) yield await hashChunk(chunk);
}
