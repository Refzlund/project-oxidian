import { expect, test } from 'bun:test'
import { followed, standing, type Kin } from './same-block'

/*
	Which block is meant, told by the texts alone. A block is written as the things in it, one letter each: 'ab' was made from
	'a', and from nothing without a letter in common. An empty one may have been made from anything, and 'A' from 'a'. 'Mon:a'
	stands under a heading, 'todo/a' under a line; nothing at all stands over the others.
*/
const kin = (base: string, theirs: string): Kin => {
	if (!base || !theirs) return 'maybe'
	if ([...base].some((thing) => theirs.includes(thing))) return 'surely'
	return [...base.toLowerCase()].some((thing) => theirs.toLowerCase().includes(thing)) ? 'maybe' : 'no'
}

/** Before, hers in brackets; after; and what is found. */
const table: [case_: string, was: string, now: string, found: number | 'gone' | 'unsure' | 'either'][] = [
	['nothing changed', '[a]', 'a', 0],
	['others put in above', '[a] x', 'y z a x', 2],
	['the others in another order', 'x [a] y', 'a y x', 0],
	['it changed', 'x [a] y', 'x ab y', 1],
	['it changed, another put in above', '[a] x', 'y ab x', 1],
	['it changed, and an empty one put in', 'x [a]', 'x ab -', 1],
	['a changed copy of it put in, or it changed and one that reads as it did put in above', '[a] x', 'a ab x', 'unsure'],
	['it was taken out', 'x [a] y', 'x y', 'gone'],
	['the only one, taken out', '[a]', '', 'gone'],
	['taken out, another put in', 'x [a] y', 'x z y', 'unsure'],
	['taken out, and the next one changed', '[a] x', 'xy', 'gone'],
	['emptied', 'x [a]', 'x -', 1],
	['emptied, another put in above', 'x [a]', 'x y -', 'unsure'],
	['emptied, and the next one another', 'x [a] y', 'x - z', 'unsure'],
	['begun empty, now something in it', '[-] x', 'a x', 0],
	['begun empty, and another one changed too', '[-] x', 'a y', 'unsure'],
	// Copies of one block: made from the same, each of them looks like the other changed.
	['a copy of it, both changed', '[ab] x', 'abc abd x', 'unsure'],
	['the oldest of a row of copies dropped, the next one put in', '[ab] ac', 'ac ad', 'unsure'],
	['it emptied, the copy below changed', '[ab] ac', '- acd', 'unsure'],
	['it changed, and so did a copy of it', '[ab] ac', 'abd acd', 'unsure'],
	// Several that read just the same.
	['the lower of two alike, others put in above', 'a [a]', 'x a a', 2],
	['the upper of two alike, others put in between', '[a] a', 'a x a', 0],
	['two alike, hers changed', '[a] a', 'ab a', 0],
	['two alike, the other one changed', 'a [a]', 'ab a', 1],
	['two alike, the other changed and one put in above', 'a [a]', 'x ab a', 2],
	['two alike, one taken out', '[a] a', 'a', 'gone'],
	['two alike, one changed and a third put in', '[a] a', 'ab a a', 'unsure'],
	['two alike, one taken out and another put in', '[a] a', 'a x', 'unsure'],
	['two alike, one changed, the other taken out', '[a] a', 'ab', 'gone'],
	['two alike, both changed', '[a] a', 'ab ac', 'unsure'],
	['two alike, one changed and the two others changing places', 'a [a] x', 'x a ab', 'unsure'],
	['the lower of two alike taken out, another between them', '[a] x a', 'a x', 0],
	['the upper of two alike taken out, another between them', 'a x [a]', 'x a', 1],
	['hers of two alike taken out, another between them', 'a x [a]', 'a x', 'gone'],
	['of three alike, one beside hers taken out', 'a a x [a]', 'a x a', 2],
	// One like it put in: it may be hers, and the changed one a copy, or the other way round.
	['one like it put in right beside it', '[a]', 'a a', 'either'],
	['one like it put in, another between them', '[a] x', 'a x a', 0],
	['one like it put in above, another between them', 'x [a]', 'a x a', 2],
	['one like it put in, and another one changed', '[a] x', 'a a xy', 'either'],
	['one like it put in, and hers may be the one that changed', '[a] a', 'ab a a', 'unsure'],
	['it changed, one that reads as it did put in below', '[a] x', 'ab x a', 'unsure'],
	['it changed, one that reads as it did put in right below', '[a]', 'ab a', 'unsure'],
	['a changed one stands where it stood, one that reads as it did is put in at the top', 'x [a]', 'a x ab', 'unsure'],
	['the one above, that it was made from, changed', 'ac [a]', 'acd a', 1],
	['an empty one put in beside it', '[a]', 'a -', 0],
	['begun empty, and one with something in it put in', '[-]', 'a -', 1],
	['one of two begun empty drawn in, nothing over them', '[-] -', '- a', 0],
	['one of two begun empty drawn in, hers', '[-] -', 'a -', 0],
	['the other of two begun empty drawn in', '- [-]', 'a -', 1],
	['two begun empty, both drawn in', '[-] -', 'a b', 'unsure'],
	['two begun empty, one with something in it put in above', '[-] -', 'a - -', 1],
	['the other of two alike taken out, an empty one put in above', '[a] a', '- a', 'unsure'],
	['it taken out, a copy of the other put in its place', 'ac [ab]', 'ac ac', 'unsure'],
	['a copy of the other put in above', 'ac [ab]', 'ac ac ab', 2],
	// What stands over them tells.
	['two alike under headings of their own, one moved past the other', '[Mon:a] Tue:a', 'Tue:a Mon:a', 1],
	['the same, both changed', '[Mon:a] Tue:a', 'Tue:ac Mon:ab', 1],
	['the same, cut out for now', '[Mon:a] Tue:a', 'Tue:a', 'gone'],
	['the other one cut out for now', '[Mon:a] Tue:a', 'Mon:a', 0],
	['a copy put in below under a heading of its own, and changed', '[Mon:a]', 'Mon:a Tue:ab', 0],
	['a copy put in above under a heading of its own, and it changed, or one made from it put in under its heading', '[Mon:a]', 'Sun:a Mon:ab', 'unsure'],
	['one made from it put in under its heading, it under the next one', '[Mon:a] Tue:b', 'Mon:ac Tue:a', 'unsure'],
	['an empty one put in under its heading, it under the next one', '[Mon:a] Tue:b', 'Mon:- Tue:a', 1],
	['the same, the other one still there', '[Mon:a] Tue:b', 'Mon:- Tue:a b', 1],
	['an empty one put in right below its heading, its line still over it', '[Mon:costs/a] Tue:costs/b', 'Mon:- costs/a Tue:costs/b', 1],
	['it taken out, the other under its heading changed', '[Mon:ab] ac', 'Mon:acd', 'gone'],
	['it taken out, one of the others under its heading changed', '[Mon:ab] ac ad', 'Mon:acd ad', 'gone'],
	['the empty one above it taken out, and that one’s heading now over it', 'Mon:- [ab]', 'Mon:abc', 0],
	['begun empty and taken out, the other one drawn in', '[Mon:-] -', 'Mon:a', 'gone'],
	['a copy put in right below, and one of the two changed', '[Mon:a]', 'Mon:a ab', 'unsure'],
	['a copy put in right below, and the upper one changed', '[Mon:a]', 'Mon:ab a', 'unsure'],
	['begun empty, he draws in another', '[Mon:-]', 'Mon:- Tue:a', 0],
	['begun empty, he draws in another right below', '[Mon:-]', 'Mon:- a', 0],
	['a copy put in right above its heading, that one moved up', '[Mon:a] Tue:x', 'a Tue:x Mon:a', 'either'],
	['it taken out, a copy of the other put in right below that', '[Mon:a] Tue:a', 'Tue:a a', 'unsure'],
	['begun empty, he draws in it', '[Mon:-] Tue:-', 'Mon:a Tue:-', 0],
	['its heading written anew', '[Mon:a] Tue:ab', 'Monday:a Tue:ab', 0],
	['its heading written anew, and a copy put in', '[Mon:a]', 'Monday:a Tue:ab', 'unsure'],
	['the next week in its place, under a new heading', '[Mon:ab]', 'Tue:ac', 'unsure'],
	['a week on: the oldest dropped, the next one put in', '[Mon:ab] Tue:ac', 'Tue:ac Wed:ad', 'unsure'],
	['another one under its heading, it under the other’s', '[Mon:a] Tue:x', 'Mon:x Tue:a', 1],
	['another one under its heading, it nowhere', '[Mon:a] Tue:x', 'Mon:x', 'gone'],
	['a copy of the other under its heading', 'Mon:ac [Tue:ab]', 'Mon:ac Tue:ac', 'unsure'],
	['two alike, a line over each, changing places', '[todo/a] done/a', 'done/a todo/a', 1],
	['a line over it, the same as over the other', '[Mon:notes/a] Tue:notes/a', 'Tue:notes/a Mon:notes/ab', 1],
	['its heading over one just alike, its line over another', '[Mon:todo/a]', 'Mon:a Tue:todo/a', 'either'],
	['another one in its place under its heading', '[Mon:a]', 'Mon:x', 'unsure'],
	['its heading and the empty one’s line over the only one left', 'Tue:todo/- [Mon:ab]', 'Mon:todo/ac', 0],
	['two under one heading, one of them with a line of its own', 'Mon:ab [Mon:todo/ab]', 'Mon:todo/ab', 0],
	['its line over a copy put in above as well', '[Tue:todo/x]', 'Mon:todo/x Tue:todo/x', 1],
	['all of it taken out, and an empty one put in above its heading', '[Mon:ab]', '- Mon:-', 1],
	['begun empty, another one that was drawn in', 'Mon:- [Tue:-]', 'Tue:- a', 0],
	['begun empty and drawn in, one moved below it', 'a [Mon:-]', 'Mon:ac a', 0],
	['all of it taken out, the other one changed and moved below it', 'ab [Mon:ac]', 'Mon:- a', 0],
	['begun empty and drawn in, an empty one put in under a new heading', '[Mon:-]', 'Mon:a Tue:-', 'unsure'],
	['another one put in above it, under its heading', '[Mon:a] ab', 'Mon:ab a', 1],
	['the one above it taken out with its heading, it changed', 'Mon:ab [Tue:ac]', 'Tue:acd', 0],
	['both begun empty, the one above it taken out with its heading, it drawn in', 'Mon:- [Tue:-]', 'Tue:a', 0],
	['one without a heading above it, both changed', 'ab [Tue:ac]', 'abd Tue:acd', 1],
	['it taken out with the heading below it, the one there changed', '[Mon:ab] Tue:ac', 'Mon:acd', 'gone'],
	['one put in that may have been made from it', '[a]', 'a A', 'unsure'],
	['a heading and a line that no longer stand together', '[Mon:mine/a] Tue:his/a', 'Mon:his/a Tue:mine/a', 0]
]
/** The blocks a line of the table tells of. */
const blocks = (line: string) =>
	line
		.replace(/[[\]]/g, '')
		.split(' ')
		.filter(Boolean)
		.map((one) => {
			const [, heading = '', words = '', source] = /^(?:(\w+):)?(?:([\w-]+)\/)?(.+)$/.exec(one)!
			return { source: source === '-' ? '' : source, heading, line: words || heading }
		})
test.each(table)('%s: %s, then %s', (_, was, now, found) => {
	const mine = was.split(' ').findIndex((one) => one.startsWith('['))
	const at = followed(blocks(was), mine, blocks(now), kin)
	expect(typeof at === 'object' ? 'either' : at).toBe(found)
})

test('what stands over each block: its last heading and line, nothing of the block above it or of other code', () => {
	const text = ['---', 'tags: x', '---', '# Plan', '## Monday', 'Things to do:', '', '<a>', '', '***', '<b>', '```sh', '# not a heading', 'ls', '```', '<c>', 'Later', '```', 'x', '```', '<d>'].join('\n')
	const found = [...text.matchAll(/<(.)>/g)].map((one) => ({ from: one.index, to: one.index + 3, source: one[1] }))
	expect(standing(text, found, (source) => source)).toEqual([
		{ source: 'a', heading: '## Monday', line: 'Things to do:' },
		{ source: 'b', heading: '', line: '' },
		{ source: 'c', heading: '', line: '' },
		{ source: 'd', heading: '', line: '' }
	])
})
