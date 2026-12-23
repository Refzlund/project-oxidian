import { expect, test } from 'bun:test';
import { Machine } from './machine';

test('what is asked for again, and what alone may be deleted, is said before the first pass, and until the call is over', () => {
	const said: unknown[] = [];
	const says = (what: string) => (about: unknown) => {
		said.push([what, about]);
		return () => void said.push(`${what}: over`);
	};
	const prepare = (call: string, args: object) => Machine.prototype.prepare.call({ engine: { wantBack: says('back'), deleteOnly: says('only') } } as unknown as Machine, call, args);

	const allowDelete = [['Site/a.md']];
	const over = prepare('flush', { allowDelete });
	expect(said).toEqual([['only', allowDelete]]);
	// The very list the call is given: the engine tells by it that it was told already.
	expect((said[0] as unknown[])[1]).toBe(allowDelete);
	over();
	expect(said.pop()).toBe('only: over');

	said.length = 0;
	prepare('add', { paths: ['Site'] })();
	expect(said).toEqual([['back', ['Site']], 'back: over']);

	// Without a name nothing is held that wouldn't be.
	said.length = 0;
	for (const [call, args] of [['flush', {}], ['flush', { allowDelete: [] }], ['status', { allowDelete }], ['drop', { paths: ['Site'] }]] as const) prepare(call, args)();
	expect(said).toEqual([]);
});
