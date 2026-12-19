import { expect, test } from 'bun:test';
import { asciiTail } from '../src/core/sharing';

/**
 * `asciiTail` narrows a bare-name embed's lookup with SQLite's ASCII-only `lower`: sound only if each character it
 * keeps is lower case of nothing but itself and its ASCII capital. Checked over every code point.
 */
test('only k and i, of the ASCII a lower-cased name may hold, are lower case of anything beyond themselves and their capitals', () => {
	const others = new Map<string, string[]>();
	for (let cp = 0; cp <= 0x10ffff; cp++) {
		if (cp >= 0xd800 && cp <= 0xdfff) continue;
		const s = String.fromCodePoint(cp);
		for (const ch of s.toLowerCase()) {
			if (ch.charCodeAt(0) > 0x7f || ch === s || ch.toUpperCase() === s) continue;
			others.set(ch, [...(others.get(ch) ?? []), `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`]);
		}
	}
	expect(Object.fromEntries(others)).toEqual({ k: ['U+212A'], i: ['U+0130'] });
});

test('the tail stops before k, i or anything beyond ASCII', () => {
	expect(asciiTail('photo.png')).toBe('photo.png');
	expect(asciiTail('pas ødegaard.png')).toBe('degaard.png');
	expect(asciiTail('kitten.png')).toBe('tten.png');
	expect(asciiTail('i̇stanbul.png')).toBe('stanbul.png');
	expect(asciiTail('ø')).toBe('');
	expect(asciiTail('')).toBe('');
});
