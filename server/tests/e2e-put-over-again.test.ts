import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { fromBase64, type CommitOp } from '@oxidian/protocol';
import { ben, cut, fromHere, held, hide, move, pc, phone, put, start, stop, texts, toldBen, world } from './renaming';

/*
	Another program puts a file over one that is there, and it goes again before it went up: deleted, moved away, or put over once more. What is made at its
	place then is another file, and has nothing of it, not in its history either. Nobody else hears a word of it.
*/

const cells = (word: string) => ['A1', 'B1', 'C1', 'A2', 'B2', 'C2'].map((cell, i) => `${JSON.stringify({ sheet: 's1', cell, input: `${word}${i} ${word} ${i * 7}` })}\n`).join('');
const KINDS = {
	note: { ending: 'md', of: (word: string) => Array.from({ length: 8 }, (_, i) => `${word}${i} is what this ${word} says\n`).join(''), typed: (text: string) => `${text}hers\n` },
	sheet: {
		ending: 'md',
		of: (word: string) => `---\noxidian-sheet: true\n---\n\`\`\`oxidian-sheet\n{"type":"oxidian-sheet","version":1}\n${cells(word)}\`\`\`\n`,
		typed: (text: string) => text.replace(/```\n$/, `${JSON.stringify({ sheet: 's1', cell: 'D1', input: 'hers' })}\n\`\`\`\n`)
	},
	table: { ending: 'csv', of: (word: string) => Array.from({ length: 8 }, (_, i) => `${word}${i};${word};${i * 7}\n`).join(''), typed: (text: string) => `${text}hers;1;2\n` }
};

/** The new files that were sent since the last start: the path of each, and what it was sent with. (Of one kept whole, its pieces go by themselves.) */
const sent: { path: string; text: string }[] = [];
const theirs = globalThis.fetch;
beforeAll(() => {
	const own = async (...asked: Parameters<typeof fetch>) => {
		const body = asked[1]?.body;
		if (typeof body === 'string' && body.includes('"ops"'))
			for (const op of JSON.parse(body).ops) if (op.op === 'note') sent.push({ path: op.path, text: [op.update, ...(op.segments ?? [])].map((update: string) => new TextDecoder().decode(fromBase64(update))).join('') });
		return theirs(...asked);
	};
	globalThis.fetch = Object.assign(own, theirs);
});
afterAll(() => void (globalThis.fetch = theirs));
afterEach(stop);

const idle = () => pc.engine.idle().catch(() => {});
const told = async (ms: number) => (await Bun.sleep(ms), await idle());

for (const kind of ['note', 'sheet', 'table'] as const)
	describe(`a ${kind} that was put over an open one goes before it went up`, () => {
		const { ending, of, typed } = KINDS[kind];
		const [PATH, HERS, MORE, AWAY] = [`Open/plan.${ending}`, `Diary/a.${ending}`, `Diary/b.${ending}`, `Open/away.${ending}`];
		const [plan, first, other, more] = [of('open'), of('plum'), of('pear'), of('fig')];

		/** Hers is put over the open one, the network goes as that one was replaced, and she writes in it. */
		async function putOver(isWritten: boolean): Promise<() => Promise<void>> {
			await start({ [PATH]: plan, [HERS]: first, [MORE]: more, [`Open/other.${ending}`]: of('else') });
			await hide('Diary');
			await Bun.sleep(20);
			fromHere();
			let back: Promise<() => Promise<void>> | null = null;
			pc.engine.on('replaced', () => void (back ??= cut()));
			move(HERS, PATH);
			pc.engine.fileChanged(PATH);
			pc.engine.fileDeleted(HERS);
			for (let i = 0; i < 300 && !back; i++) await Bun.sleep(10);
			expect(back).not.toBeNull();
			const connect = await back!;
			await idle();
			if (isWritten) {
				put({ [PATH]: typed(first) });
				pc.engine.fileChanged(PATH);
				await idle();
			}
			sent.length = 0;
			return connect;
		}

		/** Another file is made at its place. */
		function make(text = other): void {
			put({ [PATH]: text });
			pc.engine.fileCreated(PATH, text.length);
		}

		/** Nobody else heard of hers, and what is at its place went up as itself. */
		function isApart(now = other): void {
			expect(texts(pc)[PATH]).toBe(now);
			expect(texts(phone)[PATH]).toBe(now);
			// (Moved there, it goes up as the file that it was.)
			if (kind !== 'table' && now === other) expect(sent.filter(({ path }) => path === PATH)).not.toEqual([]);
			for (const { path, text } of sent) if (path === PATH) expect(text).not.toContain('plum');
			expect(toldBen()).not.toContain('plum');
			expect(JSON.stringify(texts(ben))).not.toContain('plum');
		}

		for (const isWritten of [false, true])
			describe(isWritten ? 'and she wrote in it' : 'as it was put there', () => {
				for (const pause of [0, 400])
					test(`deleted, and another one made there ${pause ? 'later' : 'at once'}`, async () => {
						const connect = await putOver(isWritten);
						pc.fs.files.delete(PATH);
						pc.engine.fileDeleted(PATH);
						if (pause) await told(pause);
						make();
						await idle();
						await connect();
						isApart();
						// (Made at once it may be the same one, saved anew by a program: whoever may not get that one waits.)
						expect(await held()).toEqual(pause ? {} : { [PATH]: 'was-closed' });
						if (pause) expect(texts(ben)[PATH]).toBe(other);
					});

				for (const pause of [0, 400])
					test(`moved away, and another one made there ${pause ? 'later' : 'at once'}`, async () => {
						const connect = await putOver(isWritten);
						await pc.fs.rename(PATH, AWAY);
						pc.engine.fileRenamed(PATH, AWAY);
						if (pause) await told(pause);
						make();
						await idle();
						await connect();
						isApart();
						expect(texts(phone)[AWAY]).toBe(isWritten ? typed(first) : first);
						expect(await held()).toEqual({ [AWAY]: 'was-closed' });
						expect(texts(ben)[PATH]).toBe(other);
					});

				test('another one of hers is put over it: that one waits as well', async () => {
					const connect = await putOver(isWritten);
					move(MORE, PATH);
					pc.engine.fileChanged(PATH);
					pc.engine.fileDeleted(MORE);
					await idle();
					await connect();
					isApart(more);
					expect(await held()).toEqual({ [PATH]: 'was-closed' });
					expect(toldBen()).not.toContain('fig');
				});

				test('it stays: it goes up as what it is', async () => {
					const connect = await putOver(isWritten);
					await connect();
					expect(texts(phone)[PATH]).toBe(isWritten ? typed(first) : first);
					expect(await held()).toEqual({ [PATH]: 'was-closed' });
					expect(toldBen()).not.toContain('plum');
				});
			});
	});

for (const [what, edits, stays] of [
	['writes in a note', ['bens\n'], true],
	['takes a line out of a note and puts it back', [null, ''], false]
] as const)
	test(`somebody ${what} just as the delete of it is sent, as another was put over it: ${stays ? 'theirs stays, and hers goes beside it' : 'it goes, as it has nothing new'}`, async () => {
		const { of } = KINDS.note;
		const [PATH, HERS] = ['Open/plan.md', 'Diary/a.md'];
		await start({ [PATH]: of('open'), [HERS]: of('plum'), 'Open/other.md': of('else') });
		await hide('Diary');
		await Bun.sleep(20);
		const { api } = pc.engine;
		const commit = api.commit.bind(api);
		let written = 0;
		const deletes: CommitOp[] = [];
		api.commit = async (ops, marker) => {
			if (!written && ops.some((op) => op.op === 'delete')) {
				written++;
				for (const more of edits) {
					put({ [PATH]: more === null ? of('open').split('\n').slice(1).join('\n') : `${of('open')}${more}` }, ben);
					ben.engine.fileChanged(PATH);
					await ben.engine.syncNow();
				}
			}
			deletes.push(...ops.filter((op) => op.op === 'delete'));
			return commit(ops, marker);
		};
		const errors: unknown[] = [];
		pc.engine.on('error', (e) => errors.push(e));
		move(HERS, PATH);
		pc.engine.fileChanged(PATH);
		pc.engine.fileDeleted(HERS);
		await idle();
		expect([written, errors]).toEqual([1, []]);
		// (Looked at anew at once, not in a later pass. It's said what of it was seen here.)
		expect(deletes[0]).toEqual({ op: 'delete', fileId: expect.any(String), base: 1, has: expect.any(Object) });
		expect(Object.values(texts(pc))).toContain(of('plum'));
		await world.settle(3);
		if (stays) for (const d of [pc, phone, ben]) expect(texts(d)[PATH]).toBe(`${of('open')}bens\n`);
		for (const d of [pc, phone]) expect(Object.entries(texts(d)).filter(([path, text]) => (path !== PATH) === stays && text === of('plum'))).toHaveLength(1);
	});
