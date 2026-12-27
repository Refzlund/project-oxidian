import { expect, test } from 'bun:test'
import { readsOtherNote } from './other-notes'

test('an expression reads another note through a reference naming one, wherever in it that stands', () => {
	const isThisNote = (note: string) => note === 'Mine'
	for (const reads of ['{{Budget$x}}', '=SUM(Budget:A1:A3) * 2', 'IF(1 > 2, 3, {{Budget:price}})', '{{={{Budget$x}} + 1}}', '{{$y = {{Budget$x}}}}', 'Hi {{Budget$x}}, how are you']) expect([reads, readsOtherNote(reads, isThisNote)]).toEqual([reads, true])
	for (const own of ['$x + 1', '{{price}} * 2', '{{Mine$x}}', '=SUM(1, 2)', 'Budget costs more', '{{=TODAY()}}', '']) expect([own, readsOtherNote(own, isThisNote)]).toEqual([own, false])
})
