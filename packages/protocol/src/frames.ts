/**
 * Binary socket frames: one type byte, one byte for the file id's length, the file id (ASCII), then the payload.
 * JSON frames carry control messages; these carry Yjs updates and cursors.
 */
/**
 * `updates` (server 0.1.17+, which says its version in "welcome"): one edit that touched several segments of a note, as one message the server
 * applies all together or not at all. Its `file` is the note's file id; its payload is `encodeUpdates`.
 */
export const FRAME = { update: 1, awareness: 2, updates: 3 } as const;
export type FrameType = (typeof FRAME)[keyof typeof FRAME];

export interface Frame {
	type: FrameType;
	file: string;
	payload: Uint8Array;
}

export function encodeFrame(frame: Frame): Uint8Array {
	const id = new TextEncoder().encode(frame.file);
	if (id.length > 255) throw new Error('file id too long');
	const out = new Uint8Array(2 + id.length + frame.payload.length);
	out[0] = frame.type;
	out[1] = id.length;
	out.set(id, 2);
	out.set(frame.payload, 2 + id.length);
	return out;
}

export function decodeFrame(data: ArrayBuffer | Uint8Array): Frame | null {
	const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
	if (bytes.length < 2) return null;
	const type = bytes[0];
	if (type !== FRAME.update && type !== FRAME.awareness && type !== FRAME.updates) return null;
	const len = bytes[1];
	if (bytes.length < 2 + len) return null;
	const file = new TextDecoder().decode(bytes.subarray(2, 2 + len));
	return { type, file, payload: bytes.slice(2 + len) };
}

/** Several segments' updates: for each, a byte for the key's length, the key (ASCII), 4 bytes of length, the update. */
export function encodeUpdates(parts: readonly (readonly [string, Uint8Array])[]): Uint8Array {
	const enc = new TextEncoder();
	const keys = parts.map(([k]) => enc.encode(k));
	let size = 0;
	keys.forEach((k, i) => {
		if (k.length > 255) throw new Error('segment key too long');
		size += 1 + k.length + 4 + parts[i][1].length;
	});
	const out = new Uint8Array(size);
	const view = new DataView(out.buffer);
	let at = 0;
	keys.forEach((k, i) => {
		out[at++] = k.length;
		out.set(k, at);
		at += k.length;
		view.setUint32(at, parts[i][1].length);
		at += 4;
		out.set(parts[i][1], at);
		at += parts[i][1].length;
	});
	return out;
}

/** The parts of an `updates` frame, or null when it's malformed. */
export function decodeUpdates(payload: Uint8Array): [string, Uint8Array][] | null {
	const dec = new TextDecoder();
	const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
	const parts: [string, Uint8Array][] = [];
	let at = 0;
	while (at < payload.length) {
		const len = payload[at++];
		if (at + len + 4 > payload.length) return null;
		const key = dec.decode(payload.subarray(at, at + len));
		at += len;
		const size = view.getUint32(at);
		at += 4;
		if (at + size > payload.length) return null;
		parts.push([key, payload.slice(at, at + size)]);
		at += size;
	}
	return parts.length ? parts : null;
}
