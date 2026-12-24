import { expect, test } from 'bun:test';
import type { CommitOp, CommitResult, Principal } from '@oxidian/protocol';
import { VERSION_KEEP_MS } from '../src/core/clean-up';
import type { BlobVersion } from '../src/core/files';
import { callCore } from '../src/core/rpc';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/**
 * Of the versions that an agent writes of a file one after another, one about every ten minutes is kept (`Files.oneOfMany`). Everything
 * else of a file's history stays for as long as it did.
 */

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A vault of Ada's, with Basia in it and two agents of Ada's: `one`, on two machines, and `two`. On a larger plan than the free one. */
function vault() {
	const sql = bunSql();
	const v = { now: 1_800_000_000_000, sql, core: null as unknown as VaultCore };
	v.core = new VaultCore(sql, { conns: () => [], now: () => v.now });
	sql.run('INSERT INTO meter (hour, requests, messages, writes) VALUES (?, 0, 0, 400000)', (Math.floor(v.now / DAY) - 1) * DAY);
	const as = ({ personId, deviceId }: { personId: string; deviceId: string }): Principal => ({ vault: 'v', person: personId, device: deviceId });
	const ada = as(v.core.setup('Ada', 'Laptop', 'A', 'v'));
	const basia = as(v.core.claim(v.core.invite(ada, 'person'), 'Basia', 'Basia', 'B'));
	/** An access, and its machines. */
	const agent = (name: string, machines: number): Principal[] => {
		const { agentId } = v.core.agentCreate(ada, { name, folders: [{ path: 'Site', level: 'edit' }], includePrivate: false, hidden: [], hiddenExact: false, days: 90 }, name);
		return Array.from({ length: machines }, (_, n) => {
			const { person, device } = v.core.agentSignIn(agentId, name, { name: `cloud ${n}` });
			return { vault: 'v', person, device };
		});
	};
	const [one, oneElsewhere] = agent('one', 2);
	const [two] = agent('two', 1);
	expect(one.device).not.toBe(oneElsewhere.device);
	return { v, who: { ada, basia, one, oneElsewhere, two } };
}
type Who = keyof ReturnType<typeof vault>['who'];

/** One file, and all that was ever done to it. */
class File {
	private readonly made = vault();
	readonly v = this.made.v;
	private id = '';
	private version = 0;
	private path = 'Site/data.bin';
	/** Every version it had, in order: what it held, whose it is, when, and whether something else was done to the file before the next. */
	readonly all: { text: string; by: Who; at: number; then?: 'something else' }[] = [];

	private act(by: Who, op: CommitOp): boolean {
		const reply = callCore(this.v.core, 'commit', [this.made.who[by], [op]]);
		if (!reply.ok) throw new Error(reply.code);
		const [result] = reply.value as CommitResult[];
		if (result.ok) [this.id, this.version] = [result.fileId, result.version];
		return result.ok;
	}
	save(by: Who, text = `${by} ${this.all.length}`): void {
		callCore(this.v.core, 'chunkPresent', [this.made.who[by], text, text.length]);
		const had = this.id ? { fileId: this.id, base: this.version } : { base: null };
		expect(this.act(by, { op: 'put', path: this.path, ...had, hash: text, size: text.length, mtime: 1, chunks: [{ hash: text, size: text.length }] } as CommitOp)).toBe(true);
		this.all.push({ text, by, at: this.v.now });
	}
	/** So many saves by one, this far apart. */
	many(by: Who, times: number, apart: number): void {
		for (let i = 0; i < times; i++) {
			this.save(by);
			this.v.now += apart;
		}
	}
	move(by: Who): void {
		const to = `Site/data ${this.v.now}.bin`;
		expect(this.act(by, { op: 'rename', fileId: this.id, base: this.version, to })).toBe(true);
		this.path = to;
		this.all.at(-1)!.then = 'something else';
	}
	remove(by: Who): void {
		expect(this.act(by, { op: 'delete', fileId: this.id, base: this.version })).toBe(true);
	}
	history(): BlobVersion[] {
		return this.v.core.versions(this.made.who.ada, this.id).versions;
	}
	/** What the history still has, oldest first, once the clean-ups of so many days are over. */
	after(days: number): string[] {
		for (let day = 0; day < days; day++) {
			this.v.now += DAY + MINUTE;
			this.v.core.tick();
			while (this.v.core.gcDue()) {
				this.v.core.chunksDeleted(this.v.core.collectGarbage());
				if (this.v.core.cleanUp.underWay()) this.v.now += 2 * SECOND;
			}
		}
		return this.history().map(({ hash }) => hash).reverse();
	}
	canRead(by: Who, text: string): boolean {
		return this.v.core.canReadChunk(this.made.who[by], text);
	}
	chunks(): number {
		return this.v.sql.all('SELECT 1 FROM chunks').length;
	}
	deleted() {
		return this.v.core.deletedFiles(this.made.who.ada);
	}
}

/** What the rule keeps, said in the plainest way: of all versions, those that aren't one of many. */
function kept(all: File['all']): string[] {
	const stay: typeof all = [];
	for (const [i, version] of all.entries()) {
		const next = all[i + 1];
		const before = stay.at(-1);
		const ofAgent = version.by !== 'ada' && version.by !== 'basia';
		const ofMany = ofAgent && next?.by === version.by && !version.then && before?.by === version.by && next.at - before.at < 10 * MINUTE;
		if (!ofMany) stay.push(version);
	}
	return stay.map(({ text }) => text);
}

test('an agent that rewrites a file all day leaves one version about every ten minutes, and what they held is gone from storage', () => {
	const file = new File();
	file.save('ada');
	file.v.now += MINUTE;
	file.many('one', 8 * 360, 10 * SECOND);
	expect(file.history()).toHaveLength(1 + 8 * 360);
	const stay = file.after(3);
	expect(stay).toEqual(kept(file.all));
	expect(stay.length).toBeGreaterThan(45);
	expect(stay.length).toBeLessThan(55);
	expect(file.chunks()).toBe(stay.length);
	// Ada's own, the first of the agent's and the newest.
	expect([stay[0], stay[1], stay.at(-1)]).toEqual(['ada 0', 'one 1', 'one 2880']);
	// Wherever something went wrong in that day, there is one from less than ten minutes and a save before.
	const times = file.all.filter(({ text }) => stay.includes(text)).map(({ at }) => at);
	for (const [i, at] of times.slice(1).entries()) expect(at - times[i]).toBeLessThanOrEqual(10 * MINUTE + 10 * SECOND);
	// They stay for thirty days.
	expect(file.after(24)).toEqual(stay);
	expect(file.after(4)).toEqual([stay.at(-1)!]);
});

test("a person's versions all stay, and so does the last one before anybody else's change, whoever's and whatever it is", () => {
	const file = new File();
	const apart = 5 * SECOND;
	file.many('one', 20, apart);
	file.many('ada', 20, apart);
	file.many('one', 20, apart);
	file.many('two', 20, apart);
	file.many('one', 20, apart);
	file.many('basia', 5, apart);
	file.many('two', 20, apart);
	file.move('ada');
	file.many('two', 20, apart);
	file.move('two');
	file.many('two', 20, apart);
	const last = file.all.length - 1;
	const stay = file.after(3);
	expect(stay).toEqual(kept(file.all));
	const has = (n: number) => stay.includes(file.all[n].text);
	for (let n = 20; n < 40; n++) expect(has(n)).toBe(true);
	for (let n = 100; n < 105; n++) expect(has(n)).toBe(true);
	// The last before Ada, the other agent, the first one again, Basia, each move, and the newest.
	for (const n of [19, 59, 79, 99, 124, 144, last]) expect([n, has(n)]).toEqual([n, true]);
	expect(stay.length).toBeLessThan(45);
});

test('whoever saves in whatever order and however fast: what goes is what the rule says, and nothing else', () => {
	for (let seed = 1; seed <= 30; seed++) {
		let s = seed;
		const pick = (below: number) => ((s = (s * 1664525 + 1013904223) >>> 0), Math.floor((s / 2 ** 32) * below));
		const file = new File();
		file.save('ada');
		// (New files are held from everybody else for a moment.)
		file.v.now += 2 * MINUTE;
		for (let i = 0; i < 25; i++) {
			const what = pick(12);
			if (what === 0) file.move((['ada', 'basia', 'one', 'two'] as const)[pick(4)]);
			else file.many((['ada', 'basia', 'one', 'one', 'one', 'oneElsewhere', 'two'] as const)[pick(7)], 1 + pick(what > 8 ? 30 : 4), [1, 20, 130, 900][pick(4)] * SECOND);
		}
		expect([seed, file.after(3)]).toEqual([seed, kept(file.all)]);
	}
});

test('a finished file that stood for days is still there when the same agent writes over it', () => {
	const file = new File();
	file.save('one', 'half of the report');
	file.v.now += 3 * MINUTE;
	file.save('one', 'the finished report');
	file.v.now += 3 * DAY;
	file.save('one', 'empty by mistake');
	expect(file.after(2)).toEqual(['half of the report', 'the finished report', 'empty by mistake']);
});

test('the last version of every working day is there the next morning, at whatever minute the day ended', () => {
	const file = new File();
	const ends: string[] = [];
	for (let day = 0; day < 5; day++) {
		file.many('one', 165, 20 * SECOND);
		ends.push(file.all.at(-1)!.text);
		file.v.now += DAY - 55 * MINUTE;
	}
	const stay = file.after(3);
	expect(ends.filter((text) => !stay.includes(text))).toEqual([]);
	expect(stay.length).toBeLessThan(5 * 9);
});

test('of any moment the history has what the file held, or what it held less than ten minutes before', () => {
	for (let seed = 1; seed <= 15; seed++) {
		let s = seed;
		const pick = (below: number) => ((s = (s * 1664525 + 1013904223) >>> 0), Math.floor((s / 2 ** 32) * below));
		const file = new File();
		const start = file.v.now;
		while (file.v.now - start < 12 * DAY) {
			for (let i = 1 + pick(12); i > 0; i--) file.many('one', 1, [5 * SECOND, 40 * SECOND, 3 * MINUTE, 7 * MINUTE][pick(4)]);
			file.v.now += [15 * MINUTE, 3 * HOUR, 2 * DAY][pick(3)];
		}
		file.save('one');
		const stay = new Set(file.after(3));
		const gone = file.all.flatMap(({ text }, i) => {
			if (stay.has(text)) return [];
			// The last moment at which the file held it.
			const until = file.all[i + 1].at;
			return file.all.slice(0, i).some((other) => stay.has(other.text) && until - other.at <= 10 * MINUTE) ? [] : [text];
		});
		expect([seed, gone]).toEqual([seed, []]);
	}
});

test('what one machine of an access saved last stays when another machine of it writes over it', () => {
	const file = new File();
	file.save('one', 'the first chat, begun');
	file.v.now += 4 * MINUTE;
	file.save('one', 'the first chat, finished');
	file.v.now += 3 * MINUTE;
	file.save('oneElsewhere', 'the second chat, over it');
	expect(file.after(2)).toEqual(['the first chat, begun', 'the first chat, finished', 'the second chat, over it']);
});

test('a version from before the machine was written down stays', () => {
	const file = new File();
	file.many('one', 3, 10 * SECOND);
	file.v.sql.run('UPDATE blob_versions SET device = NULL');
	file.many('one', 3, 10 * SECOND);
	expect(file.after(2)).toEqual(['one 0', 'one 2', 'one 3', 'one 5']);
});

test('one of many can still be fetched and restored for an hour, and the history says until when it is there', () => {
	const file = new File();
	file.many('one', 10, 10 * SECOND);
	const { v } = file;
	const line = file.history().find(({ hash }) => hash === 'one 5')!;
	expect(line.replaced! + VERSION_KEEP_MS - v.now).toBeGreaterThan(50 * MINUTE);
	expect(line.replaced! + VERSION_KEEP_MS - v.now).toBeLessThan(HOUR);
	v.now += 50 * MINUTE;
	v.core.cleanUp.begin();
	v.core.cleanUp.round(true);
	expect(file.canRead('ada', 'one 5')).toBe(true);
	v.now += 11 * MINUTE;
	v.core.cleanUp.begin();
	v.core.cleanUp.round(true);
	expect(file.canRead('ada', 'one 5')).toBe(false);
	expect(file.canRead('ada', 'one 9')).toBe(true);
	expect(file.canRead('ada', 'one 0')).toBe(true);
});

test('content that one of many held and another file or an earlier version still has stays', () => {
	const file = new File();
	file.save('ada', 'the same');
	file.v.now += 2 * MINUTE;
	file.many('one', 3, 10 * SECOND);
	file.save('one', 'the same');
	file.many('one', 3, 10 * SECOND);
	expect(file.after(4)).toContain('the same');
	expect(file.canRead('ada', 'the same')).toBe(true);
});

test('a file that an agent rewrote and somebody deleted can be brought back as it was', () => {
	const file = new File();
	file.many('one', 50, 10 * SECOND);
	file.remove('ada');
	expect(file.after(20).at(-1)).toBe('one 49');
	expect(file.deleted().map(({ path, size }) => [path, size])).toEqual([['Site/data.bin', 'one 49'.length]]);
	expect(file.canRead('ada', 'one 49')).toBe(true);
	file.after(12);
	expect(file.deleted()).toEqual([]);
});
