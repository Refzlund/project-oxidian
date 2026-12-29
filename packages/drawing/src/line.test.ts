import { describe, expect, test } from 'bun:test';
import { newDrawingNote, parseDrawing, readDrawingNote, serializeDrawing, writeDrawingNote } from './format';
import { mergeDrawings } from './merge';
import type { DrawingElement } from './model';

const header = '{"version":1}';
const line = (id: string, more = '') => `{"id":"${id}","type":"rectangle","x":0,"y":0,"w":10,"h":10${more}}`;
/** A shape's line nested too deep to be written again, as no other program would write it either: a space, and finer numbers. */
const deep = (id: string, steps = 100_000) => line(id, `, "angle":0.12345,"more":${'['.repeat(steps)}${']'.repeat(steps)}`);
const read = (...lines: string[]) => parseDrawing([header, ...lines].join('\n'));

describe('a line nested too deep to be written again (mutant: read as any other)', () => {
	test('is kept as it is, after the drawing’s other lines, whatever is written', () => {
		const drawing = read(line('a'), deep('d'), line('b'));
		expect(drawing.elements.map((el) => el.id)).toEqual(['a', 'b']);
		const written = serializeDrawing({ ...drawing, elements: [...drawing.elements, { ...drawing.elements[0], id: 'c' }] });
		expect(written).toBe([header, line('a'), line('b'), line('c'), deep('d')].join('\n'));
		expect(serializeDrawing(parseDrawing(written))).toBe(written);
	});

	test('beside other lines of the same shape, it stays once, and so do they, as another shape is changed', () => {
		const [a, a2, b] = [line('a'), line('a').replace('"x":0', '"x":1'), line('b')];
		for (const [lines, kept] of [[[deep('a'), a, b], [a]], [[a, deep('a'), b], [a]], [[a, deep('a'), a2, b], [a, a2]]]) {
			const source = [header, ...lines].join('\n');
			const drawing = parseDrawing(source);
			const elements = drawing.elements.map((el) => (el.id === 'b' ? { ...el, x: 5 } : el));
			expect(serializeDrawing({ ...drawing, elements }, source)).toBe([header, ...kept, b.replace('"x":0', '"x":5'), deep('a')].join('\n'));
		}
	});

	test('beside a line that isn’t JSON: both stay as shapes are changed, moved among one another and deleted, and saving again changes nothing, whichever line endings the note has', () => {
		const half = '{"id":"half","type":"rectangle","x":0,';
		for (const ending of ['\n', '\r\n']) {
			const withEndings = (text: string) => text.replaceAll('\n', ending);
			const lines = (...of: string[]) => of.join('\n');
			// (The opening fence keeps a plain one: with a Windows one there, a block gets plain ones throughout.)
			const note = (...of: string[]) => `# Before${ending}\`\`\`oxidian-drawing\n${withEndings(lines(header, ...of))}${ending}\`\`\`${ending}Below${ending}`;
			let text = note(deep('d'), line('a'), half, line('b'), line('c'));
			const save = (change: (elements: DrawingElement[]) => DrawingElement[]) => {
				const { drawing } = readDrawingNote(text);
				text = writeDrawingNote(text, { ...drawing, elements: change(drawing.elements) });
				const again = writeDrawingNote(text, readDrawingNote(text).drawing);
				expect(again).toBe(text);
				return readDrawingNote(text).block!.source.replace(/\r$/, '').split(/\r?\n/);
			};
			expect(save((all) => all.map((el) => (el.id === 'a' ? { ...el, x: 5 } : el)))).toEqual([header, line('a').replace('"x":0', '"x":5'), line('b'), line('c'), deep('d'), half]);
			expect(save(([a, b, c]) => [c, a, b])).toEqual([header, line('c'), line('a').replace('"x":0', '"x":5'), line('b'), deep('d'), half]);
			expect(save(([c]) => [c])).toEqual([header, line('c'), deep('d'), half]);
			expect(save(() => [])).toEqual([header, deep('d'), half]);
			// (The lines that nobody changed keep the ending they had.)
			for (const kept of [deep('d'), half]) expect(text).toContain(`${kept}${ending}`);
			expect([text.startsWith(`# Before${ending}`), text.endsWith(`Below${ending}`)]).toEqual([true, true]);
		}
	});

	test('stays with everything around it in a drawing note', () => {
		const note = `${newDrawingNote().replace(header, [header, deep('d'), line('a')].join('\n'))}\nWritten under it.\n`;
		const { drawing } = readDrawingNote(note);
		expect(writeDrawingNote(note, { ...drawing, elements: [] })).toBe(note.replace(`${deep('d')}\n${line('a')}`, deep('d')));
	});

	test('stays as two versions of the drawing are merged, whichever of them has it', () => {
		const [with_, without] = [read(line('a'), deep('d')), read(line('a'))];
		const moved = read(line('a').replace('"x":0', '"x":5'), deep('d'));
		for (const [base, ours, theirs] of [[with_, moved, with_], [without, with_, without], [without, without, with_], [with_, with_, read(line('a'), deep('d'), line('b'))]]) {
			const { drawing, conflicts } = mergeDrawings(base, ours, theirs);
			expect(drawing.broken).toEqual([deep('d')]);
			expect(conflicts).toEqual([]);
		}
		expect(mergeDrawings(with_, without, with_).drawing.broken).toBeUndefined();
	});

	test('of the drawing itself, not of a shape: kept too, and the shapes are read', () => {
		const own = `{"version":1,"more":${'['.repeat(100_000)}${']'.repeat(100_000)}}`;
		const drawing = parseDrawing([own, line('a')].join('\n'));
		const written = serializeDrawing(drawing);
		expect(written).toBe([header, line('a'), own].join('\n'));
		expect(serializeDrawing(parseDrawing(written))).toBe(written);
	});

	// (mutant: read as a drawing without settings, so that handwriting on a page of its own size stood elsewhere from then on)
	test('of the drawing itself: its settings that aren’t nested count, and are written; the shapes in it stay where they are', () => {
		const nested = `"more":${'['.repeat(100_000)}${']'.repeat(100_000)}`;
		const own = `{"version":2,"day":[100,240],"grid":true,"elements":[${line('inside')}],"deeper":{"a":[1]},${nested}}`;
		const drawing = parseDrawing([own, line('a')].join('\n'));
		expect(drawing).toEqual({ version: 2, day: [100, 240], grid: true, elements: [read(line('a')).elements[0]], broken: [own] } as object as typeof drawing);
		const written = serializeDrawing(drawing);
		expect(written).toBe(['{"version":2,"day":[100,240],"grid":true}', line('a'), own].join('\n'));
		expect(serializeDrawing(parseDrawing(written))).toBe(written);
		// One that can be read says what counts, wherever it stands. And a shape's own fields are no settings.
		for (const lines of [[own, '{"version":3,"day":[50,60]}'], ['{"version":3,"day":[50,60],"grid":true}', own]]) expect(parseDrawing(lines.join('\n'))).toEqual({ version: 3, day: [50, 60], grid: true, elements: [], broken: [own] } as object as typeof drawing);
		for (const shape of [line('s', `,"version":7,${nested}`), line('s', `,"version":7,"points":[[0,0],[1,1]],${nested}`).replace('rectangle', 'stroke')]) expect(parseDrawing(shape).version).toBe(1);
	});

	// (mutants: its list of shapes taken as a setting; a line without a version taken for the drawing's own)
	test('of the drawing itself, after a shape: an empty list of shapes in it takes none away; one without a version says nothing', () => {
		const nested = `"more":${'['.repeat(100_000)}${']'.repeat(100_000)}`;
		const [own, other] = [`{"version":2,"elements":[],${nested}}`, `{"grid":true,${nested}}`];
		expect(parseDrawing([line('a'), own, line('b'), other].join('\n'))).toEqual({ version: 2, elements: read(line('a'), line('b')).elements, broken: [own, other] } as object as ReturnType<typeof parseDrawing>);
	});

	test('one that can be written is a shape, however many points it has', () => {
		const points = JSON.stringify(Array.from({ length: 20_000 }, (_, i) => [i, 0.5]));
		expect(read(deep('d', 1400), line('p', `,"points":${points}`)).elements.map((el) => el.id)).toEqual(['d', 'p']);
	});
});
