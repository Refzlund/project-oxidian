import { expect, test } from 'bun:test';
import { Wave } from './wave';

/** A wave on a clock that only moves when told to. */
function made(quiet: () => number = () => 10) {
	let now = 0;
	const timers = new Set<{ at: number; fn: () => void }>();
	const clock = {
		now: () => now,
		after(ms: number, fn: () => void) {
			const mine = { at: now + ms, fn };
			timers.add(mine);
			return () => void timers.delete(mine);
		}
	};
	let ends = 0;
	const wave = new Wave(() => clock, quiet, () => ends++);
	const pass = (ms: number) => {
		const until = now + ms;
		for (;;) {
			const [next] = [...timers].filter(({ at }) => at <= until).sort((a, b) => a.at - b.at);
			if (!next) break;
			now = next.at;
			timers.delete(next);
			next.fn();
		}
		now = until;
	};
	return { wave, pass, ends: () => ends };
}

test('it began when the first of its files went, also when that is only found out later', () => {
	const { wave, pass } = made();
	pass(100);
	wave.went('told of');
	expect(wave.since).toBe(100);
	wave.went('found missing', 60);
	wave.went('told of too', 105);
	expect(wave.since).toBe(60);
	wave.clear();
	expect(wave.since).toBeNull();
});

test('it lasts as long as each file follows soon after the one before, however many there are, and ends once', () => {
	const { wave, pass, ends } = made();
	expect([wave.goesOn, wave.over]).toEqual([false, false]);
	for (let i = 0; i < 100; i++) {
		wave.went(`file ${i}`);
		pass(9);
	}
	expect([wave.goesOn, wave.over, wave.since, ends()]).toEqual([true, false, 0, 0]);
	pass(1);
	expect([wave.goesOn, wave.over, wave.files.size, ends()]).toEqual([false, true, 100, 1]);
	wave.clear();
	expect([wave.over, wave.since, wave.files.size]).toEqual([false, null, 0]);
});

test('a file that is deleted and written again and again makes it longer once each way; one that isn’t in it, never', () => {
	const { wave, pass, ends } = made();
	wave.went('a');
	pass(9);
	wave.cameBack('a');
	wave.cameBack('b');
	pass(9);
	expect(wave.goesOn).toBe(true);
	wave.went('a');
	wave.cameBack('a');
	pass(1);
	expect([wave.goesOn, ends()]).toEqual([false, 1]);
	// (Over, a file that comes back doesn't begin it anew.)
	const { wave: other, pass: later } = made();
	other.went('a');
	later(10);
	other.cameBack('a');
	expect([other.goesOn, other.over]).toEqual([false, true]);
});

test('a file that went again waits as long from then, and the others don’t wait for it', () => {
	const { wave, pass, ends } = made();
	wave.went('a');
	wave.went('b');
	pass(3);
	wave.cameBack('a');
	pass(6);
	wave.went('a');
	pass(4);
	// (Its return at 3 made the wave longer, and that it went again at 9 doesn't.)
	expect([wave.goesOn, wave.over, wave.waits, wave.waitsFor('a'), wave.waitsFor('b'), ends()]).toEqual([false, true, true, true, false, 1]);
	// (What became of the others is settled. It begins the next wave, alone.)
	wave.clear();
	expect([[...wave.files], wave.since, wave.over, wave.waitsFor('a')]).toEqual([['a'], 9, false, true]);
	pass(6);
	expect([wave.over, wave.waits, ends()]).toEqual([true, false, 2]);
	wave.clear();
	expect([wave.files.size, wave.since]).toEqual([0, null]);
});

test('each time that it goes its wait begins anew, and it ends as it comes back, or with all that is waited for', () => {
	const { wave, pass, ends } = made();
	wave.went('a');
	pass(10);
	for (let i = 0; i < 5; i++) {
		wave.went('a');
		pass(9);
	}
	expect([wave.waitsFor('a'), ends()]).toEqual([true, 1]);
	wave.cameBack('a');
	expect([wave.waits, wave.over, ends()]).toEqual([false, true, 2]);
	pass(20);
	wave.went('a');
	wave.halt();
	pass(20);
	expect([wave.waits, ends()]).toEqual([false, 2]);
	wave.went('a');
	wave.without('a');
	pass(20);
	expect([wave.waits, wave.files.size, ends()]).toEqual([false, 0, 2]);
});

test('one that was there a moment ago waits from then, also when nothing tells that it went again', () => {
	const { wave, pass, ends } = made();
	wave.went('a');
	pass(9);
	wave.cameBack('a');
	pass(9);
	wave.wasThere('a');
	wave.wasThere('b');
	pass(1);
	expect([wave.goesOn, wave.waitsFor('a'), wave.waitsFor('b'), ends()]).toEqual([false, true, false, 1]);
	pass(9);
	expect([wave.waits, ends()]).toEqual([false, 2]);
	wave.wasThere('a');
	wave.isSettled('a');
	pass(20);
	expect([wave.waits, ends()]).toEqual([false, 2]);
});

test('how long it may be quiet is asked anew each time, and stopped it ends for nobody', () => {
	let quiet = 3;
	const { wave, pass, ends } = made(() => quiet);
	wave.went('a');
	quiet = 25;
	wave.went('b');
	pass(24);
	expect(wave.goesOn).toBe(true);
	wave.halt();
	pass(100);
	expect([wave.goesOn, wave.over, ends()]).toEqual([false, true, 0]);
});
