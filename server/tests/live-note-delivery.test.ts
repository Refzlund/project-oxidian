import { expect, test } from 'bun:test';
import { textOf, Y } from '@oxidian/notes';
import { encodeFrame, FRAME, toBase64, type CommitOp, type Principal } from '@oxidian/protocol';
import { callCore } from '../src/core/rpc';
import { VaultCore, type Conn } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/**
 * A calendar note changed twice in a row, as moving an event back and forth on the computer does. The changes
 * fall inside the note's log gathering (`LIMITS.noteLogMs`, the real setting here, not the tests' 0), and the
 * phone must still hear each at once: before, it waited for the next request any device made, 3–6 s in use.
 */

const CAL = { id: 'cal', filter: 'file.inFolder("Calendar") && note.Start', props: ['Start'] };

/**
 * A laptop, and a phone with a calendar subscription and an open socket, sharing one calendar note made at the
 * start; `heard` is the subscription changes the phone's socket was sent, by when.
 */
function vault() {
	let clock = 1_000_000;
	const heard: number[] = [];
	const conns: Conn[] = [];
	const core = new VaultCore(bunSql(), { conns: () => conns, now: () => clock });
	const made = callCore(core, 'setup', ['Arthur', 'Laptop', 'AAAA', 'home']) as { ok: true; value: { personId: string; deviceId: string } };
	const laptop: Principal = { vault: 'home', person: made.value.personId, device: made.value.deviceId };
	const code = callCore(core, 'invite', [laptop, 'widget', false, ['Calendar']]) as { ok: true; value: string };
	const joined = core.claim(code.value, undefined, 'Phone', 'BBBB', 'home');
	const phone: Principal = { vault: 'home', person: joined.personId, device: joined.deviceId };
	core.subscribe(phone, CAL);
	const phoneConn: Conn = { principal: phone, open: new Set(), close: () => {}, save: () => {}, send: (data) => {
		if (JSON.parse(String(data)).t === 'sub') heard.push(clock);
	} };
	conns.push(phoneConn);
	core.connected(phoneConn);

	const doc = new Y.Doc();
	textOf(doc).insert(0, '---\nStart: 2026-12-12\n---\n');
	const op: CommitOp = { op: 'note', path: 'Calendar/Dentist.md', update: toBase64(Y.encodeStateAsUpdate(doc)), mtime: 1 };
	const [result] = core.commit(laptop, [op]);
	if (!result.ok) throw new Error('the note was refused');
	const fileId = (result as { fileId: string }).fileId;
	// The laptop with the note open in its editor: its edits go over its socket.
	const laptopConn: Conn = { principal: laptop, open: new Set([fileId]), send: () => {}, close: () => {}, save: () => {} };
	conns.push(laptopConn);

	/** @description The event moved to another day: the note's change, as one Yjs update. */
	const edit = (day: number) => {
		const before = Y.encodeStateVector(doc);
		const text = textOf(doc);
		text.delete(0, text.length);
		text.insert(0, `---\nStart: 2026-12-${day}\n---\n`);
		return Y.encodeStateAsUpdate(doc, before);
	};

	return {
		heard,
		/** @description Moves the clock to `ms` after the start. */
		at(ms: number) {
			clock = 1_000_000 + ms;
		},
		/** @description Moves the event from a computer that doesn't have the note open: over HTTP. */
		move(day: number) {
			expect(callCore(core, 'noteUpdate', [laptop, fileId, toBase64(edit(day))]).ok).toBe(true);
		},
		/** @description Moves the event from a computer with the note open in its editor: over its socket. */
		moveLive(day: number) {
			core.message(laptopConn, encodeFrame({ type: FRAME.update, file: fileId, payload: edit(day) }));
		}
	};
}

test('a calendar note moved again and again over HTTP reaches the phone at once each time', () => {
	const t = vault();
	t.at(1_000);
	t.move(13);
	t.at(5_000);
	t.move(12);
	// The note's making, then each move when it was made: nothing else happened in between to carry them.
	expect(t.heard).toEqual([1_000_000, 1_001_000, 1_005_000]);
});

test('a calendar note moved again and again in an open editor reaches the phone at once each time', () => {
	const t = vault();
	t.at(1_000);
	t.moveLive(13);
	t.at(5_000);
	t.moveLive(12);
	expect(t.heard).toEqual([1_000_000, 1_001_000, 1_005_000]);
});
