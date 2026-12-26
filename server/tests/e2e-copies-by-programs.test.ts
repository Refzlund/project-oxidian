import { expect, setDefaultTimeout, test } from 'bun:test';
import { online, sentText, type TestDevice } from './harness';
import { onServer, TellingPc } from './telling-obsidian';

/**
 * A copy that another program makes of a file with a mark of its own waits until its person shares it, whatever its kind, its name and its folder are, also where it's
 * written over a file that others have. It counts by what is in it. A copy that is made in Obsidian goes out like any new file, and so does whatever a program makes
 * that is like none of these.
 */
setDefaultTimeout(100_000);

const KINDS = ['md', 'csv', 'xlsx', 'png'];
/** A long file, of which `plum <tag>` is nobody's but Arthur's. */
const words = (tag: string, more = ''): string => `${Array.from({ length: 30 }, (_, i) => `line ${i} of ${tag} keeps ${(i * 7919) % 1009} pears and ${(i * 104729) % 997} figs`).join('\n')}\nplum ${tag} ends it\n${more}`;
/** One that has no two words in a row in common with these. */
const other = (tag: string): string => Array.from({ length: 40 }, (_, i) => `${tag}${i} ${tag}${(i * 31) % 97}`).join('\n');
const marked = (kind: string) => `In/plan.${kind}`;

interface Scene {
	r: TellingPc;
	basia: TestDevice;
	ids: Record<string, string>;
	/** What waits, and what Basia has but for the files that were there. */
	now(): Promise<{ waits: string[]; hers: string[]; sent: string[] }>;
	/** All has had its time. */
	settled(): Promise<void>;
}

/** Files with a mark of their own, others in a folder that is marked, and open ones. */
async function withFiles(run: (set: Scene) => Promise<void>, open: Record<string, string> = {}): Promise<void> {
	const r = new TellingPc();
	try {
		await r.start();
		const basia = await r.world.join(await r.laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
		const { api } = r.laptop.engine;
		await api.setPathSetting('folder', 'Shut', 'hidden');
		const files = { ...Object.fromEntries(KINDS.map((kind) => [marked(kind), 'the first words\n'])), 'Shut/trip.md': other('trip'), 'Shut/costs.csv': other('costs') };
		await r.fill({ ...files, ...open });
		const ids = await onServer(r.laptop);
		for (const kind of KINDS) await api.setPathSetting('file', ids[marked(kind)], 'hidden');
		await r.fill(Object.fromEntries(KINDS.map((kind) => [marked(kind), words(kind)])));
		await online(basia);
		await r.world.settle();
		await run({
			r,
			basia,
			ids,
			now: async () => ({
				waits: (await api.heldFiles()).map((f) => f.path).sort(),
				hers: [...basia.fs.files.keys()].filter((path) => !path.startsWith('.') && !(path in open)).sort(),
				sent: [...new Set(sentText(r.world, basia).match(/plum \w+/g) ?? [])].sort()
			}),
			settled: async () => {
				for (let i = 0; i < 2; i++) {
					await r.pc.engine.syncNow();
					await r.waited();
				}
			}
		});
	} finally {
		await r.world.stop();
	}
}

type How = 'as it is made' | 'by a look' | 'as Obsidian starts' | 'without a connection' | 'without a connection, and Obsidian is killed' | 'without a connection, and Obsidian is closed';
const HOWS: How[] = ['as it is made', 'by a look', 'as Obsidian starts', 'without a connection', 'without a connection, and Obsidian is killed', 'without a connection, and Obsidian is closed'];

/** New files come to be on the PC. */
async function make({ r, settled }: Scene, how: How, files: Record<string, string>, isHere: boolean): Promise<void> {
	const all = Object.entries(files);
	const unseen = () => all.forEach(([path, text]) => r.pc.fs.put(path, text));
	if (how === 'by a look') unseen();
	else if (how === 'as Obsidian starts') await r.opened(unseen);
	else {
		r.cut = how !== 'as it is made';
		for (const [path, text] of all) r.make(path, text, isHere);
		// (What was made here is written down in a moment.)
		if (r.cut) await Bun.sleep(2_300);
		if (how.endsWith('killed')) await r.killed(() => void (r.cut = false));
		if (how.endsWith('closed')) await r.opened(() => void (r.cut = false));
		r.cut = false;
	}
	await settled();
}

const COPIES: Record<string, string> = {
	// The same, beside it and elsewhere, under any name.
	...Object.fromEntries(KINDS.flatMap((kind) => [`In/plan 2.${kind}`, `Else/${kind} of today.${kind}`, `Else/${kind}7f3.tmp`].map((path) => [path, words(kind)]))),
	// With a few lines more, or most of it.
	'Else/written on.md': words('md', 'and a line that somebody put in\nand another one\n'),
	'Else/written on.csv': words('csv', 'and,a,line\n'),
	'Else/table as text.txt': words('csv', 'and,another,line\n'),
	'Else/most of it.md': words('md').split('\n').slice(6).join('\n')
};

/** (A note's text in a file of another kind waits whoever makes it: e2e-backups.) */
const { 'Else/md7f3.tmp': _, ...OF_A_KIND } = COPIES;

test('copies that another program makes wait, however this device comes to know of them', async () => {
	const all = await Promise.all(
		HOWS.map(async (how) => {
			let found: unknown;
			await withFiles(async (set) => {
				await make(set, how, COPIES, false);
				found = await set.now();
			});
			return [how, found];
		})
	);
	expect(all).toEqual(HOWS.map((how) => [how, { waits: Object.keys(COPIES).sort(), hers: [], sent: [] }]));
});

test('copies that are made in Obsidian go out, also the ones that were made without a connection before it was closed', async () => {
	const hows = HOWS.filter((how) => how !== 'by a look' && how !== 'as Obsidian starts');
	const all = await Promise.all(
		hows.map(async (how) => {
			let found: unknown;
			await withFiles(async (set) => {
				await make(set, how, OF_A_KIND, true);
				const { waits, hers } = await set.now();
				found = { waits, hers };
			});
			return [how, found];
		})
	);
	expect(all).toEqual(hows.map((how) => [how, { waits: [], hers: Object.keys(OF_A_KIND).sort() }]));
});

test('where Obsidian can’t tell who makes a file, a copy is a copy like any other', async () => {
	await withFiles(async (set) => {
		set.r.knowsMakers = false;
		await make(set, 'as it is made', OF_A_KIND, false);
		const { waits, hers } = await set.now();
		expect([waits, hers]).toEqual([[], Object.keys(OF_A_KIND).sort()]);
	});
});

test('what a program makes that is no copy of a marked file goes out: of files of one template, of a few words, or out of a folder that is marked', async () => {
	const template = (what: string) => `# Meeting\n\n## Who was there and what was said\n\n${what}\n\n## What we agreed on and who does it until when\n\n- [ ] to be written down by whoever opened the meeting\n`;
	const files = {
		'Else/of its own.md': 'a new note of a program, with words that no other file has, and enough of them to say which one it is\n',
		'Else/of its own.csv': 'one,two\nthree,four\nfive,six\nseven,eight\nnine,ten\n',
		'In/quarter.xlsx': 'a workbook that a program made, of quite another matter\n',
		'In/dog.png': 'a picture of the dog, in the park\n',
		'Work/Monday.md': template('Carl and Eve were there, and the roof is to be mended'),
		'Else/few.md': 'call the plumber\n',
		'Else/trip.md': other('trip'),
		'Else/costs of it.csv': other('costs')
	};
	const open = Object.fromEntries(['Friday', 'Thursday'].map((day) => [`Work/${day}.md`, template(`${day}, and nobody had anything to tell of but the weather`)]));
	await withFiles(async (set) => {
		const { r } = set;
		await r.fill({ 'Work/secret.md': template('Dan alone, about what he is paid'), 'Work/bank.md': 'call the bank again\n' });
		const ids = await onServer(r.laptop);
		for (const path of ['Work/secret.md', 'Work/bank.md']) await r.laptop.engine.api.setPathSetting('file', ids[path], 'hidden');
		await r.world.settle();
		await make(set, 'as it is made', files, false);
		const { waits, hers } = await set.now();
		expect([waits, hers]).toEqual([[], Object.keys(files).sort()]);
	}, open);
});

test('a plugin gives a marked file another name, and writes the next one where it was: that one waits, unless it is of another matter', async () => {
	await withFiles(async (set) => {
		const { r, ids } = set;
		await r.fill({ 'In/notes.md': 'the first words\n' });
		const { 'In/notes.md': notes } = await onServer(r.laptop);
		await r.laptop.engine.api.setPathSetting('file', notes, 'hidden');
		await r.fill({ 'In/notes.md': words('notes') });
		await r.world.settle();
		const to = { md: 'Backup/plan.md', csv: 'In/plan as it was.csv', xlsx: 'Backup/x.xlsx', png: 'In/before.png' } as Record<string, string>;
		for (const kind of KINDS) {
			r.renames(marked(kind), to[kind]);
			r.make(marked(kind), kind === 'png' || kind === 'xlsx' ? `${words(kind).slice(0, 40)}, and then something else\n` : words(kind, 'one line more\n'), true);
		}
		r.renames('In/notes.md', 'In/notes of the year before.md');
		r.make('In/notes.md', 'the year begins with a new page, on which nothing is said of the one before it\n', true);
		await set.settled();
		// (Of two workbooks nobody can say here that they're alike, and it's this person who put the next one there.)
		const { waits, hers } = await set.now();
		expect([waits, hers]).toEqual([['In/plan.csv', 'In/plan.md'], ['In/notes.md', 'In/plan.png', 'In/plan.xlsx']]);
		const now = await onServer(r.laptop);
		expect(KINDS.map((kind) => now[to[kind]])).toEqual(KINDS.map((kind) => ids[marked(kind)]));
	});
});

test('what sync puts aside of a marked file waits with it', async () => {
	await withFiles(async (set) => {
		const { r } = set;
		r.cut = true;
		for (const kind of ['csv', 'xlsx']) r.make(marked(kind), words(kind, 'of the PC\n'), true);
		for (const kind of ['csv', 'xlsx']) r.laptop.fs.put(marked(kind), words(kind, 'of the laptop\n').replace('line 3 ', 'the third '));
		await r.world.settle();
		r.cut = false;
		await set.settled();
		const aside = [...r.pc.fs.files.keys()].filter((path) => path.startsWith('In/') && !KINDS.map(marked).includes(path)).sort();
		expect(aside.length).toBeGreaterThan(0);
		expect(await set.now()).toEqual({ waits: aside, hers: [], sent: [] });
	});
});

test('shared once, a copy is with the others, and the file it was made of stays as it is', async () => {
	await withFiles(async (set) => {
		await make(set, 'as it is made', COPIES, false);
		const { api } = set.r.laptop.engine;
		const now = await onServer(set.r.laptop);
		for (const path of Object.keys(COPIES)) await api.release(now[path]);
		await set.r.world.settle();
		const { waits, hers } = await set.now();
		expect([waits, hers]).toEqual([[], Object.keys(COPIES).sort()]);
	});
});

/** Files that Basia has, and that a program writes copies over: the same as a marked one, with a line more, and one that was like it already. */
const HERS = Object.fromEntries(KINDS.map((kind) => [`Mirror/plan.${kind}`, other(`${kind}before`)]));
const OVER: Record<string, string> = Object.fromEntries(KINDS.map((kind) => [`Mirror/plan.${kind}`, words(kind)]));

test('a copy that is written over a file that others have waits, and the file goes on without them, however this device comes to know of it', async () => {
	const all = await Promise.all(
		HOWS.map(async (how) => {
			let found: unknown;
			await withFiles(async (set) => {
				await make(set, how, { ...OVER, 'Else/list.csv': words('csv', 'and,a,line\n'), 'Else/open.md': `${other('open')}\nand a line of a program\n` }, false);
				const { waits, sent } = await set.now();
				found = { waits, sent, left: [...set.basia.fs.files.keys()].filter((path) => /^(Mirror|Else)/.test(path)), hers: set.basia.fs.text('Else/open.md')?.includes('of a program') };
			}, { ...HERS, 'Else/list.csv': 'a,list\nof,hers\n', 'Else/open.md': other('open') });
			return [how, found];
		})
	);
	expect(all).toEqual(HOWS.map((how) => [how, { waits: [...Object.keys(OVER), 'Else/list.csv'].sort(), sent: [], left: ['Else/open.md'], hers: true }]));
});

test('shared, others have what is in it then, and the next copy over it waits; its person is told as it begins to', async () => {
	await withFiles(async (set) => {
		const { r, basia } = set;
		const { api } = r.laptop.engine;
		let told = 0;
		r.pc.engine.on('waits-to-be-shared', () => void told++);
		const kinds = ['md', 'csv', 'xlsx'];
		const next = (kind: string, n: number) => words(kind, `and ${['oak', 'gum', 'fir'][n]} is the next one\n`);
		const saves = async (n: number) => {
			for (const kind of kinds) for (const path of [marked(kind), `Mirror/plan.${kind}`]) r.make(path, next(kind, n));
			await set.settled();
			return (await onServer(r.laptop))['Mirror/plan.md'];
		};
		const first = await saves(0);
		const after = told;
		// Written over again and again, it's the same file, and nobody is told anything.
		expect([after > 0, await saves(1), told]).toEqual([true, first, after]);
		// Its person can be told which file each looks like a copy of.
		expect((await api.heldFiles()).map((f) => [f.path, f.like]).sort()).toEqual(kinds.map((kind) => [`Mirror/plan.${kind}`, set.ids[marked(kind)]]).sort());
		const now = await onServer(r.laptop);
		for (const kind of kinds) await api.release(now[`Mirror/plan.${kind}`]);
		await r.world.settle();
		expect(kinds.map((kind) => basia.fs.text(`Mirror/plan.${kind}`))).toEqual(kinds.map((kind) => next(kind, 1)));
		await saves(2);
		expect((await set.now()).waits).toEqual(kinds.map((kind) => `Mirror/plan.${kind}`).sort());
		expect([...new Set(sentText(r.world, basia).match(/\b(oak|gum|fir)\b/g))]).toEqual(['gum']);
	}, HERS);
});

test('what is written in Obsidian over a file that others have goes out, and what another program wrote over a note that is open waits', async () => {
	await withFiles(async (set) => {
		const { r, basia } = set;
		const live = (await r.pc.engine.openNote('Mirror/plan.md'))!;
		r.make('Mirror/plan.md', words('md'));
		expect(await r.pc.engine.mayTakeIn(live.fileId, words('md'), HERS['Mirror/plan.md'])).toBe(false);
		live.release();
		await make(set, 'without a connection, and Obsidian is closed', { 'Mirror/plan.csv': words('csv') }, true);
		const { waits, sent } = await set.now();
		expect([waits, sent, basia.fs.text('Mirror/plan.csv')]).toEqual([['Mirror/plan.md'], ['plum csv'], words('csv')]);
	}, HERS);
});

test('the version before of a closed file, put over a backup in another folder that everybody had: as it is made, by a look, and with Obsidian closed', async () => {
	const hows = ['as it is made', 'by a look', 'as Obsidian starts'] as const;
	const files = ['Shut/costs.csv', 'Shut/trip.md', marked('xlsx')];
	const backup = (path: string) => `Backup/${path.slice(path.lastIndexOf('/') + 1)}`;
	const all = await Promise.all(
		hows.map(async (how) => {
			let found: unknown;
			await withFiles(async (set) => {
				const { r, basia } = set;
				const { files: disk } = r.pc.fs;
				const saves = () => {
					for (const path of files) {
						// (It keeps the time that it had.)
						disk.set(backup(path), disk.get(path)!);
						r.pc.fs.put(path, `${r.pc.fs.text(path)}\nplum later is in the next one\n`);
					}
				};
				if (how === 'as Obsidian starts') await r.opened(saves);
				else saves();
				if (how === 'as it is made') for (const path of files) for (const one of [backup(path), path]) r.wrote(one);
				await set.settled();
				const { waits, sent } = await set.now();
				found = { waits, sent, left: files.filter((path) => basia.fs.files.has(backup(path))) };
			}, Object.fromEntries(files.map((path) => [backup(path), `an older one of ${path}, which everybody had\n`])));
			return [how, found];
		})
	);
	expect(all).toEqual(hows.map((how) => [how, { waits: files.map(backup).sort(), sent: [], left: [] }]));
});

test('somebody else’s file that a program writes copies over stays theirs, and one copy is beside it, not one more at each save', async () => {
	await withFiles(async (set) => {
		const { r, basia } = set;
		const hers = ['md', 'csv', 'xlsx'].map((kind) => `Mirror/plan.${kind}`);
		for (const path of hers) basia.fs.put(path, `${path}, of Basia\n`);
		await r.world.settle(3);
		await r.pc.engine.syncNow();
		let told = 0;
		r.pc.engine.on('waits-to-be-shared', () => void told++);
		const seen: unknown[] = [];
		for (const last of ['oak', 'gum']) {
			for (const path of hers) for (const to of [`In/${path.slice(7)}`, path]) r.make(to, words(path.slice(12), `and ${last} is the next one\n`));
			await set.settled();
			const { waits, sent } = await set.now();
			seen.push([waits, sent, told, [...r.pc.fs.files.keys()].filter((path) => path.startsWith('Mirror/')).length]);
		}
		expect(seen).toEqual([1, 2].map(() => [['Mirror/plan 2.csv', 'Mirror/plan 2.md', 'Mirror/plan 2.xlsx'], [], (seen[0] as unknown[])[2], 6]));
		for (const d of [basia, r.pc]) expect(hers.map((path) => d.fs.text(path))).toEqual(hers.map((path) => `${path}, of Basia\n`));
	});
});

test('a marked file has all that a shared one has, and a program writes the same into both, three days long: each goes on, also somebody else’s', async () => {
	const rows = (from: number, to: number) => `date,what,amount\n${Array.from({ length: to - from }, (_, i) => `2026-12-${10 + ((from + i) % 18)},shop ${from + i},${((from + i) * 7919) % 9973}`).join('\n')}\n`;
	const text = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `${tag}${i} ${tag}x${(i * 31) % 97} goes with ${tag}y${(i * 57) % 89}`).join('\n') + '\n';
	await withFiles(async (set) => {
		const { r, basia } = set;
		await r.fill({ 'Bank/year.csv': rows(0, 200), 'Me/plan.md': text('open', 14) + text('own', 14) });
		const ids = await onServer(r.laptop);
		for (const path of ['Bank/year.csv', 'Me/plan.md']) await r.laptop.engine.api.setPathSetting('file', ids[path], 'hidden');
		basia.fs.put('Bank/december of Basia.csv', rows(170, 200));
		await r.world.settle(3);
		await r.pc.engine.syncNow();
		const shared = (day: number) => ({ 'Bank/december.csv': rows(170, 200 + day * 3), 'Bank/december of Basia.csv': rows(170, 200 + day * 3), 'Team/plan.md': text('open', 14) + text('new', day * 3) });
		for (const day of [1, 2, 3]) {
			const files = { 'Bank/year.csv': rows(0, 200 + day * 3), 'Me/plan.md': text('open', 14) + text('new', day * 3) + text('own', 14), ...shared(day) };
			for (const [path, now] of Object.entries(files)) r.make(path, now);
			await set.settled();
			expect([day, (await set.now()).waits, Object.keys(shared(day)).filter((path) => basia.fs.text(path) !== shared(day)[path as 'Team/plan.md'])]).toEqual([day, [], []]);
		}
		const now = await onServer(r.laptop);
		expect(['Bank/december.csv', 'Team/plan.md'].map((path) => now[path])).toEqual(['Bank/december.csv', 'Team/plan.md'].map((path) => ids[path]));
		expect(Object.keys(now).filter((path) => path.startsWith('Bank/'))).toHaveLength(3);
	}, { 'Bank/december.csv': rows(170, 200), 'Team/plan.md': text('open', 14) });
});

test('a plugin in Obsidian writes a marked note’s text into a shared one that is open live: it goes to others, as whatever is written here', async () => {
	await withFiles(async (set) => {
		const { r, basia } = set;
		const live = (await r.pc.engine.openNote('Mirror/plan.md'))!;
		const id = (await onServer(r.laptop))['Mirror/plan.md'];
		r.make('Mirror/plan.md', words('md'), true);
		expect(await r.pc.engine.mayTakeIn(live.fileId, words('md'), HERS['Mirror/plan.md'])).toBe(true);
		live.release();
		await set.settled();
		const { waits } = await set.now();
		expect([waits, basia.fs.text('Mirror/plan.md'), (await onServer(r.laptop))['Mirror/plan.md']]).toEqual([[], words('md'), id]);
	}, HERS);
});
