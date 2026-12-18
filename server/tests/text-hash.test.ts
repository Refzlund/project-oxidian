import { expect, test } from 'bun:test';
import { sha256 } from '@oxidian/content';
import { textHash } from '../src/core/text-hash';

/** The hash a device's sync engine keeps for a note (sync-client `textHash`): SHA-256 of its UTF-8 text, in hex. */
const deviceHash = (text: string) => sha256(new TextEncoder().encode(text));

test("a note's text hashes as a device's sync engine hashes it, across block boundaries and any characters", async () => {
	const texts = ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(63), 'a'.repeat(64), 'a'.repeat(1000), '---\nTitle: Café ☕ 🎉\n---\nÅ ø\n', 'x'.repeat(100_003)];
	for (const text of texts) expect({ length: text.length, hash: textHash(text) }).toEqual({ length: text.length, hash: await deviceHash(text) });
	// The standard's own example.
	expect(textHash('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
