import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { ServerMessage, SubscriptionItem } from '@oxidian/protocol';
import { AgentApi } from '@oxidian/sync-client';
import { commitAs, fileAt, joinAgent, makeAgent, renameOp } from './agent-harness';
import { online, sentText, until, World, type TestDevice } from './harness';

/**
 * Subscriptions: "the notes in Calendar with a Start Date", answered at once and kept up to date on every change,
 * from any device, live edits included. A widget device with no socket is woken through the push relay and
 * fetches the answer; a device with a socket gets the changes on it. Nobody's answer includes what they can't see.
 */
let world: World;
let laptop: TestDevice;
let widget: TestDevice;
let basia: TestDevice;

const CALENDAR = { id: 'cal', filter: 'file.inFolder("Calendar") && note["Start Date"]', props: ['Start Date', 'title'], sort: { prop: 'Start Date' } };
const note = (date: string, title = 'x', extra = '') => `---\nStart Date: ${date}\ntitle: ${title}\n${extra}---\nbody\n`;
const paths = (items: SubscriptionItem[]) => items.map((i) => i.path);
/**
 * Where the server's clock starts: Sunday 13 December 2026, noon UTC, the day the `today()` test first failed. It
 * ran on the real date, so a fixture's date (Basia's lunch on the 14th) became "tomorrow" and joined its answer.
 * The `today()` test must also pass with any other start; its filter matches only its own two notes.
 */
const START = Date.UTC(2026, 11, 13, 12);

beforeAll(async () => {
	world = new World(undefined, false, { startAt: START });
	laptop = await world.setup('Arthur');
	await online(laptop);
	// The widget app: one of Arthur's devices, using HTTP only, with a push token.
	widget = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Widget');
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	laptop.fs.put('Calendar/dentist.md', note('2026-12-12', 'Dentist'));
	laptop.fs.put('Calendar/party.md', note('2026-12-10', 'Party'));
	laptop.fs.put('Calendar/undated.md', '---\ntitle: someday\n---\n');
	laptop.fs.put('Notes/elsewhere.md', note('2026-12-01'));
	await world.settle();
	await widget.engine.api.setPushToken('fcm-token-1');
});
afterAll(() => world.stop());

const wakes = () => world.server.pushes.filter((p) => p.device === widget.info.deviceId).length;

test('the first answer: matching notes, sorted, with the asked properties', async () => {
	const a = await widget.engine.api.subscribe(CALENDAR);
	expect(paths(a.items)).toEqual(['Calendar/party.md', 'Calendar/dentist.md']);
	expect(a.items[0].props).toEqual({ 'Start Date': '2026-12-10', title: 'Party' });
	expect(a.version).toBe(1);
});

test('an edit on another device wakes the widget, and the fetched answer has it', async () => {
	const before = wakes();
	laptop.fs.put('Calendar/dentist.md', note('2026-12-09', 'Dentist'));
	await laptop.engine.syncNow();
	expect(wakes()).toBe(before + 1);
	expect(world.server.pushes.at(-1)).toEqual({ device: widget.info.deviceId, token: 'fcm-token-1' });
	const a = await widget.engine.api.subscription('cal');
	expect(paths(a.items)).toEqual(['Calendar/dentist.md', 'Calendar/party.md']);
	expect(a.version).toBe(2);
});

test('a live edit in an open note updates it too; an edit that changes nothing it sends wakes nobody', async () => {
	const live = (await laptop.engine.openNote('Calendar/party.md'))!;
	await until(() => (laptop.engine as unknown as { notes: { isLive(id: string): boolean } }).notes.isLive(live.fileId));
	const before = wakes();
	live.text.insert(live.text.length, 'just the body\n');
	await Bun.sleep(150);
	expect(wakes()).toBe(before);
	const text = live.text.toString();
	live.text.delete(0, text.length);
	live.text.insert(0, note('2026-12-20', 'Party!').replace('body\n', 'body\njust the body\n'));
	// Within 15 seconds of the last wake: this one is sent when the gap ends.
	await Bun.sleep(150);
	expect(wakes()).toBe(before);
	world.server.advance(16_000);
	await until(() => wakes() > before);
	const a = await widget.engine.api.subscription('cal');
	expect(a.items.find((i) => i.path === 'Calendar/party.md')!.props).toEqual({ 'Start Date': '2026-12-20', title: 'Party!' });
	live.close();
	await world.settle();
});

test('moved out, deleted, or a new match: removed and added', async () => {
	laptop.fs.files.delete('Calendar/dentist.md');
	laptop.fs.put('Calendar/new.md', note('2026-12-11', 'New'));
	await world.settle();
	const a = await widget.engine.api.subscription('cal');
	expect(paths(a.items)).toEqual(['Calendar/new.md', 'Calendar/party.md']);
});

test("Basia's private note never appears in Arthur's answer; her new shared one does, after the hold", async () => {
	basia.fs.put('Calendar/basia-private.md', note('2026-12-13', 'secret plans', 'Private: true\n'));
	basia.fs.put('Calendar/basia-shared.md', note('2026-12-14', 'Basia lunch'));
	await basia.engine.syncNow();
	expect(paths((await widget.engine.api.subscription('cal')).items)).not.toContain('Calendar/basia-shared.md');
	await world.settle();
	const a = await widget.engine.api.subscription('cal');
	expect(paths(a.items)).toContain('Calendar/basia-shared.md');
	expect(paths(a.items)).not.toContain('Calendar/basia-private.md');
	expect(sentText(world, widget)).not.toContain('secret plans');
});

test('a device with a socket gets the changes on it; sorted and limited answers move the next one up', async () => {
	const got: Extract<ServerMessage, { t: 'sub' | 'sub-answer' }>[] = [];
	laptop.engine.on('subscription', (m) => got.push(m));
	laptop.engine.subscribe({ ...CALENDAR, id: 'next2', limit: 2 });
	await until(() => got.some((m) => m.t === 'sub-answer'));
	const first = got.find((m) => m.t === 'sub-answer')!;
	expect(first.t === 'sub-answer' && paths(first.items)).toEqual(['Calendar/new.md', 'Calendar/basia-shared.md']);

	laptop.fs.files.delete('Calendar/new.md');
	await world.settle();
	await until(() => got.some((m) => m.t === 'sub' && m.id === 'next2'));
	const change = got.find((m) => m.t === 'sub' && m.id === 'next2')!;
	expect(change.t === 'sub' && change.removed.length).toBe(1);
	expect(change.t === 'sub' && paths(change.added)).toEqual(['Calendar/party.md']);
	// A connected device isn't pushed.
	expect(world.server.pushes.some((p) => p.device === laptop.info.deviceId)).toBe(false);
});

test('filters with today() are checked again at midnight', async () => {
	// The server's clock (earlier tests moved it on).
	const start = (world.server.core(world.vault) as unknown as { now(): number }).now();
	// In UTC, as the server works out today() for a subscription with no zone. (A local date agreed only because
	// `bun test` runs in UTC; under another zone it would be a day off for part of each day.)
	const today = new Date(start).toISOString().slice(0, 10);
	const tomorrow = new Date(start + 86_400_000).toISOString().slice(0, 10);
	laptop.fs.put('Calendar/today.md', note(today, 'Today'));
	laptop.fs.put('Calendar/tomorrow.md', note(tomorrow, 'Tomorrow'));
	await world.settle(2, false);
	const a = await widget.engine.api.subscribe({ id: 'upcoming', filter: 'file.inFolder("Calendar") && note["Start Date"] == today() && (note.title == "Today" || note.title == "Tomorrow")', props: ['title'] });
	expect(paths(a.items)).toEqual(['Calendar/today.md']);
	world.server.advance(86_400_000);
	const b = await widget.engine.api.subscription('upcoming');
	expect(paths(b.items)).toEqual(['Calendar/tomorrow.md']);
});

test('typing in a note the widget shows wakes it once, then once more when the gap ends, not per keystroke', async () => {
	// Twice: the first sends any wake an earlier test left waiting (which starts a gap of its own), the second ends
	// that gap, so the first keystroke below wakes the widget at once.
	world.server.advance(60_000);
	world.server.advance(60_000);
	const live = (await laptop.engine.openNote('Calendar/party.md'))!;
	await until(() => (laptop.engine as unknown as { notes: { isLive(id: string): boolean } }).notes.isLive(live.fileId));
	const before = wakes();
	for (const ch of 'Lunch at 12') {
		const text = live.text.toString();
		const at = text.indexOf('title: ') + 'title: '.length;
		const end = text.indexOf('\n', at);
		live.text.delete(at, end - at);
		live.text.insert(at, `Party ${ch}`);
		await Bun.sleep(15);
	}
	await Bun.sleep(200);
	expect(wakes()).toBe(before + 1);
	world.server.advance(16_000);
	await Bun.sleep(50);
	expect(wakes()).toBe(before + 2);
	world.server.advance(16_000);
	await Bun.sleep(50);
	expect(wakes()).toBe(before + 2);
	live.close();
	await world.settle();
});

test('a named time zone: today() and midnight follow it, daylight saving included', async () => {
	const { midnightAfter, zoneOffsetAt } = await import('../src/core/subscriptions');
	// Copenhagen: UTC+1 in winter, UTC+2 in summer.
	expect(zoneOffsetAt('Europe/Copenhagen', Date.UTC(2026, 0, 15, 12))).toBe(60);
	expect(zoneOffsetAt('Europe/Copenhagen', Date.UTC(2026, 6, 15, 12))).toBe(120);
	expect(zoneOffsetAt('Not/AZone', 0)).toBeNull();
	// The night the clocks go forward (29 March 2026): midnight is 23:00 UTC the day before.
	expect(new Date(midnightAfter(Date.UTC(2026, 2, 28, 12), { id: 'x', filter: 'x', zone: 'Europe/Copenhagen' })).toISOString()).toBe('2026-03-28T23:00:00.000Z');
	expect(new Date(midnightAfter(Date.UTC(2026, 2, 29, 12), { id: 'x', filter: 'x', zone: 'Europe/Copenhagen' })).toISOString()).toBe('2026-03-29T22:00:00.000Z');
	const bad = await widget.engine.api.subscribe({ id: 'tz', filter: 'file.inFolder("Calendar")', zone: 'Not/AZone' }).catch((e) => e);
	expect(bad.code).toBe('bad-request');
});

test('small notes can come with their text; bad filters are refused with the reason', async () => {
	laptop.fs.put('Lists/shopping.md', '- [ ] milk\n- [x] eggs\n');
	await world.settle(1);
	const a = await widget.engine.api.subscribe({ id: 'shop', filter: 'file.inFolder("Lists")', text: true });
	expect(a.items[0].text).toBe('- [ ] milk\n- [x] eggs\n');
	const bad = await widget.engine.api.subscribe({ id: 'bad', filter: 'file.inFolder(' }).catch((e) => e);
	expect(bad.code).toBe('bad-request');
	await widget.engine.api.unsubscribe('shop');
	expect((await widget.engine.api.subscription('shop').catch((e) => e)).code).toBe('not-found');
});

test('an event in a lane isn’t there beside the one it stands for, and a proposed one is there once it’s merged', async () => {
	const api = new AgentApi(laptop.engine.api);
	const lane = await api.openLane({ name: 'plan the week', base: 'Calendar' });
	laptop.fs.put('Calendar/swim.md', note('2026-12-20', 'Swim'));
	await world.settle(1);
	await api.laneTake(lane.laneId, ['swim.md']);
	laptop.fs.put(`${lane.folder}/run.md`, note('2026-12-21', 'Run'));
	await world.settle(1);
	const swimAndRun = async () => paths((await widget.engine.api.subscription('week')).items).filter((p) => /swim|run/.test(p));
	await widget.engine.api.subscribe({ ...CALENDAR, id: 'week' });
	expect(await swimAndRun()).toEqual(['Calendar/swim.md']);
	const seen = Object.fromEntries((await api.laneDiff(lane.laneId)).files.map((f) => [f.path, f.version]));
	await api.laneMerge(lane.laneId, { seen });
	await world.settle(1);
	expect(await swimAndRun()).toEqual(['Calendar/swim.md', 'Calendar/run.md']);
});

test('an event in a folder that is only named as a lane, or that was one and has a name of its person’s own, is there', async () => {
	const lane = await new AgentApi(laptop.engine.api).openLane({ name: 'trips', base: 'Calendar' });
	laptop.fs.put(`${lane.folder}/hike.md`, note('2026-12-22', 'Hike'));
	laptop.fs.put('Calendar/Lanes/Bowling club/bowl.md', note('2026-12-23', 'Bowl'));
	await world.settle(1);
	const hikeAndBowl = async () => paths((await widget.engine.api.subscription('own')).items).filter((p) => /hike|bowl/.test(p));
	await widget.engine.api.subscribe({ ...CALENDAR, id: 'own' });
	expect(await hikeAndBowl()).toEqual(['Calendar/Lanes/Bowling club/bowl.md']);
	// What the plugin goes by says the same.
	const folders = async () => (await new AgentApi(laptop.engine.api).lanesAnswer()).folders;
	expect(await folders()).toEqual([lane.folder]);
	const to = 'Calendar/Trips';
	expect((await commitAs(world, laptop, { op: 'folder', from: lane.folder, to }, await renameOp(laptop, `${lane.folder}/hike.md`, `${to}/hike.md`))).map((r) => r.ok)).toEqual([true, true]);
	expect(await hikeAndBowl()).toEqual([`${to}/hike.md`, 'Calendar/Lanes/Bowling club/bowl.md']);
	expect(await folders()).toEqual([]);
});

test('an event in a lane that lies in a hidden folder isn’t there either', async () => {
	laptop.fs.put('Calendar/ski.md', note('2026-12-24', 'Ski'));
	await world.settle(1);
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', [{ path: 'Calendar', level: 'edit' }], { hidden: ['.scratch'] }), [], { hidden: true });
	const lane = await agent.calls.openLane({ name: 'plan', base: 'Calendar', in: '.scratch' });
	await agent.calls.laneTake(lane.laneId, ['ski.md']);
	expect((await fileAt(agent, `${lane.folder}/ski.md`)).kind).toBe('note');
	await widget.engine.api.subscribe({ ...CALENDAR, id: 'snow' });
	expect(paths((await widget.engine.api.subscription('snow')).items).filter((p) => p.includes('ski'))).toEqual(['Calendar/ski.md']);
});
