import { expect, test } from 'bun:test';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/** A phone's reports on its reminders, held against when notes changed at the server: Obsidian keeps quiet only for what is older. */
const birthdays = [{ base: 'People/Family.base', view: 'Birthdays' }];

function vault() {
	const clock = { now: 1_800_000_000_000 };
	const core = new VaultCore(bunSql(), { conns: () => [], now: () => clock.now, noteLogMs: 30_000 });
	const admin = core.setup('Anna', 'Laptop', 'AAAA');
	const anna = { vault: 'v', person: admin.personId, device: admin.deviceId };
	const { deviceId } = core.claim(core.invite(anna, 'widget'), '', "Anna's phone", 'BBBB');
	const phone = { ...anna, device: deviceId };
	return {
		core,
		phone,
		/** Lets some seconds go by; returns the time then. */
		after: (seconds: number) => {
			clock.now += seconds * 1000;
			core.tick();
			return clock.now;
		},
		save: (path: string) => expect(core.commit(anna, [{ op: 'note', path, update: 'AAA=', mtime: 1 }], [], null, false, true)[0]).toMatchObject({ ok: true }),
		changed: (path: string) => core.filesAt(anna, [path]).files[path]!.changed!,
		report: () => core.reminderStatus(anna).phones[0]
	};
}

test('a note that changes while the phone still fetches and plans is newer than its report, one from before is older', () => {
	const { core, phone, after, save, changed, report } = vault();
	save('People/Ada.md');
	const began = after(60);
	after(2);
	save('People/Bo.md');
	after(3);
	core.reportReminders(phone, true, 5, birthdays, 5000);
	expect(report()).toMatchObject({ at: began, ruleViews: birthdays });
	expect(changed('People/Ada.md')).toBeLessThan(report().at);
	expect(changed('People/Bo.md')).toBeGreaterThan(report().at);

	// The next one, which has it.
	after(10);
	core.reportReminders(phone, true, 5, birthdays, 1500.5);
	expect(changed('People/Bo.md')).toBeLessThan(report().at);
	expect(report().at).toBeInteger();
});

test("a report of an app that doesn't say how old it is counts as five minutes old", () => {
	const { core, phone, after, save, changed, report } = vault();
	save('People/Ada.md');
	after(60);
	save('People/Bo.md');
	const now = after(299);
	core.reportReminders(phone, true, 5, birthdays);
	expect(report()).toMatchObject({ on: true, plannedUntil: 5, at: now - 300_000, ruleViews: birthdays });
	// So Obsidian keeps quiet for what is older, as before, and rings what may have changed while the phone fetched.
	expect(changed('People/Ada.md')).toBeLessThan(report().at);
	expect(changed('People/Bo.md')).toBeGreaterThan(report().at);
});

test('a report whose age makes no sense counts for what a phone always rings, and names no calendars', () => {
	const { core, phone, after, report } = vault();
	core.reportReminders(phone, true, 5, birthdays, 0);
	expect(report()).toMatchObject({ ruleViews: birthdays });
	const now = after(60);
	core.reportReminders(phone, true, 5, birthdays, null);
	expect(report()).toMatchObject({ on: true, plannedUntil: 5, at: now });
	expect(report()).not.toHaveProperty('ruleViews');
});
