/** Lines with their endings kept, so joining them gives the text back exactly. */
export function splitLines(text: string): string[] {
	if (text === '') return [];
	return text.split(/(?<=\n)/);
}

/**
 * Matches between two line lists along a longest common subsequence (Myers' O(ND) diff).
 * Returns, for each index of `a`, the matched index in `b`, or -1. Null when the texts differ too much to diff
 * cheaply (`maxEdits`), so callers fall back to a conflict copy rather than burn memory.
 */
export function matchLines(a: readonly string[], b: readonly string[], maxEdits = 4000): Int32Array | null {
	const result = new Int32Array(a.length).fill(-1);
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) {
		result[start] = start;
		start++;
	}
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA--;
		endB--;
		result[endA] = endB;
	}
	const n = endA - start;
	const m = endB - start;
	if (n === 0 || m === 0) return result;

	const max = Math.min(n + m, maxEdits);
	const offset = max + 1;
	const v = new Int32Array(2 * max + 3);
	const trace: Int32Array[] = [];
	let found = -1;
	for (let d = 0; d <= max && found < 0; d++) {
		trace.push(v.slice());
		for (let k = -d; k <= d; k += 2) {
			let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
			let y = x - k;
			while (x < n && y < m && a[start + x] === b[start + y]) {
				x++;
				y++;
			}
			v[offset + k] = x;
			if (x >= n && y >= m) {
				found = d;
				break;
			}
		}
	}
	if (found < 0) return null;

	let x = n;
	let y = m;
	for (let d = found; d > 0; d--) {
		const prev = trace[d];
		const k = x - y;
		const prevK = k === -d || (k !== d && prev[offset + k - 1] < prev[offset + k + 1]) ? k + 1 : k - 1;
		const prevX = prev[offset + prevK];
		const prevY = prevX - prevK;
		while (x > prevX && y > prevY) {
			x--;
			y--;
			result[start + x] = start + y;
		}
		x = prevX;
		y = prevY;
	}
	while (x > 0 && y > 0) {
		x--;
		y--;
		result[start + x] = start + y;
	}
	return result;
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((line, i) => line === b[i]);

/**
 * Three-way line merge: changes from both sides apply when they touch different lines; overlapping different
 * changes are a conflict, and the caller keeps a conflict copy. Identical changes on both sides merge.
 */
export function merge3(base: string, ours: string, theirs: string): { text: string } | { conflict: true } {
	if (ours === theirs) return { text: ours };
	if (base === ours) return { text: theirs };
	if (base === theirs) return { text: ours };
	const o = splitLines(base);
	const a = splitLines(ours);
	const b = splitLines(theirs);
	const ma = matchLines(o, a);
	const mb = matchLines(o, b);
	if (!ma || !mb) return { conflict: true };

	const out: string[] = [];
	let i = 0;
	let j = 0;
	let k = 0;
	while (i < o.length || j < a.length || k < b.length) {
		if (i < o.length && ma[i] === j && mb[i] === k) {
			out.push(o[i]);
			i++;
			j++;
			k++;
			continue;
		}
		let s = i;
		while (s < o.length && !(ma[s] >= j && mb[s] >= k)) s++;
		const ja = s < o.length ? ma[s] : a.length;
		const kb = s < o.length ? mb[s] : b.length;
		const baseC = o.slice(i, s);
		const aC = a.slice(j, ja);
		const bC = b.slice(k, kb);
		if (same(aC, baseC)) out.push(...bC);
		else if (same(bC, baseC) || same(aC, bC)) out.push(...aC);
		else return { conflict: true };
		i = s;
		j = ja;
		k = kb;
	}
	return { text: out.join('') };
}
