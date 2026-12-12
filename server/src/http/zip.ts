/*
	──────────────────────────────
	          Zip writer
	──────────────────────────────
	A tiny "stored" (uncompressed) zip writer for the join page's ready-made vault. It holds Oxidian's
	code (about 5 MB): deflating it would cost Worker CPU on every download, and every unzip tool reads stored entries.

	→ NOTE: no zip64, so the whole archive must stay under 4 GB (it is a few MB at most).
	→ GOTCHA: names are UTF-8 with the language-encoding flag (bit 11) set, or Windows Explorer shows a
	  vault folder named in Danish (æ, ø, å) as mojibake.
*/

/** One file in the archive: a path with `/` separators (folders are implied) and its bytes. */
export interface ZipEntry {
	/** Path inside the archive, `/`-separated, without a leading slash. */
	path: string;
	bytes: Uint8Array;
}

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

/** @description CRC-32 (IEEE), as zip stores it. */
export function crc32(bytes: Uint8Array): number {
	let c = 0xffffffff;
	// An indexed loop: `for…of` over a typed array is several times slower, and this runs over ~5 MB per download.
	for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

/**
 * @description Builds a zip archive holding `entries` uncompressed, dated `when` (DOS time, local fields).
 * @param entries - the files; each path must be unique
 * @param when - the timestamp every entry carries
 * @returns the archive's bytes
 */
export function zip(entries: ZipEntry[], when = new Date()): Uint8Array {
	const encoder = new TextEncoder();
	const time = (when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2);
	const date = ((Math.max(when.getFullYear(), 1980) - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
	const locals: Uint8Array[] = [];
	const centrals: Uint8Array[] = [];
	let offset = 0;

	for (const entry of entries) {
		const name = encoder.encode(entry.path);
		const crc = crc32(entry.bytes);
		const size = entry.bytes.length;

		const local = new Uint8Array(30 + name.length);
		const l = new DataView(local.buffer);
		l.setUint32(0, 0x04034b50, true);
		l.setUint16(4, 20, true);
		l.setUint16(6, 0x0800, true);
		l.setUint16(8, 0, true);
		l.setUint16(10, time, true);
		l.setUint16(12, date, true);
		l.setUint32(14, crc, true);
		l.setUint32(18, size, true);
		l.setUint32(22, size, true);
		l.setUint16(26, name.length, true);
		local.set(name, 30);

		const central = new Uint8Array(46 + name.length);
		const c = new DataView(central.buffer);
		c.setUint32(0, 0x02014b50, true);
		c.setUint16(4, 20, true);
		c.setUint16(6, 20, true);
		c.setUint16(8, 0x0800, true);
		c.setUint16(10, 0, true);
		c.setUint16(12, time, true);
		c.setUint16(14, date, true);
		c.setUint32(16, crc, true);
		c.setUint32(20, size, true);
		c.setUint32(24, size, true);
		c.setUint16(28, name.length, true);
		c.setUint32(42, offset, true);
		central.set(name, 46);

		locals.push(local, entry.bytes);
		centrals.push(central);
		offset += local.length + size;
	}

	const centralSize = centrals.reduce((n, b) => n + b.length, 0);
	const end = new Uint8Array(22);
	const e = new DataView(end.buffer);
	e.setUint32(0, 0x06054b50, true);
	e.setUint16(8, entries.length, true);
	e.setUint16(10, entries.length, true);
	e.setUint32(12, centralSize, true);
	e.setUint32(16, offset, true);

	const out = new Uint8Array(offset + centralSize + end.length);
	let at = 0;
	for (const part of [...locals, ...centrals, end]) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}
