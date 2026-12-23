import { expect, test } from 'bun:test';
import { isTheirs, lanesCalled, lanesInside, openedBy } from './lanes';

const files = (...paths: string[]) => paths.map((path) => ({ path }));
const lane = (folder: string) => ({ folder });

test('a folder is kept without the lanes in it, those to come too', () => {
	expect(lanesInside('Site', files('Site/a.md'), [], [])).toEqual(['Site/Lanes']);
	const lanes = [lane('Site/Lanes/tidy x7Qa'), lane('Shop/Lanes/new -_aB'), lane('Elsewhere/Mine')];
	expect(lanesInside('Site', files('Site/a.md', 'Site/Lanes/tidy x7Qa/a.md'), lanes, [])).toEqual(['Site/Lanes']);
	// The whole vault: those of every folder that has any, or was given for them alone.
	expect(lanesInside('', files('a.md'), lanes, [{ path: 'Log/lanes', level: 'edit' }])).toEqual(['Lanes', 'Log/lanes', 'Site/Lanes', 'Shop/Lanes', 'Elsewhere/Mine']);
	// What is left of one long closed.
	expect(lanesInside('Site', files('Site/Lanes/old aB3_/late.md'), [], [])).toEqual(['Site/Lanes']);
});

test('who asks for lanes, or for one file, gets them; and a folder that only has the name is as any other', () => {
	const lanes = [lane('Bowling/Lanes/tidy x7Qa')];
	for (const path of ['Site/Lanes', 'Site/Lanes/tidy x7Qa', 'site/lanes/tidy x7Qa/Notes']) expect([path, lanesInside(path, files(`${path}/a.md`), [lane('Site/Lanes/tidy x7Qa')], [])]).toEqual([path, []]);
	expect(lanesInside('Site/a.md', files('Site/a.md'), lanes, [])).toEqual([]);
	expect(lanesInside('Bowling', files('Bowling/Lanes/the third.md'), [], [])).toEqual([]);
	expect(lanesInside('Bowling', files('Bowling/Lanes/the third.md', 'Bowling/Lanes/tidy x7Qa/b.md'), lanes, [])).toEqual(['Bowling/Lanes/tidy x7Qa']);
});

test('a lane is theirs who opened it, and says who that was', () => {
	const by = (...chats: NonNullable<Parameters<typeof openedBy>[0]['chats']>) => ({ laneId: 'l', chats });
	const me = { chat: 'one', machine: 'm1' };
	expect(isTheirs(by({ id: 'one' }), me)).toBe(true);
	// One of two that shared the folder: it may be the other's.
	expect(isTheirs(by({ id: 'one' }, { id: 'two' }), me)).toBeUndefined();
	expect(isTheirs(by({ id: 'two' }), me)).toBe(false);
	expect(isTheirs(by({ id: 'm1', kind: 'unnamed' }), me)).toBe(false);
	expect(isTheirs(by({ id: 'm1', kind: 'unnamed' }), { machine: 'm1' })).toBe(true);
	expect(isTheirs({ laneId: 'l' }, me)).toBeUndefined();
	// They shared the folder, and this machine knows which of them it was.
	const both = by({ id: 'one' }, { id: 'two' });
	expect([isTheirs(both, me, { l: ['two'] }), isTheirs(both, me, { l: ['two', 'one'] }), isTheirs(both, { machine: 'm1' }, { l: [''] })]).toEqual([false, true, true]);

	expect(openedBy({})).toBeNull();
	expect(openedBy(by({ id: 'two' }))).toBe('chat two');
	expect(openedBy(by({ id: 'two', kind: 'chat', name: 'Tidy up', machine: 'box' }))).toBe('chat "Tidy up" (two) on box');
	expect(openedBy(by({ id: 'd', kind: 'unnamed', machine: 'box' }, { id: 'mcp-1', kind: 'connection', name: 'Cursor' }))).toBe('one of these: a chat on box that didn\'t say which it is; Cursor, over MCP');
});

test('a name means the asker\'s own lanes, an id the one that has it', () => {
	const open = (laneId: string, name: string, chat?: string) => ({ laneId, name, ...(chat ? { chats: [{ id: chat }] } : {}) });
	const lanes = [open('L3', 'fix', 'two'), open('L2', 'Fix', 'one'), open('L1', 'fix'), open('L0', 'L2', 'two')];
	const called = (word: string, chat?: string, here = {}) => {
		const { byId, all, theirs } = lanesCalled(word, lanes, { chat, machine: 'm1' }, here);
		return [byId, all.map((l) => l.laneId), theirs.map((l) => l.laneId)];
	};
	expect(called('fix', 'one')).toEqual([false, ['L3', 'L2', 'L1'], ['L2']]);
	expect(called('fix', 'three')).toEqual([false, ['L3', 'L2', 'L1'], []]);
	expect(called('fix', 'one', { L3: ['two', 'one'] })).toEqual([false, ['L3', 'L2', 'L1'], ['L3', 'L2']]);
	expect(called('fix')).toEqual([false, ['L3', 'L2', 'L1'], []]);
	expect(called('L3', 'one')).toEqual([true, ['L3'], []]);
	// Nobody passes a lane off for another by calling it as that one's id.
	expect(called('L2', 'two')).toEqual([true, ['L2'], []]);
	expect(called('other', 'one')).toEqual([false, [], []]);
});
