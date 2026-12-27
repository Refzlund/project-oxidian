import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * A phone's report on its reminders between this version and the one before it named calendars, by that version's own code
 * out of the repository's history. Where the history isn't there (a shallow checkout), there is nothing to run.
 */
const BEFORE = '719d4d33c7';
const ROOT = resolve(import.meta.dir, '../..');
const there = Bun.spawnSync(['git', 'cat-file', '-e', `${BEFORE}^{commit}`], { cwd: ROOT, stderr: 'ignore' }).exitCode === 0;

// The server itself has no use for it.
const v = await import(Bun.resolveSync('valibot', join(ROOT, 'packages/protocol')));

const birthdays = { base: 'People/Family.base', view: 'Birthdays' };
const HOUR = 3_600_000;
let old = '';

/** That version's server, packages and plugin code in a folder of its own, with the installed libraries and its own packages. */
beforeAll(() => {
	if (!there) return;
	old = mkdtempSync(join(tmpdir(), 'before-'));
	const tar = Bun.spawnSync(['git', 'archive', '--format=tar', BEFORE, 'server/src', 'packages', 'plugin/src/features/calendar'], { cwd: ROOT, maxBuffer: 1 << 28 });
	expect(tar.exitCode).toBe(0);
	expect(Bun.spawnSync(['tar', '-xf', '-', '-C', old], { stdin: tar.stdout }).exitCode).toBe(0);
	const link = (from: string, to: string) => {
		try {
			symlinkSync(realpathSync(from), to, 'junction');
		} catch (error) {
			// Another package brought the same library.
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
		}
	};
	mkdirSync(join(old, 'node_modules/@oxidian'), { recursive: true });
	const packages = readdirSync(join(old, 'packages'));
	for (const name of packages) link(join(old, 'packages', name), join(old, 'node_modules/@oxidian', name));
	for (const from of ['server', ...packages.map((name) => `packages/${name}`)]) {
		const libraries = join(ROOT, from, 'node_modules');
		if (!existsSync(libraries)) continue;
		for (const entry of readdirSync(libraries)) {
			if (entry.startsWith('.') || entry === '@oxidian') continue;
			for (const name of entry.startsWith('@') ? readdirSync(join(libraries, entry)).map((one) => `${entry}/${one}`) : [entry]) {
				mkdirSync(join(old, 'node_modules', name, '..'), { recursive: true });
				link(join(libraries, name), join(old, 'node_modules', name));
			}
		}
	}
}, 60_000);
afterAll(() => {
	if (old) rmSync(old, { recursive: true, force: true });
});

/** A vault of one person with a phone, by the server code under `root`. */
async function vault(root: string) {
	const [{ VaultCore }, { bunSql }, { ReminderStatusRequest }] = await Promise.all([import(join(root, 'server/src/core/vault.ts')), import(join(root, 'server/src/local/bun-sql.ts')), import(join(root, 'packages/protocol/src/schemas.ts'))]);
	const core = new VaultCore(bunSql(), { conns: () => [], now: () => 1_800_000_000_000 });
	const admin = core.setup('Anna', 'Laptop', 'AAAA');
	const anna = { vault: 'v', person: admin.personId, device: admin.deviceId };
	const phone = { ...anna, device: core.claim(core.invite(anna, 'widget'), '', "Anna's phone", 'BBBB').deviceId };
	return {
		/** Reports as the router does, and answers what Obsidian then hears. */
		say: (report: unknown) => {
			const said = v.parse(ReminderStatusRequest, report) as { on: boolean; plannedUntil: number | null; ruleViews?: unknown; fetchedAgo?: number | null };
			core.reportReminders(phone, said.on, said.plannedUntil, said.ruleViews, said.fetchedAgo);
			return core.reminderStatus(anna);
		}
	};
}

describe.skipIf(!there)('a report between versions', () => {
	const now = 1_800_000_000_000;
	const report = { on: true, plannedUntil: now + 24 * HOUR, ruleViews: [birthdays], fetchedAgo: 5000 };
	const ordinary = { at: now + HOUR };
	const byRule = { at: now + HOUR, ruleViews: [birthdays] };

	test('a new phone at an older server: taken, and Obsidian rings what rules give', async () => {
		const answer = (await vault(old)).say(report);
		expect(answer).toEqual({ phones: [{ deviceId: expect.any(String), name: "Anna's phone", on: true, plannedUntil: report.plannedUntil, at: now }] });
		const { phoneWillRing } = await import(join(ROOT, 'plugin/src/features/calendar/reminders/schedule.ts'));
		expect([phoneWillRing(answer.phones, ordinary, now), phoneWillRing(answer.phones, byRule, now)]).toEqual([true, false]);
	});

	test('an older Obsidian at a new server: the answer still reads, and keeps it quiet only for what every phone rings', async () => {
		const answer = (await vault(ROOT)).say(report);
		expect(answer.phones[0]).toMatchObject({ at: now - 5000, ruleViews: [birthdays] });
		const [answers, schedule] = await Promise.all([import(join(old, 'packages/protocol/src/answers.ts')), import(join(old, 'plugin/src/features/calendar/reminders/schedule.ts'))]);
		const { phones } = v.parse(answers.ReminderStatusAnswerSchema, JSON.parse(JSON.stringify(answer))) as { phones: unknown[] };
		const rings = (more: object) => schedule.ringsHere({ reminder: { key: 'k', path: 'People/Bo.md', title: 'Bo', body: '', ...more }, snoozed: false }, phones, now);
		// It asks nothing about calendars: what a rule gives, it rings.
		expect([rings(ordinary), rings({ at: now + 25 * HOUR }), rings({ ...ordinary, fromRule: true })]).toEqual([false, true, true]);
	});

	test("an older phone at a new server: its calendars count, for what changed five minutes before or earlier", async () => {
		const { fetchedAgo: _, ...older } = report;
		const { ruleViews, ...oldest } = older;
		const said = { deviceId: expect.any(String), name: "Anna's phone", on: true, plannedUntil: report.plannedUntil, at: now - 300_000 };
		expect((await vault(ROOT)).say(older).phones[0]).toEqual({ ...said, ruleViews });
		expect((await vault(ROOT)).say(oldest).phones[0]).toEqual(said);
	});
});
