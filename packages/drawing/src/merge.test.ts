import { describe, expect, test } from 'bun:test';
import { asSaved, parseDrawing, serializeDrawing, type ParsedDrawing } from './format';
import { mergeDrawings } from './merge';
import type { DrawingElement } from './model';

/*
	Merging drawings while comments roll out (`Comments (design).md` → Rolling it out). A device older than
	comments reads a pin's line as one it can't read (`broken`) and writes it back after its elements. Every
	merge must keep both sides' pins, whichever device runs it and whichever side is whose.
*/

const header = '{"version":1}';
const rect: DrawingElement = { id: 'a7c2kd0s', type: 'rectangle', x: 0, y: 0, w: 100, h: 50 };
const pin: DrawingElement = { id: 'pz81q0ad', type: 'comment', x: 92, y: 7.5, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'a7c2kd0s', fx: 0.92, fy: 0.15 } };
const otherPin: DrawingElement = { id: 'pz81q0ae', type: 'comment', x: 300, y: 300, w: 0, h: 0, thread: 'k3a9x2m2' };

/** A block's text holding `elements`, as any device writes it. */
const blockOf = (...elements: DrawingElement[]) => serializeDrawing({ version: 1, elements });

/** How a device that doesn't know `comment` reads a block: each pin's line is kept as a line it can't read. */
function readAsOlderDevice(source: string): ParsedDrawing {
	const lines = source.split('\n');
	const pins = lines.filter((line) => line.includes('"type":"comment"'));
	const drawing = parseDrawing(lines.filter((line) => !pins.includes(line)).join('\n'));
	return pins.length ? { ...drawing, broken: [...(drawing.broken ?? []), ...pins] } : drawing;
}

/** Whether a merged drawing, saved, still holds `el`'s line (as an element or as a line kept as it was). */
const keeps = (merged: ParsedDrawing, el: DrawingElement) => serializeDrawing(merged).split('\n').includes(JSON.stringify(el));

describe('a pin made on one device, a shape moved on another', () => {
	const base = blockOf(rect);
	const withPin = blockOf(rect, pin);
	// The older device moved the shape; it never saw the pin.
	const moved = blockOf({ ...rect, x: 40 });

	test('merged on a device that knows comments, either side ours: the pin and the move are both kept', () => {
		for (const [ours, theirs] of [
			[withPin, moved],
			[moved, withPin]
		]) {
			const { drawing, conflicts } = mergeDrawings(parseDrawing(base), parseDrawing(ours), parseDrawing(theirs));
			expect(drawing.elements).toEqual([{ ...rect, x: 40 }, pin]);
			expect(drawing.broken).toBeUndefined();
			expect(conflicts).toEqual([]);
		}
	});

	test("merged on a device that doesn't know comments, either side ours: the pin's line is kept as it was", () => {
		for (const [ours, theirs] of [
			[withPin, moved],
			[moved, withPin]
		]) {
			const { drawing } = mergeDrawings(readAsOlderDevice(base), readAsOlderDevice(ours), readAsOlderDevice(theirs));
			expect(drawing.elements).toEqual([{ ...rect, x: 40 }]);
			expect(keeps(drawing, pin)).toBe(true);
			// And read again where comments are known, it's the pin.
			expect(parseDrawing(serializeDrawing(drawing)).elements).toEqual([{ ...rect, x: 40 }, pin]);
		}
	});
});

describe('pins made on both devices at once', () => {
	const base = blockOf(rect);
	const ours = blockOf(rect, pin);
	const theirs = blockOf(rect, otherPin);

	test('a device that knows comments keeps both', () => {
		const { drawing } = mergeDrawings(parseDrawing(base), parseDrawing(ours), parseDrawing(theirs));
		// (Theirs goes after the element it came after, as for any element.)
		expect(drawing.elements).toEqual([rect, otherPin, pin]);
	});

	test("a device that doesn't know their kind keeps both sides' lines, ours first, whichever side is whose", () => {
		const one = mergeDrawings(readAsOlderDevice(base), readAsOlderDevice(ours), readAsOlderDevice(theirs)).drawing;
		expect(one.broken).toEqual([JSON.stringify(pin), JSON.stringify(otherPin)]);
		const other = mergeDrawings(readAsOlderDevice(base), readAsOlderDevice(theirs), readAsOlderDevice(ours)).drawing;
		expect(other.broken).toEqual([JSON.stringify(otherPin), JSON.stringify(pin)]);
	});
});

describe("lines a device can't read", () => {
	const unknown = '{"id":"t1","type":"tape","x":0,"y":0}';
	const garbled = '{"id":"r2","type":"rect';

	test('both sides keep their own; a line both had stays once', () => {
		const base = parseDrawing(`${header}\n${garbled}`);
		const ours = parseDrawing(`${header}\n${garbled}\n${unknown}`);
		const theirs = parseDrawing(`${header}\n${garbled}\n{"id":"t2","type":"tape","x":5,"y":5}`);
		expect(mergeDrawings(base, ours, theirs).drawing.broken).toEqual([garbled, unknown, '{"id":"t2","type":"tape","x":5,"y":5}']);
	});

	test('a line one side removed while the other kept it as it was stays removed, from either side', () => {
		const base = parseDrawing(`${header}\n${unknown}\n${garbled}`);
		const kept = parseDrawing(`${header}\n${unknown}\n${garbled}`);
		const removed = parseDrawing(`${header}\n${garbled}`);
		expect(mergeDrawings(base, kept, removed).drawing.broken).toEqual([garbled]);
		expect(mergeDrawings(base, removed, kept).drawing.broken).toEqual([garbled]);
	});

	test('none left: no `broken` at all, and the header is merged as before', () => {
		const base = parseDrawing(`{"version":1,"background":"grid"}\n${unknown}`);
		const ours = parseDrawing('{"version":1,"background":"grid"}');
		const theirs = parseDrawing(`{"version":1,"background":"dots"}\n${unknown}`);
		const { drawing } = mergeDrawings(base, ours, theirs);
		expect(drawing.broken).toBeUndefined();
		expect(drawing.background).toBe('dots');
		expect(Object.keys(drawing)).not.toContain('broken');
	});
});

test('an element with something else than points where others have those is read as it is', () => {
	for (const points of ['[1,2.345]', '[null]', '[[1,"a"]]', '{}']) {
		const line = `{"id":"r","type":"rectangle","x":1,"y":2,"w":3,"h":4,"points":${points}}`;
		expect(serializeDrawing(parseDrawing(line))).toBe(`{"version":1}\n${line}`);
	}
});

describe('a stroke with finer numbers than are written', () => {
	const fine = { id: 's1', type: 'stroke', x: 10.1234, y: 20.4567, w: 30.7071, h: 5.0001, points: [[0, 0, 0.537], [30.7071, 5.0001, 0.612]], size: 4 } as unknown as DrawingElement;
	/** In a file as another program wrote it. */
	const inFile = [header, JSON.stringify(rect), JSON.stringify(fine)].join('\n');

	test('is read as it is written, so its deletion isn’t taken for a change where only the rest was saved since', () => {
		// (The second: the whole drawing on one line.)
		for (const source of [inFile, JSON.stringify({ version: 1, elements: [rect, fine] })]) {
			const base = parseDrawing(source);
			const savedThere = parseDrawing(serializeDrawing({ ...base, elements: [{ ...rect, x: 5 }, base.elements[1]] }));
			const { drawing, conflicts } = mergeDrawings(base, { ...base, elements: [base.elements[0]] }, savedThere);
			expect(drawing.elements).toEqual([{ ...rect, x: 5 }]);
			expect(conflicts).toEqual([]);
		}
	});

	test('turned back to none (or as good as), it has no angle, as one never turned', () => {
		expect(asSaved([{ ...rect, angle: 0 }, { ...rect, angle: 0.001 }])).toEqual([rect, rect]);
		expect(parseDrawing(`${header}\n${JSON.stringify({ ...rect, angle: 0 })}`).elements).toEqual([rect]);
	});

	test('is held as it is written (`asSaved`), what needs no rounding as the same object', () => {
		const held = asSaved([rect, fine]);
		expect(held).toEqual(parseDrawing(serializeDrawing({ version: 1, elements: [rect, fine] })).elements);
		expect(held[0]).toBe(rect);
		expect(asSaved(held)).toBe(held);
		// (And the one given isn't touched.)
		expect(fine.x).toBe(10.1234);
	});
});
