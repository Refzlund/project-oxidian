import { toHex } from '@oxidian/protocol';

/** A chunk bundle's frame as a client reads it: the format spelled out here, not taken from bundle.ts. */
export interface Frame {
	hash: string;
	present: boolean;
	bytes: Uint8Array;
}

/**
 * @description Splits a chunk bundle answer into its frames: hash (32 bytes), flag (1: present, 0: absent), length
 *   (8 bytes, big-endian), then that many bytes.
 * @param answer - the whole answer body
 */
export function readFrames(answer: Uint8Array): Frame[] {
	const view = new DataView(answer.buffer, answer.byteOffset, answer.byteLength);
	const frames: Frame[] = [];
	for (let at = 0; at < answer.length; ) {
		const length = Number(view.getBigUint64(at + 33, false));
		frames.push({ hash: toHex(answer.subarray(at, at + 32)), present: answer[at + 32] === 1, bytes: answer.slice(at + 41, at + 41 + length) });
		at += 41 + length;
	}
	return frames;
}
