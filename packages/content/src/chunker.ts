import { LIMITS } from '@oxidian/protocol';

/** FastCDC (normalised chunking) with a fixed gear table, so every device cuts the same bytes the same way. */
export interface ChunkerOptions {
	min: number;
	avg: number;
	max: number;
}

export const DEFAULT_CHUNKING: ChunkerOptions = { min: LIMITS.chunkMin, avg: LIMITS.chunkAvg, max: LIMITS.chunkMax };

const GEAR = (() => {
	const table = new Uint32Array(256);
	let s = 0x9e3779b9;
	for (let i = 0; i < 256; i++) {
		// xorshift32, a fixed seed: the table must never change, or every chunk boundary moves.
		s ^= s << 13;
		s >>>= 0;
		s ^= s >>> 17;
		s ^= s << 5;
		s >>>= 0;
		table[i] = s;
	}
	return table;
})();

/** High bits of a left-shifted gear hash depend on the most bytes, so masks use them. */
const highMask = (bits: number) => (bits >= 32 ? 0xffffffff : ((((1 << bits) - 1) << (32 - bits)) >>> 0));

export interface Chunker {
	/** Feed bytes; returns the chunks completed so far, each a fresh copy. */
	push(bytes: Uint8Array): Uint8Array[];
	/** The last chunk, if any bytes are left. */
	end(): Uint8Array[];
}

/** What a chunker begins with. Most files are far smaller than the largest chunk, and many are read one after the other. */
const FIRST_BUFFER = 64 * 1024;

export function createChunker(options: ChunkerOptions = DEFAULT_CHUNKING): Chunker {
	const { min, avg, max } = options;
	if (!(min > 0 && min <= avg && avg <= max)) throw new Error('bad chunk sizes');
	const bits = Math.round(Math.log2(avg));
	const maskS = highMask(bits + 2);
	const maskL = highMask(Math.max(bits - 2, 1));
	let buffer = new Uint8Array(Math.min(max, FIRST_BUFFER));
	let len = 0;
	let hash = 0;

	const grow = () => {
		const larger = new Uint8Array(Math.min(max, buffer.length * 2));
		larger.set(buffer);
		buffer = larger;
	};

	const cut = (): Uint8Array => {
		const chunk = buffer.slice(0, len);
		len = 0;
		hash = 0;
		return chunk;
	};

	return {
		push(bytes) {
			const out: Uint8Array[] = [];
			for (let i = 0; i < bytes.length; i++) {
				const b = bytes[i];
				if (len === buffer.length) grow();
				buffer[len++] = b;
				if (len < min) continue;
				hash = ((hash << 1) + GEAR[b]) >>> 0;
				const mask = len < avg ? maskS : maskL;
				if ((hash & mask) === 0 || len >= max) out.push(cut());
			}
			return out;
		},
		end() {
			return len > 0 ? [cut()] : [];
		}
	};
}
