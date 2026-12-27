/*
	──────────────────────────────
	  Mutants of the live-ops guards
	──────────────────────────────
	Each guard of a spreadsheet's structural changes carried beside the text (sync-client's `LiveText`; here
	`own-changes.ts`, `op-rebase.ts`, `line-transform.ts`, `sheet-ops.ts`, the view's holding, and sync's
	`view-binding.ts` letting a view go) broken one at a time, with the tests that should catch it run: every one
	must make them FAIL. Run from plugin/:

	    bun src/features/sheets/live-ops.mutants.ts                  every mutant
	    bun src/features/sheets/live-ops.mutants.ts --only <words>   those whose name holds <words>
	    bun src/features/sheets/live-ops.mutants.ts --check          only that each still finds its line, once
	    bun src/features/sheets/live-ops.mutants.ts --from <n>       from the nth on (0 the first): a run cut short, resumed

	→ GOTCHA: it rewrites source files while it runs, restoring each from the copy read before (never from git)
	  and checking the restore. Don't run tests or edit these files meanwhile.
	→ NOTE: a mutant marked `equivalent` can't be caught by any test, for the reason it gives: it is listed so the
	  count is whole, and reported as expected when it survives.
*/

import { join } from 'node:path'

/** Where the repository is: this file is in plugin/src/features/sheets. */
const root = join(import.meta.dir, '../../../..')

/** Test runs a mutant can be graded by: the folder it runs in, and the test file. */
const tests = {
	liveText: { cwd: 'packages/sync-client', file: 'src/live-text.test.ts' },
	view: { cwd: 'plugin', file: 'src/features/sheets/view.test.ts' },
	own: { cwd: 'plugin', file: 'src/features/sheets/own-changes.test.ts' },
	transform: { cwd: 'plugin', file: 'src/features/sheets/line-transform.test.ts' },
	server: { cwd: 'plugin', file: 'src/features/sheets/live-ops-server.test.ts' },
	format: { cwd: 'plugin', file: 'src/features/sheets/format.test.ts' },
	barrier: { cwd: 'plugin', file: 'src/features/sheets/barrier.test.ts' },
	session: { cwd: 'plugin', file: 'src/features/sheets/session.test.ts' },
	binding: { cwd: 'plugin', file: 'src/features/sync/view-binding.test.ts' },
	around: { cwd: 'plugin', file: 'src/features/sheets/around-sheet.test.ts' },
	notes: { cwd: 'packages/sync-client', file: 'src/live-notes.test.ts' }
} as const

/** One guard broken: in `file` (from the repository), `find` (found exactly once) becomes `replace`. */
interface Mutant {
	name: string
	file: string
	find: string
	replace: string
	test: keyof typeof tests
	/** Why no test can catch it, when none can. */
	equivalent?: string
}

/** Tabs, as the files are indented. */
const [T, T2, T3, T4] = ['\t', '\t\t', '\t\t\t', '\t\t\t\t']
const liveText = 'packages/sync-client/src/live-text.ts'
const transform = 'plugin/src/features/sheets/line-transform.ts'
const own = 'plugin/src/features/sheets/own-changes.ts'
const rebase = 'plugin/src/features/sheets/op-rebase.ts'
const view = 'plugin/src/features/sheets/view.ts'
const sheetOps = 'plugin/src/features/sheets/sheet-ops.ts'
const format = 'plugin/src/features/sheets/format.ts'
const barrier = 'plugin/src/features/sheets/barrier.ts'
const session = 'plugin/src/features/sheets/session.svelte.ts'
const binding = 'plugin/src/features/sync/view-binding.ts'
const liveNotes = 'packages/sync-client/src/live-notes.ts'
const around = 'plugin/src/features/sheets/around-sheet.ts'

const mutants: Mutant[] = [
	// ── LiveText ──
	{ name: 'LiveText: changes pushed in a transaction of their own', file: liveText, find: `${T3}setSegmentsText(segments, text, this.origin, true, this.view.recordOf);\n${T3}this.send();\n${T2}}, this.origin);`, replace: `${T3}setSegmentsText(segments, text, this.origin, true, this.view.recordOf);\n${T2}}, this.origin);\n${T2}first.transact(() => this.send(), this.origin);`, test: 'liveText' },
	{ name: 'LiveText: every send counted as unseen', file: liveText, find: 'if (end > start ? had >= end : had > start) break;', replace: 'if (false) break;', test: 'liveText' },
	{ name: 'LiveText: every send counted as unseen (view)', file: liveText, find: 'if (end > start ? had >= end : had > start) break;', replace: 'if (false) break;', test: 'view' },
	{ name: 'LiveText: a deletion-only send taken as received', file: liveText, find: 'end > start ? had >= end : had > start', replace: 'had >= end', test: 'liveText' },
	{ name: 'LiveText: no gap ever', file: liveText, find: 'const gap = entry.seq !== (this.lastSeq.get(entry.author) ?? 0) + 1;', replace: 'const gap = false;', test: 'liveText' },
	{ name: 'LiveText: several segments carry changes too', file: liveText, find: 'return segments.length === 1 ? segments[0].doc!.getArray(LIVE_OPS_KEY) : null;', replace: 'return segments[0].doc!.getArray(LIVE_OPS_KEY);', test: 'liveText' },
	{ name: 'LiveText: entries there at binding handed over', file: liveText, find: 'if (array) for (const entry of array.toArray()) if (isEntry(entry)) this.remember(entry);', replace: 'void array;', test: 'liveText' },
	{ name: 'LiveText: own entries never pruned', file: liveText, find: 'const drop = new Set(own.filter((i) => !kept.has(i)));', replace: 'const drop = new Set<number>();', test: 'liveText' },
	{ name: 'LiveText: momentary entries numbered with the changes', file: liveText, find: 'if (this.view.momentary?.(op)) return', replace: 'if (false) return', test: 'liveText' },
	{ name: 'LiveText: changes kept no longer than momentary entries', file: liveText, find: '[...own.slice(-KEPT_OWN), ...at([this.author]).slice(-KEPT_OWN)]', replace: 'own.slice(-KEPT_OWN)', test: 'liveText' },
	{ name: 'LiveText: six momentary entries kept, whatever came since', file: liveText, find: '[...own.slice(-KEPT_OWN), ...at([this.author]).slice(-KEPT_OWN)]', replace: '[...at([momentaryName(this.author)]).slice(-6), ...at([this.author]).slice(-KEPT_OWN)]', test: 'liveText' },
	{ name: 'LiveText: momentary entries kept beside the last ten', file: liveText, find: '[...own.slice(-KEPT_OWN), ...at([this.author]).slice(-KEPT_OWN)]', replace: '[...at([momentaryName(this.author)]).slice(-KEPT_OWN), ...at([this.author]).slice(-KEPT_OWN)]', test: 'liveText' },
	{ name: 'SheetView: the agreement takes the changes’ places', file: view, find: 'return isBarrierEntry(op)', replace: 'return false', test: 'view' },
	{ name: 'LiveText: array never capped', file: liveText, find: 'all.length - drop.size > KEPT_ALL', replace: 'false', test: 'liveText' },
	{ name: 'LiveText: a view without ops writes the array', file: liveText, find: 'if (!this.view.ops || this.note.ready?.() === false) return null;', replace: 'if (this.note.ready?.() === false) return null;', test: 'liveText' },
	{ name: 'LiveText: state not known after a layout change with the same text', file: liveText, find: `${T2}this.noteActive(shown, (this.baseState = this.stateNow()));\n${T2}let more = false;\n${T2}if (now !== this.base || arrived.length) {`, replace: `${T2}let more = false;\n${T2}if (now !== this.base || arrived.length) {\n${T3}this.noteActive(shown, (this.baseState = this.stateNow()));`, test: 'liveText' },
	{ name: 'LiveText: a change alone (text unchanged) not a send', file: liveText, find: 'if (!textChanged && end === start) return;', replace: 'if (!textChanged) return;', test: 'liveText' },
	{ name: 'LiveText: a change alone (text unchanged) not a send (view)', file: liveText, find: 'if (!textChanged && end === start) return;', replace: 'if (!textChanged) return;', test: 'view' },
	{ name: 'LiveText: state vector never cut', file: liveText, find: 'if (clients.size <= SEEN_CLIENTS) return { seen: state };', replace: 'return { seen: state };', test: 'liveText' },
	{ name: 'LiveText: a cut state vector read as whole', file: liveText, find: `${T2}if (entry.partial && this.sends.some((send) => !state.has(send.client))) return 'unknown';\n`, replace: '', test: 'liveText' },
	{ name: 'LiveText: entries never written (through the server)', file: liveText, find: `${T2}array.push(entries);`, replace: `${T2}void entries;`, test: 'server' },
	{ name: 'LiveText: a holding view still sends', file: liveText, find: `${T2}if (this.view.held?.()) return;\n`, replace: '', test: 'liveText' },
	{ name: 'LiveText: a holding view still sends (view)', file: liveText, find: `${T2}if (this.view.held?.()) return;\n`, replace: '', test: 'view' },
	{ name: "LiveText: a holding view's change carries what arrived since", file: liveText, find: `${T2}if (this.view.held?.()) this.baseState = shown;\n`, replace: '', test: 'liveText' },

	// ── line-transform ──
	{ name: 'transform: tie goes to the loser', file: transform, find: 'const aFirst = a.at < b.at || (a.at === b.at && aWins)', replace: 'const aFirst = a.at < b.at || (a.at === b.at && !aWins)', test: 'transform' },
	{ name: 'transform: tie goes to the loser (view)', file: transform, find: 'const aFirst = a.at < b.at || (a.at === b.at && aWins)', replace: 'const aFirst = a.at < b.at || (a.at === b.at && !aWins)', test: 'view' },
	{ name: 'transform: an insertion inside a deletion not split round', file: transform, find: `${T}if (ins.at > at && ins.at < at + count) {`, replace: `${T}if (false) {`, test: 'transform' },
	{ name: 'transform: a move or sort not shifted by lines before it', file: transform, find: `${T}if (aHi <= bLo) return [[a], [shifted(b, shiftBefore(a))]]`, replace: `${T}if (aHi <= bLo) return [[a], [b]]`, test: 'transform' },
	{ name: "transform: a sort's columns not shifted by inserted ones", file: transform, find: 'cols: [c0 < col.at ? c0 : c0 + col.count, c1 < col.at ? c1 : c1 + col.count]', replace: 'cols: [c0, c1]', test: 'transform' },
	{ name: 'transform: overlapping deletions both counted', file: transform, find: 'return n - overlap > 0 ? [{ ...a, at: throughDelete(p, q, m), count: -(n - overlap) }] : []', replace: 'return [{ ...a, at: throughDelete(p, q, m), count: -n }]', test: 'transform' },
	{ name: "transform: a deleted sort row's -1 shifted too", file: transform, find: 'order: op.order.map((row) => (row < 0 ? row : row + by))', replace: 'order: op.order.map((row) => row + by)', test: 'transform' },
	{ name: 'transform: an insertion taken to touch a line', file: transform, find: 'op.count > 0 ? op.at : op.at - op.count', replace: 'op.count > 0 ? op.at + 1 : op.at - op.count', test: 'transform' },
	{ name: 'transform: a change ending where a move starts taken as inside it', file: transform, find: `${T}if (aHi <= bLo) return`, replace: `${T}if (aHi < bLo) return`, test: 'transform' },
	{ name: 'transform: a change ending where a move starts taken as inside it (other order)', file: transform, find: `${T}if (bHi <= aLo) return`, replace: `${T}if (bHi < aLo) return`, test: 'transform' },
	{ name: 'transform: sorts whose rows meet taken as overlapping', file: transform, find: 'const apart = aHi <= bLo ||', replace: 'const apart = aHi < bLo ||', test: 'transform' },
	{ name: 'transform: sorts whose rows meet taken as overlapping (other order)', file: transform, find: '|| bHi <= aLo || a.cols', replace: '|| bHi < aLo || a.cols', test: 'transform' },
	{ name: 'transform: sorts whose columns meet taken as overlapping', file: transform, find: 'a.cols[1] < b.cols[0]', replace: 'a.cols[1] <= b.cols[0]', test: 'transform' },
	{ name: 'transform: sorts whose columns meet taken as overlapping (other order)', file: transform, find: 'b.cols[1] < a.cols[0]', replace: 'b.cols[1] <= a.cols[0]', test: 'transform' },
	{ name: "transform: a column move ending at a sort's columns taken as through them", file: transform, find: 'return hi <= c0 || lo > c1 ? [rows] : null', replace: 'return hi < c0 || lo > c1 ? [rows] : null', test: 'transform' },
	{ name: "transform: a column move starting at a sort's last column taken as past it", file: transform, find: 'return hi <= c0 || lo > c1 ? [rows] : null', replace: 'return hi <= c0 || lo >= c1 ? [rows] : null', test: 'transform' },

	// ── OwnChanges ──
	{ name: 'OwnChanges: every own edit raced', file: own, find: 'return send === null || send > this.#sends - unseen', replace: 'return true', test: 'view' },
	{ name: 'OwnChanges: gap ignored', file: own, find: `${T3}if (gap) {`, replace: `${T3}if (false) {`, test: 'own' },
	{ name: 'OwnChanges: ours always loses', file: own, find: 'this.#races.get(race) ?? run[0].op.id < op.id', replace: 'false', test: 'view' },
	{ name: 'OwnChanges: ours always wins', file: own, find: 'this.#races.get(race) ?? run[0].op.id < op.id', replace: 'true', test: 'view' },
	{ name: 'OwnChanges: each arrival decides its race afresh', file: own, find: 'this.#races.get(race) ?? run[0].op.id < op.id', replace: 'run[0].op.id < op.id', test: 'view' },
	{ name: "OwnChanges: the winner's batch not taken together", file: own, find: 'for (let next = arrivals[i + 1]; next && ', replace: 'for (let next = arrivals[i + 1]; false && next && ', test: 'view' },
	{ name: 'OwnChanges: the loser not done again (always undone)', file: own, find: `${T2}const both = transformRuns(ours, winners, false)`, replace: `${T2}const both = null as ReturnType<typeof transformRuns>`, test: 'view' },
	{ name: 'OwnChanges: own edits forgotten at own structural changes', file: own, find: `${T2}this.#carryOwn(op, previous)`, replace: `${T2}this.#forgetSheet(op.sheet)`, test: 'view' },
	{ name: 'OwnChanges: own structural change not carried', file: own, find: `${T2}const carried: SheetOp = { ...op, id: newId(), before: sheetHash(previous) }\n${T2}this.#outbox.push(carried)\n`, replace: `${T2}const carried: SheetOp = { ...op, id: newId(), before: sheetHash(previous) }\n`, test: 'view' },
	{ name: 'OwnChanges: an edit in an undone added line not marked', file: own, find: 'returned.to === null ? { ...returned, undone: true } :', replace: 'returned.to === null ? returned :', test: 'own' },
	{ name: 'OwnChanges: a format-only edit ended silently', file: own, find: " : move.value && cellLine(move.value) ? `the formatting you set on ${move.from} wasn't kept` : null", replace: ' : null', test: 'own' },
	{ name: "OwnChanges: undo restores the start's lines, not the winner's", file: own, find: 'const made = linesByRecord(winners.reduce<Spreadsheet>((s, op) => replayOp(s, op), start))', replace: 'const made = linesByRecord(start)', test: 'own' },
	{ name: 'OwnChanges: undo restores nothing', file: own, find: `${T2}if (line) restore.set(key, line)\n`, replace: '', test: 'own' },
	{ name: 'OwnChanges: a deleted record forgets its value', file: own, find: `${T}if (to === null) return { ...move, to }\n`, replace: '', test: 'view' },
	{ name: 'OwnChanges: only changes on one sheet race', file: own, find: 'return this.#ops.filter((own) => this.#raced(own.send, unseen))', replace: 'return this.#ops.filter((own) => own.op.sheet === op.sheet && this.#raced(own.send, unseen))', test: 'view' },
	{ name: "OwnChanges: own edits on other sheets don't follow a change", file: own, find: `${T3}for (const [key, cell] of this.#cells) this.#follow(key, cell, op, raced, unseen, read, moves)`, replace: `${T3}for (const [key, cell] of this.#cells) if (cell.sheet === op.sheet) this.#follow(key, cell, op, raced, unseen, read, moves)`, test: 'view' },
	{ name: "OwnChanges: own edits on other sheets aren't carried through own changes", file: own, find: `${T2}for (const [key, cell] of this.#cells) {\n${T3}this.#cells.delete(key)`, replace: `${T2}for (const [key, cell] of this.#cells) {\n${T3}if (cell.sheet !== op.sheet) continue\n${T3}this.#cells.delete(key)`, test: 'view' },
	{ name: 'OwnChanges: the loser sends no answer', file: own, find: `${T2}if (yielded) this.#outbox.push({ kind: 'answer', id: newId(), to: yielded.to })\n`, replace: '', test: 'view' },
	{ name: 'OwnChanges: answered without an answer', file: own, find: 'return !this.#waiting.size', replace: 'return true', test: 'view' },
	{ name: 'OwnChanges: a race won not told (never holds)', file: own, find: `${T3}won = true\n`, replace: '', test: 'view' },
	{ name: 'OwnChanges: an own edit a restored line hides not written again', file: own, find: `${T4}this.#reassert(Math.max(unseen, this.#won.get(author) ?? 0), read, moves)\n`, replace: '', test: 'own' },
	{ name: 'OwnChanges: an own edit written again though not hidden', file: own, find: 'if (!sameCell(shown, cell.edits.at(-1)!.value)) moves.set(key,', replace: 'moves.set(key,', test: 'own' },
	{ name: 'OwnChanges: an own edit the loser had written again', file: own, find: 'this.#reassert(Math.max(unseen, this.#won.get(author) ?? 0), read, moves)', replace: 'this.#reassert(Infinity, read, moves)', test: 'own' },
	{ name: 'OwnChanges: an own edit not sent yet left as merged in', file: own, find: 'if (first === -1 || moves.has(key)) continue', replace: 'if (first === -1 || moves.has(key) || cell.edits.at(-1)!.send === null) continue', test: 'view' },
	{ name: 'OwnChanges: an own edit written again only for what the answer raced', file: own, find: 'this.#reassert(Math.max(unseen, this.#won.get(author) ?? 0), read, moves)', replace: 'this.#reassert(unseen, read, moves)', test: 'view' },
	{ name: 'OwnChanges: a hidden own edit, unmoved, not written', file: own, find: 'moves.set(key, { ...this.#moveOf(cell, first), again: true })', replace: 'moves.set(key, this.#moveOf(cell, first))', test: 'own' },
	{ name: "OwnChanges: the loser's unmoved edits not written again", file: own, find: '(move, op) => followed(move, op, read), { ...this.#moveOf(cell, first), again: true })', replace: '(move, op) => followed(move, op, read), this.#moveOf(cell, first))', test: 'view' },
	{ name: "OwnChanges: a move doesn't know its earlier own values", file: own, find: ', ...(raced.length ? { mine: raced } : {}) }', replace: ' }', test: 'view' },
	{ name: "OwnChanges: a move's earlier own values not followed", file: own, find: ', ...(move.mine ? { mine: move.mine.map(moved) } : {})', replace: '', test: 'view' },
	{ name: 'OwnChanges: a change done again not marked', file: own, find: 'before: sheetHash(state), redo: true }', replace: 'before: sheetHash(state) }', test: 'view' },
	{ name: 'OwnChanges: a change done again followed only for what it raced itself', file: own, find: 'const raced = Math.max(unseen, lost ?? 0)', replace: 'const raced = unseen', test: 'view' },
	{ name: "OwnChanges: the loser's edits follow the winner's change as first made", file: own, find: 'const on = both ? both[1] : winners', replace: 'const on = winners', test: 'view' },
	{ name: 'OwnChanges: a second race in the settling batch worked out', file: own, find: 'if (yielded?.sheets.has(op.sheet)) {', replace: 'if (false) {', test: 'own' },

	// ── op-rebase ──
	{ name: 'op-rebase: own line left in the text', file: rebase, find: `${T2}if (found) found.gone = true\n`, replace: '', test: 'view' },
	{ name: 'OwnChanges: an own edit whose line was rewritten not moved', file: own, find: 'moves: wanted.map((move) => (ended(move)', replace: 'moves: wanted.filter((move) => !move.line || text.includes(move.line)).map((move) => (ended(move)', test: 'own' },
	{ name: 'op-rebase: a cleared line taken for one written over', file: rebase, find: '&& !byKey.get(key)?.some((entry) => !entry.gone)) cleared.push(move)', replace: '&& false) cleared.push(move)', test: 'view' },
	{ name: 'op-rebase: a copy of a line left not taken out', file: rebase, find: 'for (const copy of move.copies ?? [])', replace: 'for (const copy of [] as { at: string; line: string }[])', test: 'view' },
	{ name: 'OwnChanges: told of a line cleared for an edit written again', file: own, find: 'cleared.includes(move) && !move.again', replace: 'cleared.includes(move)', test: 'view' },
	{ name: 'op-rebase: written over what someone else put there', file: rebase, find: `${T2}else if (!sameCell(now, move.expected) && !move.mine?.some((mine) => sameCell(now, mine))) lost.push(move)\n`, replace: '', test: 'view' },
	{ name: "op-rebase: an own earlier value taken for someone else's", file: rebase, find: ' && !move.mine?.some((mine) => sameCell(now, mine))', replace: '', test: 'view' },
	{ name: 'op-rebase: an undone change not restored where nothing is left', file: rebase, find: `${T2}if (!restored || byKey.get(key)?.some((entry) => !entry.gone)) continue`, replace: `${T2}continue`, test: 'own' },
	{ name: 'op-rebase: put back even where a line is left', file: rebase, find: 'if (!restored || byKey.get(key)?.some((entry) => !entry.gone)) continue', replace: 'if (!restored) continue', test: 'own', equivalent: "parsing keeps a record's first line and a restored one goes last, so a line left wins anyway" },
	{ name: "op-rebase: a move's starting place not reset", file: rebase, find: `${T}for (const move of moves) out = withCell(out, move.sheet, move.from, cellAt(theirs, move.sheet, move.from))\n`, replace: '', test: 'view' },

	// ── sheet-ops ──
	{ name: 'sheet-ops: any tagged spreadsheet counts as its change', file: sheetOps, find: 'return note && note.from === previous ? note.op : null', replace: 'return note ? note.op : null', test: 'own' },

	// ── the text written live ──
	{ name: "format: the text's line order not kept when written live", file: format, find: 'inOrderOf(was, kept.lines)', replace: '[...kept.lines]', test: 'view' },
	{ name: 'format: lines kept in the order written, not the text\'s', file: format, find: `${T}middle.sort((a, b) => a.rank - b.rank || a.i - b.i)\n`, replace: '', test: 'format' },
	{ name: 'format: two lines for one record ranked as one', file: format, find: 'rank = exact.get(line) ?? (key !== null', replace: 'rank = (key !== null', test: 'format' },
	{ name: 'view: a line the parser passed over dropped by a live write', file: view, find: 'writtenLive(this.data, written, (line) => this.#own.ownLineNow(line))', replace: 'writtenLive(this.data, written, () => null)', test: 'view' },
	{ name: "OwnChanges: an own line's place at the last write forgotten (carried, taken for someone else's)", file: own, find: 'if (latest?.written === line) return latest.line', replace: 'if (latest?.line === line) return latest.line', test: 'view' },
	{ name: 'format: an own line our structural change carried dropped', file: format, find: 'else if (key !== null) instead.set(key, now!)', replace: '', test: 'view' },
	{ name: 'format: an own line our structural change carried put after the line read, not in its place', file: format, find: 'return [own]', replace: 'return [line, own]', test: 'format' },
	{ name: "view: an own value put in a record's place not shown", file: view, find: 'if (!live.reread) return', replace: 'return', test: 'view' },
	{ name: 'OwnChanges: a move begun cancelled by a later change whose author had its line', file: own, find: `${T4}moves.set(key, carriedAlong(started, op, read))`, replace: `${T4}this.#cells.delete(key)\n${T4}moves.delete(key)`, test: 'view' },
	{ name: "OwnChanges: a line its change's author had not followed where that moved it", file: own, find: '(had ? carriedAlong : followed)(', replace: 'followed(', test: 'view' },
	{ name: 'OwnChanges: a copy of a line left not looked for', file: own, find: `${T2}if (!left || this.#raced(left.send, unseen)) return {}`, replace: `${T2}return {}`, test: 'view' },
	{ name: 'format: a line passed over put back even where its record was written', file: format, find: 'if (own === undefined) return [line, ...(after.get(line) ?? [])]', replace: 'if (own === undefined) return [line, ...[...after].filter(([first]) => lineKey(first) === lineKey(line)).flatMap(([, kept]) => kept)]', test: 'format' },
	{ name: "format: a line passed over kept though it isn't this device's own", file: format, find: 'const now = line === first ? null : ownNow(line)', replace: 'const now = line === first ? null : (ownNow(line) ?? line)', test: 'format' },
	{ name: 'format: a broken line taken for a second line', file: format, find: '? lineKey(line) : null', replace: '? quickLineKey(line) : null', test: 'format' },

	// ── structural changes agreed first (barrier.ts, and the view's side) ──
	{ name: 'barrier: the lower client id never goes first', file: barrier, find: 'this.client < entry.client || ', replace: '', test: 'barrier' },
	{ name: 'barrier: one that answered ours first answered back at once', file: barrier, find: ' || !this.#mine.waiting.has(entry.client)', replace: '', test: 'barrier' },
	{ name: "barrier: an answer to another's intent counted as ours", file: barrier, find: 'if (this.#mine?.id === entry.to) this.#mine.waiting.delete(entry.client)', replace: 'if (this.#mine) this.#mine.waiting.delete(entry.client)', test: 'barrier' },
	{ name: 'barrier: DONE never ends the holding', file: barrier, find: `${T3}this.#holding.delete(entry.to)\n`, replace: '', test: 'barrier' },
	{ name: 'barrier: an intent withdrawn before its answer answered later', file: barrier, find: `${T3}this.#deferred = this.#deferred.filter((deferred) => deferred.kind !== 'intent' || deferred.id !== entry.to)\n`, replace: '', test: 'barrier' },
	{ name: 'barrier: holding from the answer on, before the send that carries it', file: barrier, find: `${T2}return this.#holding.size > 0\n`, replace: `${T2}return this.#holding.size > 0 || this.#answering.size > 0\n`, test: 'barrier' },
	{ name: 'barrier: an answer not sent yet binds nothing', file: barrier, find: 'return this.#holding.size > 0 || this.#answering.size > 0', replace: 'return this.#holding.size > 0', test: 'barrier' },
	{ name: 'barrier: one that left still waited for', file: barrier, find: 'if (!present.includes(client)) mine.waiting.delete(client)', replace: 'void present', test: 'barrier' },
	{ name: 'barrier: a reader taken to race unknowingly', file: barrier, find: 'if (live?.barrier === 1) {', replace: 'if (live?.barrier === 1 && live.writes) {', test: 'barrier' },
	{ name: 'barrier: intents left for later never answered', file: barrier, find: "for (const deferred of this.#deferred.splice(0)) if (deferred.kind === 'intent') this.#answer(deferred.id, deferred.client, false)", replace: 'this.#deferred.splice(0)', test: 'barrier' },
	{ name: 'view: a change asked for while holding for another (three can wait in a ring)', file: view, find: 'if (!barrier.answered) this.#ask()', replace: 'this.#ask()', test: 'view' },
	{ name: 'view: a change waiting to be asked never asked once released', file: view, find: 'if (step?.released) this.#proceed()', replace: 'if (false) this.#proceed()', test: 'view' },
	{ name: 'view: the agreed change made while holding for another', file: view, find: 'else if (step?.ready && !this.#barrier?.answered) this.#makeAgreed()', replace: 'else if (step?.ready) this.#makeAgreed()', test: 'view' },
	{ name: 'view: the agreed change made while answering another that goes first (one pane of a device answered, another asked)', file: view, find: 'else if (step?.ready && !this.#barrier?.answered) this.#makeAgreed()', replace: 'else if (step?.ready && !this.#barrier?.holding) this.#makeAgreed()', test: 'view' },
	{ name: 'view: holding, its text still sent', file: view, find: `${T2}if (this.#barrier?.holding) return this.#agreed\n`, replace: '', test: 'view' },
	{ name: 'view: an entries-only send while holding marks edits sent', file: view, find: 'const carried = !this.#barrier?.holding', replace: 'const carried = true', test: 'view' },
	{ name: 'view: a send that held the text back clears what is pending', file: view, find: 'this.#pending = this.#dirty || this.data !== text', replace: 'this.#pending = this.#dirty', test: 'view' },
	{ name: 'view: an answer waits for the next send', file: view, find: ' || !!this.#barrier?.outgoing', replace: '', test: 'view' },
	{ name: 'view: one of an earlier version present not refused', file: view, find: 'if (!peers.unable.length) return false', replace: 'return false', test: 'view' },
	{ name: "view: one that doesn't answer in time waited for forever", file: view, find: `${T3}waiting.timer = setTimeout(() => this.#timedOut(), intentWait)\n`, replace: '', test: 'view' },
	{ name: "view: a change refused when one doesn't answer in time", file: view, find: `${T2}if (!barrier.answered) this.#makeAgreed()\n`, replace: `${T2}barrier.end(false)\n`, test: 'view' },
	{ name: 'barrier: one that went quiet waited for again', file: barrier, find: 'for (const client of quiet) this.#silent.add(client)', replace: 'void quiet', test: 'barrier' },
	{ name: 'barrier: one that went quiet never waited for again', file: barrier, find: `${T3}if (entry.kind === 'intent' || entry.kind === 'ack') this.#silent.delete(entry.client)\n`, replace: '', test: 'barrier' },
	{ name: 'view: a second change refused, not queued', file: view, find: 'else this.#asked.push({ op, retry, travel, landed: [], timer: null })', replace: "else new Notice('Oxidian: still waiting')", test: 'view' },
	{ name: 'view: a queued change not moved through the one made before it', file: view, find: `${T2}if (made) for (const waiting of [next, ...this.#asked]) waiting.landed.push(made)\n`, replace: '', test: 'view' },
	{ name: 'view: bound again, what is under way dropped', file: view, find: 'if (link && this.#live && link.awareness === this.#live.awareness) {', replace: 'if (false) {', test: 'view' },
	{ name: 'view: closed while holding, what was typed held back and written over', file: view, find: `${T2}if (!barrier.answered) return\n${T2}barrier.stopHolding()\n`, replace: `${T2}if (!barrier.answered) return\n`, test: 'view' },
	{ name: 'view: closed with its own change waiting, the others left holding', file: view, find: `${T2}if (barrier.mine) barrier.end(false)\n`, replace: '', test: 'view' },
	{ name: 'view: a pane closed while holding let go before the change came', file: view, find: `${T2}await this.#agreedBeforeLeaving()\n`, replace: '', test: 'view' },
	{ name: 'view: a closed pane waits on after the change came', file: view, find: `${T2}this.#settled()\n${T2}// (An answer, or a change made once agreed, goes out at once.)`, replace: `${T2}// (An answer, or a change made once agreed, goes out at once.)`, test: 'view' },
	{ name: 'view: a closed pane whose wait ran out waits on', file: view, find: `${T2}this.#settled()\n${T2}this.#proceed()\n`, replace: `${T2}this.#proceed()\n`, test: 'view' },
	{ name: 'view: a closed pane let go under it (sync stopping) waits on', file: view, find: `${T2}this.#joinAgreement(link)\n${T2}this.#settled()\n`, replace: `${T2}this.#joinAgreement(link)\n`, test: 'view' },
	{ name: 'view: a closed pane waits though it holds for nothing', file: view, find: 'if (!this.#settling && this.#holds()) {', replace: 'if (!this.#settling && this.#live) {', test: 'view' },
	{ name: 'view: a pane let go twice waits on the second time only', file: view, find: 'if (!this.#settling && this.#holds()) {', replace: 'if (this.#holds()) {', test: 'view' },
	{ name: "view: a closed pane holding for a race's answer not waited for", file: view, find: 'return !!this.#live && (!!this.#barrier?.answered || this.#held !== null)', replace: 'return !!this.#live && !!this.#barrier?.answered', test: 'view' },
	{ name: 'view: a closed pane whose race hold gave up waits on', file: view, find: `${T2}this.#tellLost()\n${T2}this.#settled()\n`, replace: `${T2}this.#tellLost()\n`, test: 'view' },
	{ name: 'view: what was begun during the wait not committed', file: view, find: `${T3}this.#session.commitEdit(null)\n${T2}} finally {`, replace: `${T2}} finally {`, test: 'view' },
	{ name: 'view: the binding lets go before what was begun during the wait is committed', file: view, find: 'return this.#letGo?.done ?? null', replace: 'return this.#settling?.settled ?? null', test: 'view' },
	{ name: 'view: a closing pane not told of a rename goes dead', file: view, find: `if (this.file?.path !== path) return\n${T2}this.#session.file = path\n`, replace: `if (this.file?.path !== path) return\n`, test: 'view' },
	{ name: 'bindings: a view not told its note was renamed', file: binding, find: `${T3}host.liveRenamed?.(moved)\n`, replace: '', test: 'binding' },
	{ name: 'barrier: one letting go answers intents still (each answer a new hold to wait out)', file: barrier, find: 'if (this.#leaving || (this.#mine &&', replace: 'if ((this.#mine &&', test: 'view' },
	{ name: 'view: a closing pane answers intents still', file: view, find: `${T3}this.#barrier?.leave()\n`, replace: '', test: 'view' },
	{ name: "view: sync stopping drops a race's hold, and what was typed during it", file: view, find: `${T2}this.#stopHolding()\n${T2}const barrier = this.#barrier\n`, replace: `${T2}const barrier = this.#barrier\n`, test: 'view' },
	{ name: 'view: one slow to answer but heard from lately taken as away', file: view, find: 'if (barrier.unanswered.some((client) => Date.now() - (awareness?.meta.get(client)?.lastUpdated ?? 0) < awayAfter)) {', replace: 'if (false) {', test: 'view' },
	{ name: 'view: cells saved while holding not remembered', file: view, find: `${T2}this.#heldAtSave(written)\n`, replace: '', test: 'view' },
	{ name: "view: cells saved while holding never named at the next run's start", file: view, find: `${T}if (!earlier.length) return\n`, replace: `${T}return\n`, test: 'view' },
	{ name: 'view: cells saved while holding named in the run that saved them (another pane may hold still)', file: view, find: '.filter(([, held]) => held.run !== thisRun)', replace: '.filter(() => true)', test: 'view' },
	{ name: 'view: cells saved while holding not forgotten once the hold ends here', file: view, find: `${T2}this.#forgetHeldAtSave()\n`, replace: '', test: 'view' },
	{ name: 'view: nothing on disk before the wait (a pane closed, then Obsidian quitting, loses it)', file: view, find: `${T3}await this.save()\n`, replace: '', test: 'view' },
	{ name: 'barrier: one letting go answers the intents it deferred once its own change ends', file: barrier, find: `${T2}if (this.#leaving) return\n`, replace: '', test: 'barrier' },
	// ── one device's panes of a note (one awareness): what the device answered, kept for all of them ──
	{ name: 'barrier: a pane made later never takes on what the device answered', file: barrier, find: `${T2}for (const [id, client] of this.#device) this.#holding.set(id, client)\n`, replace: '', test: 'barrier' },
	{ name: 'barrier: a pane made later never takes on what the device answered (view)', file: barrier, find: `${T2}for (const [id, client] of this.#device) this.#holding.set(id, client)\n`, replace: '', test: 'view' },
	{ name: 'barrier: every pane answers for the device (two ACKs, one holding nothing)', file: barrier, find: 'if (shared && this.#device.has(id)) {', replace: 'if (false) {', test: 'barrier' },
	{ name: 'barrier: every pane answers for the device (view)', file: barrier, find: 'if (shared && this.#device.has(id)) {', replace: 'if (false) {', test: 'view' },
	{ name: "barrier: another pane's own change taken on for the device", file: barrier, find: 'const shared = client !== this.client', replace: 'const shared = true', test: 'barrier' },
	{ name: 'barrier: a change that arrived still kept for the device', file: barrier, find: `${T4}this.#device.delete(entry.to)\n`, replace: '', test: 'barrier' },
	{ name: 'barrier: a change that arrived still kept for the device (view)', file: barrier, find: `${T4}this.#device.delete(entry.to)\n`, replace: '', test: 'view' },
	{ name: 'barrier: a hold given up still taken on by a pane made later', file: barrier, find: 'for (const id of [...this.#holding.keys(), ...this.#answering.keys()]) this.#device.delete(id)', replace: 'void this.#device', test: 'barrier' },
	{ name: 'barrier: a hold given up still taken on by a pane made later (view)', file: barrier, find: 'for (const id of [...this.#holding.keys(), ...this.#answering.keys()]) this.#device.delete(id)', replace: 'void this.#device', test: 'view' },
	{ name: "barrier: a pane taking on another pane's hold isn't told so (no wait of its own)", file: barrier, find: `${T3}this.#held ||= holdNow\n`, replace: '', test: 'view' },
	{ name: 'barrier: its change made, a pane holds for what another pane answered before that change goes', file: barrier, find: 'this.#answer(deferred.id, deferred.client, false)', replace: 'this.#answer(deferred.id, deferred.client, true)', test: 'barrier' },
	{ name: "barrier: its change made, a pane holds for what another pane answered before that change goes (view)", file: barrier, find: 'this.#answer(deferred.id, deferred.client, false)', replace: 'this.#answer(deferred.id, deferred.client, true)', test: 'view' },
	{ name: 'view: panes of one note answer each for itself', file: view, find: 'new Barrier(link.awareness.clientID, deviceAnswers(link.awareness))', replace: 'new Barrier(link.awareness.clientID)', test: 'view' },
	{ name: 'view: a pane made while another holds gets no wait of its own', file: view, find: 'if (barrier.adopt()) this.#startHoldTimer()', replace: 'barrier.adopt()', test: 'view' },
	{ name: 'view: a pane bound while another holds holds for nothing', file: view, find: 'if (barrier.adopt()) this.#startHoldTimer()', replace: 'void barrier', test: 'view' },
	{ name: "view: a pane taking on another's hold as it arrives gets no wait of its own", file: view, find: `${T2}else if (step?.held) this.#startHoldTimer()\n`, replace: '', test: 'view' },
	{ name: 'view: a pane letting go lets go though another pane answered meanwhile', file: view, find: 'if (this.#settling || !this.#live || !this.#barrier?.adopt()) continue', replace: 'continue', test: 'view' },
	{ name: 'view: a pane letting go and taking on a hold gets no wait of its own', file: view, find: `${T3}this.#startHoldTimer()\n${T3}this.#settling = waitToSettle()\n`, replace: `${T3}this.#settling = waitToSettle()\n`, test: 'view' },
	{ name: 'view: what changed here around the sheet, not sent yet, dropped when a text arrives', file: view, find: 'this.data = around.text', replace: 'this.data = text', test: 'view' },
	{ name: 'around: the values section merged with the rest (they clash)', file: around, find: ".replace(valuesWithGap, '')", replace: '', test: 'around' },
	{ name: 'around: the gap before the values section taken as LF only (a CRLF note gains a stray line)', file: around, find: '(?:\\\\r?\\\\n)*${valuesSectionPattern.source}', replace: '\\\\n*${valuesSectionPattern.source}', test: 'around' },
	{ name: 'around: the gap before the values section taken as LF only (view)', file: around, find: '(?:\\\\r?\\\\n)*${valuesSectionPattern.source}', replace: '\\\\n*${valuesSectionPattern.source}', test: 'view' },
	{ name: 'around: a clash of ours not named', file: around, find: "(lost.push(key ? `property ${key.replace(/#\\d+$/, '')}` : 'the lines before the first property'), t)", replace: 't', test: 'around' },
	{ name: 'around: a line we deleted kept where they changed nothing of it', file: around, find: 'if (i < o.length && ma[i] >= 0 && mb[i] >= 0) out.push(o[i])', replace: 'if (i < o.length && mb[i] >= 0) out.push(o[i])', test: 'around' },
	{ name: 'around: a line we add beside a line they edited taken as a clash', file: around, find: 'else if (!theirs.length || mine.pure.has(i) || other.pure.has(i)) out.push(', replace: 'else if (!theirs.length) out.push(', test: 'around' },
	{ name: 'around: lines both replaced differently both kept (no clash)', file: around, find: `${T3}out.push(...theirs)\n${T3}// (Lost by count`, replace: `${T3}out.push(...theirs, ...ours)\n${T3}// (Lost by count`, test: 'around' },
	{ name: 'around: a line of ours they wrote at the same place too named lost', file: around, find: 'const at = written.indexOf(line)', replace: 'const at = -1', test: 'around' },
	{ name: 'around: a clashing line of ours not named where its text stands elsewhere in the result', file: around, find: "else if (line && line !== sheetMark) lost.push(line)", replace: "else if (line && line !== sheetMark && !out.some((kept) => kept.trim() === line)) lost.push(line)", test: 'around' },
	{ name: 'around: a line we removed that they changed not named', file: around, find: '.length) overruled.push(o[j].trim())', replace: '.length) void overruled', test: 'around' },
	{ name: 'view: a line we removed that they changed, kept unsaid', file: view, find: 'if (around.overruled.length) new Notice(', replace: 'if (false) new Notice(', test: 'view' },
	{ name: 'view: one change on disk told of twice taken in twice', file: view, find: `${T2}if (text === this.#diskText) return\n`, replace: '', test: 'view' },
	{ name: 'around: an emptied frontmatter left behind', file: around, find: 'const dropped = !body.length && (!mine.front || !other.front)', replace: 'const dropped = false', test: 'around' },
	{ name: "view: another pane's save of the note taken in as an outside edit", file: view, find: `${T}diskSeen.set(awareness, { latest: text, from: text })\n`, replace: `${T}diskSeen.delete(awareness)\n`, test: 'view' },
	{ name: "view: a pane's saves never noted for the others", file: view, find: `${T2}if (this.#live) savedHere(this.#live.awareness, written)\n`, replace: '', test: 'view' },
	{ name: 'view: a save still passed over after the file changed from it (an outside edit back to it undone)', file: view, find: `${T}diskSeen.set(awareness, { latest: text, from })\n`, replace: `${T}if (!seen) diskSeen.set(awareness, { latest: text, from })\n`, test: 'view' },
	{ name: "view: an outside edit merged against the pane's own old disk text, not what the file changed from", file: view, find: 'const from = seen?.latest ?? fallback', replace: 'const from = fallback', test: 'view' },
	{ name: 'view: a clash around the sheet unsaid', file: view, find: 'if (around.lost.length) new Notice(', replace: 'if (false) new Notice(', test: 'view' },
	{ name: "around: ours's new properties put before theirs", file: around, find: 'new Set([...other.keys(), ...mine.keys()])', replace: 'new Set([...mine.keys(), ...other.keys()])', test: 'around' },
	{ name: 'around: an arriving text with an unclosed block taken as a clash (ours dropped, a false notice)', file: around, find: `${T}const block = findSheetBlocks(theirs)[0]\n`, replace: `${T}const block = findSheetBlocks(theirs)[0]\n${T}if (!block?.closed) return { text: theirs, lost: ['what you wrote around the sheet'] }\n`, test: 'around' },
	{ name: 'view: a closing pane whose hold ran out sends before taking on what another pane answered', file: view, find: `${T2}this.#settled()\n${T2}this.#proceed()\n${T2}this.#live?.changed()\n`, replace: `${T2}this.#proceed()\n${T2}this.#live?.changed()\n${T2}this.#settled()\n`, test: 'view' },
	{ name: 'view: a pane letting go still asks for its own change', file: view, find: ' || barrier.mine || barrier.leaving) return', replace: ' || barrier.mine) return', test: 'view' },
	{ name: "bindings: a view let go before its note (its awareness ahead of its last text)", file: binding, find: `${T3}if (left) bound.live.close()\n${T3}else bound.live.release(base)\n${T2}} finally {\n${T3}host.liveAttach(null)\n`, replace: `${T3}host.liveAttach(null)\n${T2}} finally {\n${T3}if (left) bound.live.close()\n${T3}else bound.live.release(base)\n`, test: 'binding' },
	{ name: "notes: another opening of the note kept, the closing one's last edits wait behind the device's awareness", file: liveNotes, find: `${T3}this.sendNow(fileId);\n${T3}if (--entry.refs > 0) return;\n`, replace: `${T3}if (--entry.refs > 0) return;\n${T3}this.sendNow(fileId);\n`, test: 'notes' },
	{ name: 'bindings: another pane of the note left out of the agreement when one lets go', file: binding, find: `${T3}for (const other of this.bound.values()) if (other.awareness === bound.awareness) other.relink()\n`, replace: '', test: 'binding' },
	{ name: 'view: sync stopping during a race hold sends what was typed without a word', file: view, find: 'if (cells.length) new Notice(`Oxidian: sync stopped while', replace: 'if (false) new Notice(`Oxidian: sync stopped while', test: 'view' },
	{ name: 'view: a race hold told against the text agreed, not its own as it began', file: view, find: 'maxAnswerWait), base: this.data }', replace: 'maxAnswerWait), base: this.#agreed }', test: 'view' },
	{ name: "notes: awareness changes made in one task sent apart (a part cleared, then said again, seen gone between)", file: liveNotes, find: `${T4}\tfor (const id of changed) queued.add(id);\n${T4}\treturn;\n`, replace: `${T4}\tvoid changed;\n`, test: 'notes' },
	{ name: "bindings: a renamed note's view no longer synced", file: binding, find: 'valid: () => host.liveFile() === bound.path,', replace: 'valid: () => host.liveFile() === path,', test: 'binding' },
	{ name: 'bindings: what a view holds back not sent as it lets go', file: binding, find: `${T2}host.liveLeaving?.()\n`, replace: '', test: 'binding' },
	{ name: 'bindings: a closed view let go before it took in what it waits for', file: binding, find: 'const settling = now ? null : host.liveSettling?.()', replace: 'const settling = null', test: 'binding' },
	{ name: 'bindings: a settling view never let go', file: binding, find: 'void settling.then(() => this.unbind(host, left, true))', replace: 'void settling', test: 'binding' },
	{ name: 'bindings: sync stopping waits for a settling view', file: binding, find: 'host.liveFile() !== bound.path, true)', replace: 'host.liveFile() !== bound.path)', test: 'binding' },
	{ name: 'bindings: the note closed under a settling view waits for it', file: binding, find: 'this.unbind(host, false, true)', replace: 'this.unbind(host, false)', test: 'binding' },
	{ name: "view: a change made where it was asked, not through others' that landed", file: view, find: 'const again = through?.[0].length === 1 ? through[0][0] : null', replace: 'const again = waiting.op', test: 'view' },
	{ name: "view: a change others' moved made as asked", file: view, find: 'const asAsked = !waiting.landed.length || (!!again && sameLineOp(again, waiting.op))', replace: 'const asAsked = true', test: 'view' },
	{ name: "view: an undo made again through others' changes", file: view, find: '!waiting.travel && !!again', replace: '!!again', test: 'view' },
	{ name: 'view: a change not made, unsaid', file: view, find: ` else if (!made && !(waiting.travel && asAsked)) new Notice('Oxidian: someone changed rows or columns of this spreadsheet at the same moment, so your change of rows or columns wasn\\'t made. Try again.')\n`, replace: '\n', test: 'view' },
	{ name: 'view: queued lost lines not moved through changes that arrive', file: view, find: `${T2}this.#lostThrough(arrived, text)\n`, replace: '', test: 'view' },
	{ name: 'view: lost lines not moved through own changes since the last write', file: view, find: `${T3}this.#lostThroughOps(ops, spreadsheet)\n`, replace: '', test: 'view' },
	{ name: 'OwnChanges: own typed text not followed through arriving changes', file: own, find: `${T3}this.#typedThrough(op, read)\n`, replace: '', test: 'view' },

	// ── a value that lost to one typed at the same moment, told ──
	{ name: 'view: a line passed over and dropped by a write not named', file: view, find: 'if (live.dropped.length) {', replace: 'if (false) {', test: 'view' },
	{ name: "view: a merge's lost cells not named", file: view, find: `${T3}if (this.#live) this.#lost.push(...lostCells(merged.conflicts, theirs))\n`, replace: '', test: 'view' },
	{ name: 'view: one entry per lost line (a race answer pushed out of the array)', file: view, find: "const lost: LostLine[] = this.#lost.length && !this.#barrier?.holding ? [{ kind: 'lost', lines: this.#lost.splice(0) }] : []", replace: "const lost: LostLine[] = this.#barrier?.holding ? [] : this.#lost.splice(0).map((line) => ({ kind: 'lost', lines: [line] }))", test: 'view' },
	{ name: 'view: a lost line sent ahead of the text that takes it out', file: view, find: 'this.#lost.length && !this.#barrier?.holding ?', replace: 'this.#lost.length ?', test: 'view' },
	{ name: 'OwnChanges: told of a lost value still in its cell', file: own, find: 'typed.input === lost.input && !holds(typed))', replace: 'typed.input === lost.input)', test: 'view' },
	{ name: 'OwnChanges: own typed text not known', file: own, find: `${T2}for (const { sheet, at, value } of changes) if (value?.input) this.#typed.push({ sheet, at, input: value.input })\n`, replace: '', test: 'view' },
	{ name: "format: others' passed-over lines dropped unnamed", file: format, find: 'else if (now === null && line !== first) others.push(line)', replace: '', test: 'format' },
	{ name: 'format: the line read that an own carried line replaced unnamed', file: format, find: `${T2}if (line !== own) others.push(line)\n`, replace: '', test: 'format' },
	{ name: 'format: a passed-over line written again named lost', file: format, find: 'const dropped = kept.passed.filter((line) => !written!.has(line))', replace: 'const dropped = kept.passed', test: 'format' },

	// ── undo and redo over a structural change; a newer format ──
	{ name: 'session: an undo not told as a structural change', file: session, find: 'spreadsheet: op ? madeBy(spreadsheet, this.spreadsheet, op) : spreadsheet }', replace: 'spreadsheet }', test: 'session' },
	{ name: 'session: an undo not asked at the gate', file: session, find: 'if (op && !held && this.gate && ', replace: 'if (false && this.gate && ', test: 'session' },
	{ name: 'session: a held undo loses its step', file: session, find: `${T2}if (back) this.history.redo(stepped)\n${T2}else this.history.undo(stepped)\n`, replace: '', test: 'session' },
	{ name: 'session: a held undo goes whatever step is next by then', file: session, find: 'if (held && stepped !== held) {', replace: 'if (false) {', test: 'session' },
	{ name: 'session: a change made once agreed leaves the draft and selection where they were', file: session, find: 'if (later) this.#followInto(before, next)', replace: 'if (false) this.#followInto(before, next)', test: 'session' },
	{ name: 'session: cells changed elsewhere not followed through a structural step', file: session, find: 'const arrived = op ? arrivedThrough(this.#arrived, this.spreadsheet, op) : this.#arrived', replace: 'const arrived = this.#arrived', test: 'session' },
	{ name: 'session: redo forgets the change', file: session, find: `${T2}current.op = stepped.op\n`, replace: '', test: 'session' },
	{ name: 'session: a structural change not kept with its step', file: session, find: 'op: lineOpBetween(before, next) ?? undefined', replace: 'op: undefined', test: 'session' },
	{ name: 'session: a newer format editable', file: session, find: 'return !!this.live?.readOnly || this.newerFormat', replace: 'return !!this.live?.readOnly', test: 'session' },
	{ name: "format: today's version taken as newer", file: format, find: '> sheetFormatVersion', replace: '>= sheetFormatVersion', test: 'session' },

	// ── the view's holding ──
	{ name: 'view: never holds what arrives after a race won', file: view, find: 'if (won && !this.#held) this.#held =', replace: 'if (false) this.#held =', test: 'view' },
	{ name: "view: held, shown before the loser's answer", file: view, find: 'return this.#own.answered(arrived ?? []) ? this.#release(held) : false', replace: 'return this.#release(held)', test: 'view' },
	{ name: 'view: not written out once the answer is in', file: view, find: `${T2}if (this.data !== held.text) this.#pending = true\n`, replace: '', test: 'view', equivalent: 'the write-out that takes out a line the parser passed over asks for a send itself (the lost entry naming it), so the text goes out anyway: no fault moves in fallback seeds 1 to 1500' }
]

/** What one mutant did to its tests. */
type Outcome = 'killed' | 'SURVIVED' | 'expected (equivalent)' | 'BROKE the build' | 'NOT FOUND' | 'found'

/** Runs one test file in its folder: its output, both streams. */
async function run(test: keyof typeof tests): Promise<string> {
	const { cwd, file } = tests[test]
	const done = await Bun.$`bun test ${file}`.cwd(join(root, cwd)).nothrow().quiet()
	return done.stdout.toString() + done.stderr.toString()
}

/** Applies one mutant, runs its tests, and restores the file from the copy read before. */
async function grade(mutant: Mutant): Promise<{ outcome: Outcome; failed: string }> {
	const path = join(root, mutant.file)
	const original = await Bun.file(path).text()
	// (In the file's own line endings: a checkout may have turned them into CRLF.)
	const eol = original.includes('\r\n') ? '\r\n' : '\n'
	const [find, replace] = [mutant.find, mutant.replace].map((text) => text.replaceAll('\n', eol))
	if (original.split(find).length !== 2) return { outcome: 'NOT FOUND', failed: '' }
	if (args.includes('--check')) return { outcome: 'found', failed: '' }
	// (A function as the replacement: a string one would read `$&` and the like in the code as patterns.)
	await Bun.write(path, original.replace(find, () => replace))
	try {
		const out = await run(mutant.test)
		const failed = out.match(/^\(fail\).*$/gm)?.slice(0, 1).join('') ?? ''
		// (Tests that didn't run at all failed to load: the mutant broke the build, which proves nothing.)
		if (!/^\s*\d+ pass/m.test(out)) return { outcome: 'BROKE the build', failed: out.slice(0, 200) }
		if (/^\s*[1-9]\d* fail/m.test(out)) return { outcome: 'killed', failed }
		return { outcome: mutant.equivalent ? 'expected (equivalent)' : 'SURVIVED', failed: mutant.equivalent ?? '' }
	} finally {
		await Bun.write(path, original)
		if ((await Bun.file(path).text()) !== original) throw new Error(`restore failed: ${path}`)
	}
}

const args = Bun.argv.slice(2)
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null
const from = args.includes('--from') ? Number(args[args.indexOf('--from') + 1]) : 0
const chosen = mutants.filter((m) => !only || m.name.toLowerCase().includes(only.toLowerCase())).slice(from)
const counts = new Map<Outcome, number>()
for (const mutant of chosen) {
	const { outcome, failed } = await grade(mutant)
	counts.set(outcome, (counts.get(outcome) ?? 0) + 1)
	console.log(`${outcome.padEnd(22)}${mutant.name}${failed ? `  ·  ${failed.slice(0, 160)}` : ''}`)
}
console.log(`\n${chosen.length} mutants: ${[...counts].map(([outcome, n]) => `${n} ${outcome}`).join(', ')}`)
process.exitCode = (counts.get('SURVIVED') ?? 0) + (counts.get('NOT FOUND') ?? 0) + (counts.get('BROKE the build') ?? 0) ? 1 : 0
