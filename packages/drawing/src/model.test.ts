import { describe, expect, test } from 'bun:test';
import { parseDrawing, sectionTexts, serializeDrawing } from './format';
import { mergeDrawings } from './merge';
import { elementTypes, isElement, isPdf, isQuote, textsOf, type Drawing, type DrawingElement } from './model';

/*
	The PDF parts a drawing holds (`pdf`, a region of a page; `quote`, a passage with its source), and
	drawing elements as a PDF's companion note stores them, with their `page` and `map`.
*/

const region: DrawingElement = { id: 'p1', type: 'pdf', x: 10, y: 20, w: 300, h: 120, link: '[[Paper.pdf#page=3&rect=72,640,410,652]]' };
const quote: DrawingElement = { id: 'q1', type: 'quote', x: 0, y: 200, w: 320, h: 80, text: 'The importance sentence.', link: '[[Paper.pdf#page=3&selection=12,0,14,30|Smith 2020, p. 3]]' };

describe('PDF parts in drawings', () => {
	test('a region and a quote are elements, each with its link (and a quote with its words)', () => {
		expect(isElement(region)).toBe(true);
		expect(isElement(quote)).toBe(true);
		expect(isPdf(region) && isQuote(quote)).toBe(true);
		// Without what they show, they're kept as broken lines rather than drawn empty.
		const { link: _l, ...noLink } = region;
		expect(isElement(noLink)).toBe(false);
		const { text: _t, ...noText } = quote;
		expect(isElement(noText)).toBe(false);
		expect(isElement({ ...quote, link: 3 })).toBe(false);
	});

	test('the element kinds are the ones drawings had, and the two PDF parts; an unknown kind is refused', () => {
		// (Written out: a kind dropped from the list would turn every element of it into a broken line.)
		expect([...elementTypes]).toEqual(['rectangle', 'ellipse', 'diamond', 'frame', 'text', 'image', 'icon', 'chart', 'plot', 'pdf', 'quote', 'line', 'arrow', 'stroke']);
		for (const type of elementTypes) {
			const el = { id: 'e', type, x: 0, y: 0, w: 1, h: 1, points: [[0, 0]], plot: '', chart: {}, link: '', text: '' };
			expect(isElement(el)).toBe(true);
		}
		expect(isElement({ ...region, type: 'pdf-page' })).toBe(false);
	});

	test('they load and save as every element does, one line each', () => {
		const drawing: Drawing = { version: 1, elements: [region, quote] };
		const back = parseDrawing(serializeDrawing(drawing));
		expect(back.elements).toEqual([region, quote]);
		expect(back.broken).toBeUndefined();
	});

	test('two devices changing one quote keep both changes, field by field', () => {
		const base: Drawing = { version: 1, elements: [quote] };
		const moved: Drawing = { version: 1, elements: [{ ...quote, x: 40 }] };
		const relinked: Drawing = { version: 1, elements: [{ ...quote, link: '[[Paper v2.pdf#page=4|Smith 2020, p. 4]]' }] };
		const { drawing, conflicts } = mergeDrawings(base, moved, relinked);
		expect(drawing.elements).toEqual([{ ...quote, x: 40, link: '[[Paper v2.pdf#page=4|Smith 2020, p. 4]]' }]);
		expect(conflicts).toEqual([]);
	});

	test("a quote's words are in the text section, but not scanned by Variables", () => {
		const drawing: Drawing = { version: 1, elements: [quote, { id: 't', type: 'text', x: 0, y: 0, w: 100, h: 30, text: '$x = 1' }] };
		expect(sectionTexts(drawing)).toEqual(['$x = 1', 'The importance sentence.']);
		expect(textsOf(drawing).map((el) => el.id)).toEqual(['t']);
	});
});

describe("drawing elements in a PDF's companion note", () => {
	// The companion note stores each element with the page it belongs to and the page map it was made
	// against (`PDFs (design).md` → the companion note); the drawing check takes them as they are.
	const onPage = (el: DrawingElement) => ({ ...el, page: 3, map: 2 });
	const stroke: DrawingElement = { id: 's4', type: 'stroke', x: 630, y: 520, w: 10, h: 10, points: [[0, 0, 0.5], [10, 10, 0.5]], size: 4, stroke: 'red' };
	const shapes: DrawingElement[] = [
		{ id: 'r', type: 'rectangle', x: 0, y: 0, w: 100, h: 50 },
		{ id: 'a', type: 'arrow', x: 0, y: 0, w: 10, h: 10, points: [[0, 0], [10, 10]], end: { id: 'h1' } },
		stroke,
		region,
		quote
	];

	test('each kind passes `isElement` with its page and map', () => {
		for (const el of shapes) expect(isElement(onPage(el))).toBe(true);
	});

	test('page and map survive a save and a merge', () => {
		const elements = shapes.map(onPage);
		const back = parseDrawing(serializeDrawing({ version: 1, elements }));
		expect(back.elements).toEqual(elements);
		const base: Drawing = { version: 1, elements };
		const ours: Drawing = { version: 1, elements: elements.map((el) => (el.id === 'r' ? { ...el, page: 4 } : el)) };
		const theirs: Drawing = { version: 1, elements: elements.map((el) => (el.id === 'r' ? { ...el, x: 30 } : el)) };
		expect(mergeDrawings(base, ours, theirs).drawing.elements[0]).toEqual({ ...elements[0], page: 4, x: 30 });
	});
});
