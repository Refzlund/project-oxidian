import { describe, expect, test } from 'bun:test';
import { parseDrawing, sectionTexts, serializeDrawing, textSection } from './format';
import { mergeDrawings } from './merge';
import { elementTypes, isAttachable, isBox, isComment, isElement, isPdf, isQuote, textsOf, withoutFormatting, type Drawing, type DrawingElement } from './model';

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

	test('the element kinds are the ones drawings had, the two PDF parts and comment pins; an unknown kind is refused', () => {
		// (Written out: a kind dropped from the list would turn every element of it into a broken line.)
		expect([...elementTypes]).toEqual(['rectangle', 'ellipse', 'diamond', 'frame', 'text', 'image', 'icon', 'chart', 'plot', 'embed', 'pdf', 'quote', 'piece', 'line', 'arrow', 'stroke', 'comment']);
		for (const type of elementTypes) {
			// (A pin has no size and belongs to a thread.)
			const size = type === 'comment' ? { w: 0, h: 0, thread: 'k3a9x2m1' } : { w: 1, h: 1 };
			const el = { id: 'e', type, x: 0, y: 0, ...size, points: [[0, 0]], plot: '', chart: {}, src: '', link: '', text: '', from: { page: 1, map: 0, rect: [0, 0, 10, 10] }, paper: '#ffffff' };
			expect(isElement(el)).toBe(true);
		}
		expect(isElement({ ...region, type: 'pdf-page' })).toBe(false);
	});

	test('a moved part of a page names a place with some size and a paper colour, or it is kept as a broken line', () => {
		const piece = { id: 'm', type: 'piece', x: 0, y: 0, w: 100, h: 20, from: { page: 2, map: 0, rect: [50, 700, 150, 720] }, paper: '#ffffff' };
		expect(isElement(piece)).toBe(true);
		expect(isElement({ ...piece, original: true, gaps: [[50, 700, 60, 720]] })).toBe(true);
		const { from: _from, ...nowhere } = piece;
		const { paper: _paper, ...noPaper } = piece;
		const bad = [
			nowhere,
			noPaper,
			{ ...piece, paper: 'white' },
			{ ...piece, w: 0 },
			{ ...piece, from: { ...piece.from, page: 0 } },
			{ ...piece, from: { ...piece.from, map: undefined } },
			{ ...piece, from: { ...piece.from, rect: [50, 700, 50, 720] } },
			{ ...piece, from: { ...piece.from, rect: [50, 700, 150, Number.NaN] } },
			{ ...piece, gaps: [[1, 2, 3]] }
		];
		for (const el of bad) expect(isElement(el)).toBe(false);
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

describe('comment pins', () => {
	// As `Comments (design).md` → In drawings writes them: on a shape, on a line, and on the bare canvas.
	const onShape: DrawingElement = { id: 'pz81q0ad', type: 'comment', x: 412, y: -80, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'a7c2kd0s', fx: 0.92, fy: 0.15 } };
	const onLine: DrawingElement = { id: 'pz81q0ae', type: 'comment', x: 50, y: 50, w: 0, h: 0, thread: 'k3a9x2m2', on: { id: 'l1', t: 0.4 } };
	const onCanvas: DrawingElement = { id: 'pz81q0af', type: 'comment', x: -10, y: 300, w: 0, h: 0, thread: 'k3a9x2m3' };

	test('a pin is an element: on a shape, on a line, on the canvas, and on a PDF page', () => {
		for (const pin of [onShape, onLine, onCanvas, { ...onCanvas, page: 2 }]) expect(isElement(pin)).toBe(true);
		expect(isComment(onShape)).toBe(true);
	});

	test('a pin without a thread, with a size, or with `on` naming no element is a line kept as it is', () => {
		const { thread: _t, ...noThread } = onCanvas;
		for (const bad of [noThread, { ...onCanvas, thread: '' }, { ...onCanvas, thread: 3 }, { ...onCanvas, w: 4 }, { ...onCanvas, h: 1 }, { ...onShape, on: {} }, { ...onShape, on: { id: 7 } }, { ...onShape, on: 'a7c2kd0s' }, { ...onShape, on: null }, { ...onShape, on: ['a7c2kd0s'] }]) {
			expect(isElement(bad)).toBe(false);
		}
		const line = JSON.stringify({ ...onCanvas, w: 4 });
		expect(parseDrawing(`{"version":1}\n${line}`).broken).toEqual([line]);
	});

	test('a pin is not a box, so nothing that takes shapes (arrows, a text) takes it', () => {
		expect(isBox(onShape)).toBe(false);
		expect(isAttachable(onShape)).toBe(false);
		// The other kinds are as they were.
		expect(isBox({ id: 'r', type: 'rectangle', x: 0, y: 0, w: 1, h: 1 })).toBe(true);
		expect(isBox(region)).toBe(true);
	});

	test('a pin loads and saves as every element does, with what newer versions add', () => {
		const drawing: Drawing = { version: 1, elements: [onShape, onLine, { ...onCanvas, color: 'red' }] };
		const back = parseDrawing(serializeDrawing(drawing));
		expect(back.elements).toEqual(drawing.elements);
		expect(back.broken).toBeUndefined();
	});

	test('neither the text section nor Variables lists a pin, even one carrying a text', () => {
		const text: DrawingElement = { id: 't', type: 'text', x: 0, y: 0, w: 100, h: 30, text: '$x = 1' };
		const drawing: Drawing = { version: 1, elements: [{ ...onCanvas, text: 'Not words of the drawing' }, text] };
		expect(sectionTexts(drawing)).toEqual(['$x = 1']);
		expect(textsOf(drawing).map((el) => el.id)).toEqual(['t']);
	});

	test("a commented passage's `oc-` tags are left out where only a text's words count", () => {
		expect(withoutFormatting('The figures <oc-k3a9x2m1>were <o-2>revised</o-2></oc-k3a9x2m1> in March')).toBe('The figures were revised in March');
		// An escaped one is the text's own, and a tag that isn't a thread's id is left as it is.
		expect(withoutFormatting('\\<oc-k3a9x2m1> and <oc-short>')).toBe('\\<oc-k3a9x2m1> and <oc-short>');
		const drawing: Drawing = { version: 1, elements: [{ id: 't', type: 'text', x: 0, y: 0, w: 100, h: 30, text: 'Ship <oc-k3a9x2m1>it</oc-k3a9x2m1>' }] };
		expect(textSection(drawing)).toContain('\nShip it\n');
	});
});
