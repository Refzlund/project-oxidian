import { expect, test } from 'bun:test'
import { findInTextBoxes } from '../core/find'
import type { Annotation } from '../core/types'
import { textBoxesOf } from './find-search'

test("find searches the companion's placed text boxes as they read, and nothing else", () => {
	const annotations = [
		{ id: 't1', type: 'text', page: 2, map: 0, x: 72, y: 600, w: 200, h: 24, text: 'A **bold** remark about [[Gravity|gravity]]' },
		{ id: 'lost', type: 'text', page: 1, map: 0, x: 0, y: 0, w: 10, h: 10, text: 'A bold remark', unplaced: 'page-deleted' },
		{ id: 'empty', type: 'text', page: 1, map: 0, x: 0, y: 0, w: 10, h: 10, text: '  ' },
		{ id: 'shape', type: 'rectangle', page: 1, map: 0, x: 0, y: 0, w: 10, h: 10, text: 'A bold remark' },
		{ id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [], quote: { exact: 'A bold remark', prefix: '', suffix: '' } }
	] as Annotation[]
	const boxes = textBoxesOf(annotations)
	expect(boxes).toEqual([{ id: 't1', page: 2, rect: [72, 600, 272, 624], text: 'A bold remark about gravity' }])
	// The Markdown marks don't stand between the words.
	expect(findInTextBoxes(boxes, 'bold remark about gravity').map((m) => m.id)).toEqual(['t1'])
})
