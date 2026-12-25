import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { online, sentText, type TestDevice } from './harness';
import { named, onServer, TellingPc, textOf, withTexts } from './telling-obsidian';

/**
 * Another program saves a file by replacing it, again and again: an export that follows along, a log, a build. However often it did that before, and whatever
 * else goes meanwhile, a file that is there again within ten seconds of the moment it last went is the file it was. And one that stays away goes.
 */

/** How many times as fast as a real one the clock runs. `PACE=1`: the ten seconds are real. */
const PACE = Number(process.env.PACE ?? 8);
setDefaultTimeout(60_000 + 200_000 / PACE);
const sleep = (ms: number) => Bun.sleep(ms / PACE);

const KINDS = ['md', 'csv', 'xlsx'];
/** Who else sees a file. (Kept from Basia by a rule on its folder, or Private by a setting of its own.) */
const SEEN = ['Open', 'Ruled', 'Private'];

/** What Obsidian tells of a save: as it happens; only that the file changed, once it's there again; or late, also after a look at the whole vault that found it missing. */
type Told = 'deleted and made' | 'changed' | 'late' | 'late, after a look';

interface Row {
	/** How long the file is there from one save to the next: one after the other, and then from the front again. Or each falls into the reading of the log that tells of the one before. */
	between: readonly number[] | 'reading';
	/** How long there is no file. */
	away: number;
	told: Told;
	files: readonly string[];
	saves: number;
	/** It keeps the one before under another name: each time the same; or a new one each time, where it stays, or is taken away again soon. */
	keeps?: 'as one' | 'as a new one' | 'as a new one, for a moment';
}

interface LogApi {
	changes(from: number): Promise<{ entries: { fileId?: string; file?: { fileId: string } }[] }>;
}

/** What is to happen just as this device has read of a file (by its id) in the log, and before it does anything with that. Once for each. */
function asRead({ engine }: TestDevice): Map<string, () => void> {
	const next = new Map<string, () => void>();
	const calls = engine.api as unknown as LogApi;
	const changes = calls.changes.bind(calls);
	calls.changes = async (from) => {
		const page = await changes(from);
		for (const id of new Set(page.entries.map(({ fileId, file }) => file?.fileId ?? fileId ?? ''))) {
			const go = next.get(id);
			next.delete(id);
			go?.();
		}
		return page;
	};
	return next;
}

const twelve = [...SEEN.flatMap((folder) => KINDS.map((kind) => `${folder}/plan.${kind}`)), ...KINDS.map((kind) => `Open/more.${kind}`)];
/** Always the same numbers for one seed. */
const mixed = (seed: number, n: number, of: readonly number[]) => Array.from({ length: n }, () => of[(seed = (seed * 48_271) % 2_147_483_647) % of.length]);
const DISTANCES = [100, 1_000, 2_000, 5_000, 9_000, 11_000];

/** Runs a program that saves these files so, each in its own time, and says what is wrong after it. */
async function wrongAfter({ between, away, told, files, saves, keeps }: Row): Promise<unknown[]> {
	const r = new TellingPc();
	try {
		await r.start();
		const basia = await r.world.join(await r.laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
		const { api } = r.laptop.engine;
		await api.setRules([{ id: 'ruled', filter: 'file.inFolder("Ruled")', who: [basia.info.personId], level: 'hidden' }]);
		await r.fill({ ...withTexts(named('Kept', 30)), ...Object.fromEntries(files.map((path) => [path, 'the first words\n'])) });
		await r.fill(withTexts(files));
		const ids = await onServer(r.laptop);
		for (const path of files) if (path.startsWith('Private/')) await api.setPathSetting('file', ids[path], 'hidden');
		await online(basia);
		await r.world.settle();
		const had = async () => Object.fromEntries(await Promise.all(files.filter((path) => !path.endsWith('.md')).map(async (path) => [path, (await api.versions(ids[path])).versions.map((v) => v.version)] as const)));
		const versions = await had();

		[r.quiet, r.pace] = [10_000, PACE];
		await r.opened();
		const { fs, engine } = r.pc;
		const deleted: string[] = [];
		const calls = engine.api as unknown as { commit(ops: { op: string; fileId?: string }[]): Promise<unknown> };
		const commit = calls.commit.bind(calls);
		calls.commit = (ops) => {
			deleted.push(...ops.flatMap(({ op, fileId }) => files.filter((path) => op === 'delete' && ids[path] === fileId)));
			return commit(ops);
		};

		const text = (path: string, n: number) => `${textOf(path)}saved for the ${n}th time\n`;
		const read = asRead(r.pc);
		let notMet = 0;
		await Promise.all(
			files.map(async (path, k) => {
				const isLate = told.startsWith('late');
				const save = async (n: number) => {
					const kept = keeps === 'as one' ? `${path}.bak` : path.replace(/(\.\w+)$/, ` (before ${n})$1`);
					const isFirst = !fs.files.has(kept);
					if (keeps) fs.files.set(kept, fs.files.get(path)!);
					fs.files.delete(path);
					const tellsOfKept = () => {
						if (keeps && isFirst) engine.fileCreated(kept, 9);
						else if (keeps) engine.fileChanged(kept);
					};
					if (told === 'deleted and made') engine.fileDeleted(path);
					if (!isLate) tellsOfKept();
					if (told === 'late, after a look' && n % 3 === k % 3) void engine.syncNow();
					await Bun.sleep(Math.max(1.5, away / PACE));
					fs.put(path, text(path, n));
					if (between === 'reading' && begun < saves) read.set(ids[path], begin);
					if (isLate) {
						await sleep(60);
						engine.fileDeleted(path);
						tellsOfKept();
					}
					if (told === 'changed') engine.fileChanged(path);
					else engine.fileCreated(path, text(path, n).length);
					if (keeps !== 'as a new one, for a moment') return;
					await sleep(40);
					fs.files.delete(kept);
					engine.fileDeleted(kept);
				};
				await sleep(k * 170);
				let [begun, saved] = [0, Promise.resolve()];
				const begin = () => void (saved = save(begun++));
				for (begin(); begun < saves; ) {
					await saved;
					if (between === 'reading') {
						// (The one before is sent and read of within this time. Else the row says nothing.)
						for (let waited = 0; read.has(ids[path]) && waited < 20_000; waited += 5) await Bun.sleep(5);
						if (!read.delete(ids[path])) continue;
						notMet++;
					} else await sleep(between[(k + begun - 1) % between.length]);
					begin();
				}
				await saved;
			})
		);
		await sleep(11_000);
		await engine.idle();
		await sleep(11_000);
		await r.world.settle();

		const now = await onServer(r.laptop);
		const own = new Set((await api.pathSettings()).filter((s) => s.kind === 'file').map((s) => s.target));
		const after = await had();
		const reached = sentText(r.world, basia);
		return [
			...(notMet ? [`${notMet} saves weren't met by the reading of the log`] : []),
			...files.filter((path) => now[path] !== ids[path]).map((path) => `${path} is another file`),
			...deleted.map((path) => `the delete of ${path} was sent`),
			...files.filter((path) => path.startsWith('Private/') && !own.has(now[path])).map((path) => `${path} has lost its setting`),
			...files.filter((path) => r.laptop.fs.text(path) !== text(path, saves - 1)).map((path) => `${path} has another text`),
			...files.filter((path) => !(versions[path] ?? []).every((version) => after[path].includes(version))).map((path) => `${path} has lost earlier versions`),
			// (What it leaves under ever new names are files of their own, which this isn't about.)
			...files.filter((path) => !path.startsWith('Open/') && !(keeps === 'as a new one' && path.startsWith('Private/')) && reached.includes(textOf(path).trim())).map((path) => `${path} reached Basia`),
			...(r.asked.length ? ['he was asked'] : []),
			...(r.state === 'idle' ? [] : [r.state])
		];
	} finally {
		await r.world.stop();
	}
}

/** Several of them at once, each in a vault of its own. */
async function expectNothingWrong(rows: Record<string, Row>): Promise<void> {
	const wrong = await Promise.all(Object.entries(rows).map(async ([name, row]) => [name, await wrongAfter(row)] as const));
	expect(Object.fromEntries(wrong.filter(([, what]) => what.length))).toEqual({});
}

const seconds = (ms: number) => `${ms / 1_000} s`;

describe('ten saves and more in a row are the file it was', () => {
	for (const told of ['deleted and made', 'changed', 'late, after a look'] as const)
		for (const away of [1.5, 30, 400])
			for (const files of [twelve, 1] as const)
				test(`${files === 1 ? 'one file' : 'twelve at once'}, away for ${away} ms each time, told as ${told}`, async () => {
					const rows = DISTANCES.map((ms, i): [string, Row] => {
						// (Those that follow soon go on until the ten seconds since the first are over.)
						const saves = Math.max(10, Math.ceil(12_000 / (ms + away)));
						return [`every ${seconds(ms)}`, { between: [ms], away, told, files: files === 1 ? [twelve[(i * 4 + Math.round(away)) % 9]] : files, saves: files === 1 ? saves : Math.min(saves, 24) }];
					});
					for (const seed of [11, 12, 13]) rows.push([`mixed, ${seed}`, { between: mixed(seed, 14, DISTANCES), away, told, files: files === 1 ? [twelve[seed % 9]] : files, saves: 14 }]);
					await expectNothingWrong(Object.fromEntries(rows));
				});
});

describe('a save that falls into the reading of what the one before sent is the file it was', () => {
	for (const keeps of ['as a new one', 'as a new one, for a moment', 'as one', undefined] as const)
		test(keeps ? `the one before is kept ${keeps}` : 'nothing is kept', async () => {
			const rows = (['deleted and made', 'changed', 'late'] as const).flatMap((told) => [12, 30, 400].map((away): [string, Row] => [`away for ${away} ms, told as ${told}`, { between: 'reading', away, told, files: twelve, saves: 4, keeps }]));
			await expectNothingWrong(Object.fromEntries(rows));
		});
});

test('it is there again before a look at the whole vault has it down as missing, and goes again later', async () => {
	const files = KINDS.map((kind) => `Open/plan.${kind}`);
	const r = new TellingPc();
	try {
		await r.start();
		await r.fill(withTexts([...files, ...named('Kept', 30)]));
		const ids = await onServer(r.laptop);
		[r.quiet, r.pace] = [10_000, PACE];
		await r.opened();
		const { fs, engine } = r.pc;
		const list = fs.list.bind(fs);
		const saveAsListed = async (n: number, isLate: boolean) => {
			const isBack = () => files.forEach((path) => engine.fileChanged((fs.put(path, `${textOf(path)}saved for the ${n}th time\n`), path)));
			let saved: Promise<void> | undefined;
			fs.list = async () => {
				if (saved) return list();
				for (const path of files) {
					fs.files.set(`${path}~${n}`, fs.files.get(path)!);
					fs.files.delete(path);
				}
				const listed = await list();
				if (!isLate) isBack();
				saved = isLate ? Bun.sleep(30).then(isBack) : Promise.resolve();
				return listed;
			};
			await engine.syncNow();
			expect(saved).toBeDefined();
			await saved;
		};
		await saveAsListed(0, false);
		// (Others go meanwhile, so the wave goes on.)
		for (const path of named('Kept', 4)) {
			r.gone([path], 'another');
			await sleep(3_000);
		}
		await saveAsListed(1, true);
		await sleep(11_000);
		await engine.idle();
		await r.world.settle();
		const now = await onServer(r.laptop);
		expect(files.map((path) => [path, now[path], r.laptop.fs.text(path)])).toEqual(files.map((path) => [path, ids[path], `${textOf(path)}saved for the 1th time\n`]));
	} finally {
		await r.world.stop();
	}
});

test('it is away again as the ten seconds since it first went are over', async () => {
	const files = twelve.slice(6);
	const twice = (apart: number, away: number, keeps = false): Row => ({ between: [apart - away], away, told: 'deleted and made', files, saves: 2, keeps: keeps ? 'as one' : undefined });
	const often = (every: number, away: number): Row => ({ between: [every - away], away, told: 'deleted and made', files: twelve, saves: Math.ceil(26_000 / every) });
	await expectNothingWrong({
		'10.5 s apart, 3 s away': twice(10_500, 3_000),
		'10.5 s apart, 3 s away, and it keeps the one before': twice(10_500, 3_000, true),
		'9.9 s apart, 600 ms away': twice(9_900, 600),
		'8 s apart, 3 s away': twice(8_000, 3_000),
		'every second, 200 ms away': often(1_000, 200),
		'every two seconds, 400 ms away': often(2_000, 400),
		'every two seconds, 60 ms away': often(2_000, 60)
	});
});

test('two and three saves close together are the file it was', async () => {
	const near = [100, 300, 600, 1_000, 1_500];
	const rows = [2, 3].flatMap((saves) => [30, 250].flatMap((away) => near.map((ms): [string, Row] => [`${saves} saves, ${ms} ms between, ${away} ms away`, { between: [ms], away, told: 'deleted and made', files: twelve, saves }])));
	for (let i = 0; i < rows.length; i += 10) await expectNothingWrong(Object.fromEntries(rows.slice(i, i + 10)));
});

describe('and once it stays away, it goes, ten seconds after it last went', () => {
	for (const goesOn of [false, true])
		test(goesOn ? 'also while the program goes on with eleven others' : 'when nothing else happens', async () => {
			const r = new TellingPc();
			try {
				await r.start();
				await r.fill(withTexts([...twelve, ...named('Kept', 30)]));
				[r.quiet, r.pace] = [10_000, PACE];
				await r.opened();
				const save = async (path: string) => {
					r.gone([path], 'another');
					await sleep(60);
					r.make(path, `${textOf(path)}saved\n`);
				};
				const [last, ...others] = twelve;
				let isOver = false;
				const program = Promise.all(
					others.map(async (path, i) => {
						for (await sleep(i * 90); goesOn && !isOver; await sleep(940)) await save(path);
					})
				);
				for (let i = 0; i < 8; i++) {
					await save(last);
					await sleep(1_000);
				}
				r.gone([last], 'another');
				const since = performance.now();
				const after = () => (performance.now() - since) * PACE;
				while (r.laptop.fs.files.has(last) && after() < 60_000) await sleep(50);
				isOver = true;
				const took = after();
				await program;
				expect(took).toBeGreaterThan(9_900);
				// (With others that go on, it waits for the end of the wave that it's in, at most.)
				expect(took).toBeLessThan((goesOn ? 25_000 : 11_500) + 1_000 * PACE);
				await sleep(11_000);
				await r.pc.engine.idle();
				await r.world.settle();
				expect([Object.keys(await onServer(r.laptop)).filter((path) => twelve.includes(path)).sort(), r.asked, r.state]).toEqual([[...others].sort(), [], 'idle']);
			} finally {
				await r.world.stop();
			}
		});
});

describe('a file that went to another name just as the log was read', () => {
	const files = ['Work/a.md', 'Work/b.csv'];
	const other = (path: string) => path.replace('/', '/new ');
	type Pc = TellingPc & { ids: Record<string, string> };
	const edit = async ({ laptop }: Pc) => files.forEach((path) => laptop.engine.fileChanged((laptop.fs.put(path, `${textOf(path)}theirs\n`), path)));

	/** What the log tells of, what happens to the file after that, and what is to be: where it is then, with which text, on both devices. */
	const cases: Record<string, { reads(r: Pc, basia: TestDevice): Promise<unknown>; then?(r: Pc): unknown; at: (path: string) => string; text: string | null }> = {
		'is there for good, when that was only its own save': { reads: async (r) => files.forEach((path) => r.make(path, `${textOf(path)}mine\n`)), at: other, text: 'mine\n' },
		'is there for good, with what others wrote into it': { reads: edit, at: other, text: 'theirs\n' },
		'is there for good, also when Obsidian ends before that is sure': { reads: edit, then: (r) => r.killed(), at: other, text: 'theirs\n' },
		'comes back with what others wrote into it, when it is deleted there': {
			reads: edit,
			then: ({ pc }) => files.forEach((path) => pc.engine.fileDeleted((pc.fs.files.delete(other(path)), other(path)))),
			at: (path) => path,
			text: 'theirs\n'
		},
		'is the file it was, when it gets its name again': { reads: edit, then: (r) => r.moves(files.map((path) => [other(path), path])), at: (path) => path, text: 'theirs\n' },
		'goes from this device, and to nobody, when it is for somebody else only': {
			reads: (r, basia) => Promise.all(files.map((path) => basia.engine.api.setPathSetting('file', r.ids[path], 'hidden'))),
			at: (path) => path,
			text: null
		}
	};
	for (const [name, { reads, then, at, text }] of Object.entries(cases))
		test(name, async () => {
			const run = async (told: 'nothing' | Told) => {
				const r = Object.assign(new TellingPc(), { ids: {} }) as Pc;
				try {
					await r.start();
					r.quiet = 1_500;
					const basia = await r.world.join(await r.laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
					await online(basia);
					await r.fill(withTexts(named('Kept', 20)));
					for (const path of files) basia.fs.put(path, textOf(path));
					await r.world.settle();
					await r.opened();
					r.ids = await onServer(basia, 'Work/');
					let isMet = false;
					const goes = () => {
						if (!isMet) r.moves(files.map((path) => [path, other(path)]), told === 'deleted and made' ? 'deleted' : null);
						isMet = true;
					};
					const read = asRead(r.pc);
					for (const path of files) read.set(r.ids[path], goes);
					await reads(r, basia);
					for (let waited = 0; !isMet && waited < 20_000; waited += 5) await Bun.sleep(5);
					await Bun.sleep(300);
					if (told === 'late') for (const path of files) for (const tell of [() => r.pc.engine.fileDeleted(path), () => r.pc.engine.fileCreated(other(path), 9)]) tell();
					await then?.(r);

					const on = ({ fs }: TestDevice) => Object.fromEntries([...fs.files.keys()].filter((path) => path.startsWith('Work/')).sort().map((path) => [path, fs.text(path)]));
					const isNow = async () => ({ isMet, ids: await onServer(basia, 'Work/'), pc: on(r.pc), basia: on(basia), asked: r.asked, state: r.state, waits: (await r.pc.store.get<unknown[]>('retry-remote')) ?? [] });
					const texts = (what: string | null) => Object.fromEntries(files.map((path) => [at(path), `${textOf(path)}${what ?? ''}`]));
					const expected = { isMet: true, ids: Object.fromEntries(files.map((path) => [at(path), r.ids[path]])), pc: text === null ? {} : texts(text), basia: texts(text), asked: [], state: 'idle' as const, waits: [] };
					// (By itself: nothing is asked to look here.)
					for (const until = performance.now() + 40_000; performance.now() < until && !Bun.deepEquals(await isNow(), expected); ) await Bun.sleep(50);
					const byItself = await isNow();
					await r.waited();
					return [
						[byItself, expected],
						[await isNow(), expected]
					];
				} finally {
					await r.world.stop();
				}
			};
			for (const [now, expected] of (await Promise.all((['nothing', 'deleted and made', 'late'] as const).map(run))).flat()) expect(now).toEqual(expected);
		});
});
