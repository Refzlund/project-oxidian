import { isElement, type DrawingElement } from './model';

/*
	──────────────────────────────
	  A block's lines, written over
	──────────────────────────────
	Two people who change one shape at the same moment each leave a line of it in the note. Everybody sees the first. The others stay
	where they are until somebody changes that very shape: then all of its lines go, and one new line stands for them.

	→ KEY: so changing another shape touches no line of it, not even to tidy up. Two who tidied at once each kept another line and
	  took the other's out, and the shape was gone. And a line written anew as a tidy-up brought back what somebody else had just deleted
	  or moved on.
	→ KEY: they keep their place among the lines too: a line that is moved is taken out and written anew. So to bring a shape to the front
	  is to change it: written there all together, its lines were twice as many each time two people did so at once.
*/

/** The lines that a block's `elements` are written as, with those that aren't shown and stay (see above). */
export function linesOver(elements: readonly DrawingElement[], lineOf: (element: DrawingElement) => string, over: string): string[] {
	const lines = elements.map(lineOf);
	const had = over.split(/\r?\n/);
	const places = new Map<string, number[]>();
	had.forEach((line, at) => {
		const id = idOf(line);
		if (id !== null) places.set(id, [...(places.get(id) ?? []), at]);
	});
	if (![...places.values()].some((of) => of.length > 1)) return lines;

	const slots = new Map(elements.map(({ id }, slot) => [id, slot]));
	/** Where the shown line of each of `elements` is, and whose each one that stays unseen is. */
	const shown = new Map<string, number>();
	const stays = new Map<number, string>();
	for (const [id, slot] of slots) {
		const all = places.get(id) ?? [];
		const own = all.length > 1 ? all.filter((at) => elementOf(had[at])) : all;
		if (!own.length) continue;
		shown.set(id, own[0]);
		if (own.length === 1 || lineOf(elementOf(had[own[0]])!) !== lines[slot]) continue;
		lines[slot] = had[own[0]];
		for (const at of own.slice(1)) stays.set(at, id);
	}
	if (!stays.size) return lines;

	// Each after the last shown one before it that is where it was. Those of a shape that is moved among the others go.
	const inOrder = longestRising([...slots.keys()].flatMap((id) => shown.get(id) ?? []));
	const slotAt = new Map([...shown].filter(([, at]) => inOrder.has(at)).map(([id, at]) => [at, slots.get(id)!]));
	const after = new Map<number, string[]>();
	let last = 0;
	had.forEach((line, at) => {
		last = slotAt.get(at) ?? last;
		const id = stays.get(at);
		if (id === undefined || !inOrder.has(shown.get(id)!)) return;
		after.set(last, [...(after.get(last) ?? []), line]);
	});
	return lines.flatMap((line, slot) => [line, ...(after.get(slot) ?? [])]);
}

/** The id of the element that a line may be. (Its start says it as Oxidian writes it: a stroke's thousand points aren't read for it.) */
function idOf(line: string): string | null {
	const written = /^\{"id":"([^"\\]+)"/.exec(line);
	if (written) return written[1];
	return line.includes('"id"') ? (elementOf(line)?.id ?? null) : null;
}

function elementOf(line: string): DrawingElement | null {
	try {
		const value: unknown = JSON.parse(line);
		return isElement(value) ? value : null;
	} catch (error) {
		// (Broken by a merge, or typed in by hand: `ParsedDrawing.broken` keeps it.)
		if (error instanceof SyntaxError) return null;
		throw error;
	}
}

/** The most of `numbers` (each once) that rise from first to last, the rest left out. The highest comes first. */
export function longestRising(numbers: readonly number[]): Set<number> {
	// By length less one: the lowest number a rising run of that length ends in so far. And what each number followed.
	const ends: number[] = [];
	const before = new Map<number, number | undefined>();
	for (const number of numbers) {
		let [low, high] = [0, ends.length];
		while (low < high) {
			const middle = (low + high) >> 1;
			if (ends[middle] < number) low = middle + 1;
			else high = middle;
		}
		before.set(number, ends[low - 1]);
		ends[low] = number;
	}
	const rising = new Set<number>();
	for (let at = ends.at(-1); at !== undefined; at = before.get(at)) rising.add(at);
	return rising;
}
