import { expect, test } from 'bun:test';
import { RACY_MS, unchanged, type TreeRecord } from './tree';

const rec = (mtime: number, seen?: number): TreeRecord => ({ path: 'a', fileId: 'f', kind: 'blob', version: 1, hash: 'h', size: 10, mtime, seen });

test("time and size are trusted only when the record wasn't made in the same moment as the file's time", () => {
	const now = 1_000_000;
	// Recorded well after the file was written: trusted.
	expect(unchanged(rec(now - 10_000, now), { mtime: now - 10_000, size: 10 })).toBe(true);
	// Recorded within the window: a second write in the same tick would look the same, so the content is checked.
	expect(unchanged(rec(now - 500, now), { mtime: now - 500, size: 10 })).toBe(false);
	// A file dated in the future (a wrong camera clock) is trusted, not read again on every pass.
	expect(unchanged(rec(now + 365 * 86_400_000, now), { mtime: now + 365 * 86_400_000, size: 10 })).toBe(true);
	expect(unchanged(rec(now + RACY_MS / 2, now), { mtime: now + RACY_MS / 2, size: 10 })).toBe(false);
	// Records from before \`seen\` existed: trusted, as before.
	expect(unchanged(rec(now), { mtime: now, size: 10 })).toBe(true);
	// Anything different: changed.
	expect(unchanged(rec(now - 10_000, now), { mtime: now - 10_000, size: 11 })).toBe(false);
	expect(unchanged(undefined, { mtime: 1, size: 1 })).toBe(false);
});
