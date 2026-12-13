/*
	──────────────────────────────
	      Which PDF is this?
	──────────────────────────────
	A PDF is told apart from other versions of itself by its size and SHA-256 (design → When the PDF itself
	changes), never by PDF.js's fingerprint alone: editors keep a file's first `/ID` when they change it.

	→ NOTE: hashing reads the whole file, so it's done only when a companion note needs it (to compare, or to
	  record on its first save), and kept per path, size and modified time for the session.
*/

/** A PDF's identity, as the companion note's header records it. */
export interface PdfFingerprint {
	/** SHA-256 of the file's bytes, lower-case hex. */
	sha256: string
	/** Bytes. */
	size: number
}

/** SHA-256 of some bytes, lower-case hex (Web Crypto, in Electron and on phones). */
export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', bytes as ArrayBuffer)
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Fingerprints worked out this session, by `path|size|mtime`. */
const known = new Map<string, Promise<PdfFingerprint>>()

/**
 * A file's fingerprint, worked out once per version of it.
 * @param file - its path and `stat` (size and modified time tell versions apart cheaply)
 * @param read - reads its bytes (`vault.readBinary`)
 */
export function fingerprintOf(file: { path: string; stat: { size: number; mtime: number } }, read: () => Promise<ArrayBuffer>): Promise<PdfFingerprint> {
	const key = `${file.path}|${file.stat.size}|${file.stat.mtime}`
	let found = known.get(key)
	if (!found) {
		found = read().then(async (bytes) => ({ sha256: await sha256Hex(bytes), size: bytes.byteLength }))
		known.set(key, found)
		// A read that failed (the file went away) is tried again next time.
		found.catch(() => known.delete(key))
	}
	return found
}
