import type { Reader } from './access';
import type { Files } from './files';
import type { Sql } from './sql';

/**
 * @description What a chunk bundle (http/bundle.ts) may send: each asked chunk's size, in request order, when the
 *   reader may read it and the vault holds it; null for every other hash. One vault call answers the whole bundle,
 *   and readability is `Files.canReadChunk`'s own, hash by hash (sharing decides; nothing here looks at access
 *   itself). A bundle also needs the chunk's row in `chunks` for its size, which a single chunk read doesn't: a
 *   readable chunk with no row is answered absent, and the client then fetches it on its own.
 * @param files - the vault's files
 * @param sql - the vault's database, for the chunks' recorded sizes
 * @param reader - who reads: the caller, or the person a presync code is for (phone-links.ts `presyncReader`)
 * @param hashes - the asked chunks' SHA-256 hex, at most `LIMITS.chunkBundleMax` (the request schema checks it); a
 *   repeated one is answered at each place it is asked
 * @returns one entry per hash: its size in bytes, or null for absent
 */
export function readableChunkSizes(files: Files, sql: Sql, reader: Reader, hashes: readonly string[]): (number | null)[] {
	const unique = [...new Set(hashes)];
	if (!unique.length) return [];
	const held = new Map(
		sql.all<{ hash: string; size: number }>(`SELECT hash, size FROM chunks WHERE hash IN (${unique.map(() => '?').join(',')})`, ...unique).map((r) => [r.hash, r.size])
	);
	const sizes = new Map(unique.map((hash) => [hash, held.has(hash) && files.canReadChunk(reader, hash) ? held.get(hash)! : null]));
	return hashes.map((hash) => sizes.get(hash) ?? null);
}
