import { describe, expect, test } from 'bun:test';
import { newDrawingNote, otherVersions, readDrawingNote, writeDrawingNote, type ParsedDrawing } from './format';
import type { DrawingElement } from './model';

const line = (id: string, x: number, more = {}) => JSON.stringify({ id, type: 'rectangle', x, y: 0, w: 10, h: 10, ...more });
const note = (...lines: string[]) => newDrawingNote().replace('{"version":1}', ['{"version":1}', ...lines].join('\n'));
/** The lines of a note's drawing after its header, once `change` was made to its shapes. */
const after = (text: string, change: (shapes: DrawingElement[]) => DrawingElement[]) => {
	const { drawing } = readDrawingNote(text);
	const written = writeDrawingNote(text, { ...drawing, elements: change(drawing.elements) });
	return written.slice(written.indexOf('{"version"'), written.indexOf('\n```', 60)).split('\n').slice(1);
};
const [a, a2, a3, b, c] = [line('a', 0), line('a', 1), line('a', 2), line('b', 0), line('c', 0)];
const to = (id: string, x: number) => (shapes: DrawingElement[]) => shapes.map((el) => (el.id === id ? { ...el, x } : el));

describe('a shape with a line of each of those who changed it at the same moment', () => {
	test('keeps them all, where they are, as another one is changed, deleted or added', () => {
		const text = note(a, a2, b, a3, c);
		expect(after(text, (shapes) => shapes)).toEqual([a, a2, b, a3, c]);
		expect(after(text, to('b', 5))).toEqual([a, a2, line('b', 5), a3, c]);
		expect(after(text, (shapes) => shapes.filter(({ id }) => id !== 'b'))).toEqual([a, a2, a3, c]);
		expect(after(text, (shapes) => [...shapes, JSON.parse(line('d', 0))])).toEqual([a, a2, b, a3, c, line('d', 0)]);
		expect(readDrawingNote(text).drawing.elements.map((el) => otherVersions(el).length)).toEqual([2, 0, 0]);
	});

	test('has one once it is changed itself, none once it is deleted', () => {
		const text = note(a, a2, b, a3, c);
		expect(after(text, to('a', 5))).toEqual([line('a', 5), b, c]);
		expect(after(text, to('a', 2))).toEqual([a3, b, c]);
		expect(after(text, (shapes) => shapes.filter(({ id }) => id !== 'a'))).toEqual([b, c]);
	});

	test('brought to the front, it shows the same one, in one line; passed by, its lines stay in their order', () => {
		const front = (id: string) => (shapes: DrawingElement[]) => [...shapes.filter((el) => el.id !== id), ...shapes.filter((el) => el.id === id)];
		expect(after(note(a, a2, b, c), front('a'))).toEqual([b, c, a]);
		expect(after(note(a, a2, b, c), front('b'))).toEqual([a, a2, c, b]);
		// (The same as moving `c` back, which takes no line of `a` out.)
		expect(after(note(a, b, a2, c), front('b'))).toEqual([a, c, b, a2]);
	});

	test('a line as another program wrote it stays so, and one that can’t be read is no line of the shape', () => {
		const other = '{ "type": "rectangle", "id": "a", "x": 0.001, "y": 0, "w": 10, "h": 10 }';
		expect(after(note(other, a2, b), to('b', 5))).toEqual([other, a2, line('b', 5)]);
		const short = '{"id":"a","type":"rect';
		expect(after(note(short, a, b), to('b', 5))).toEqual([a, line('b', 5), short]);
		expect(after(note(short, a, a2, b), to('b', 5))).toEqual([a, a2, line('b', 5), short]);
	});

	test('Windows line endings: a line that stays gets no other for being the last', () => {
		const text = note(b, a, a2).replaceAll('\n', '\r\n');
		expect(after(text, to('b', 5))).toEqual([line('b', 5), a, a2]);
	});

	test('over another note, it has the lines of that one', () => {
		const drawing: ParsedDrawing = readDrawingNote(note(a, b)).drawing;
		expect(writeDrawingNote(note(b), drawing, note(a, a3, b))).toBe(note(a, a3, b));
		expect(writeDrawingNote(note(a, a3, b), drawing, '')).toBe(note(a, b));
	});
});
