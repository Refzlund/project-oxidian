import { expect, test } from 'bun:test';
import { markdownLinkAddress } from './markdown-link';

/** Obsidian 1.15.1's markdown-link pattern (`ia` in its worker.js), the oracle: its group 5 is the address. */
const OBSIDIAN = /^(!?\[)(.*?)(]\(\s*)((<[^>]*?>|[^ "]+?)(\s+([^ ]+|"[^"]+"|'[^']+'|\([^']+\)))?)?(\s*\))$/;
/** The pattern's answer: its group 5; null for a match without one (Obsidian's reader throws on it); undefined for none. */
const pattern = (s: string) => {
	const m = OBSIDIAN.exec(s);
	return m ? (m[5] ?? null) : undefined;
};

/** A seeded random source, so a failure repeats. */
function rng(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

test('the same address as the pattern, on hand-picked texts', () => {
	const texts = [
		'[a](b)', '[a](Some%20Note.md "title")', "[a](b 'c')", '[a](b (c))', '[a](<My Note.md>)', '[a](<x> "t")', '[a]()', '[a]( )',
		'[a](b c)', '[a](b c d)', '[](x)', '![a](b)', '[a](b)c)', '[a](b](c)', '[a]\n(b)', '[a\n](b)', '[a](b\tc)', '[a](\tb\t)',
		'[a](b "c" )', '[a](b "c" d)', '[a](<b)', '[a](b>)', '[x](y) [z](w)', '[a](b "c"d)', '[a](b (c)d)', "[a](b 'c'd)",
	];
	for (const s of texts) expect({ s, got: markdownLinkAddress(s) }).toEqual({ s, got: pattern(s) });
});

test('the same address as the pattern, on 30 000 generated texts', () => {
	const rand = rng(1219);
	const ALPHABET = ['[', ']', '(', ')', '](', '<', '>', '"', "'", ' ', ' ', '\t', '\n', 'a', 'b', '!', '#', ':', ' '];
	let links = 0;
	let empty = 0;
	for (let n = 0; n < 30000; n++) {
		const middle = Array.from({ length: Math.floor(rand() * 12) }, () => ALPHABET[Math.floor(rand() * ALPHABET.length)]).join('');
		const s = (rand() < 0.15 ? '!' : '') + (rand() < 0.9 ? '[' : '') + middle + (rand() < 0.9 ? ')' : '');
		const expected = pattern(s);
		if (typeof expected === 'string') links++;
		if (expected === null) empty++;
		expect({ s, got: markdownLinkAddress(s) }).toEqual({ s, got: expected });
	}
	// Enough of them links, or the comparison grades little.
	expect(links).toBeGreaterThan(2000);
	expect(empty).toBeGreaterThan(100);
});

test('texts the pattern takes minutes over are answered at once, as the pattern answers them when short', () => {
	// A run of tabs shared out between the address, the spaces and the title (the pattern: 13 s at 800 tabs).
	const makers = [(k: number) => '[a](b' + '\t'.repeat(k) + ' x y)', (k: number) => '[a](b' + '\t'.repeat(k) + ' "t")', (k: number) => '[' + '](< '.repeat(k) + ')'];
	for (const make of makers) {
		const short = pattern(make(6));
		for (const k of [1, 2, 3, 6]) expect(markdownLinkAddress(make(k))).toBe(pattern(make(k)));
		const t = performance.now();
		expect(markdownLinkAddress(make(100_000))).toBe(short);
		expect(performance.now() - t).toBeLessThan(1000);
	}
});
