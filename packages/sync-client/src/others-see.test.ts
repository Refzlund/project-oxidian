import { expect, test } from 'bun:test';
import type { OthersSeeAnswer } from '@oxidian/protocol';
import type { Api } from './api';
import { agentsGet, othersAndAgents, othersSee, type AskedPath } from './others-see';

const ASKED: AskedPath[] = [
	{ path: 'Open/a.md', folder: false },
	{ path: 'Open/', folder: true },
	{ path: '.git/x', folder: false }
];
const goes = (path: string) => !path.startsWith('.git');
/** What the server says, and what it was asked. */
function server(answer: OthersSeeAnswer | Error): { api: Pick<Api, 'othersSee'>; asked: unknown[] } {
	const asked: unknown[] = [];
	const othersSee: Api['othersSee'] = async (...args) => {
		asked.push(args);
		if (answer instanceof Error) throw answer;
		return answer;
	};
	return { api: { othersSee }, asked };
}

test('what an AI gets is asked for along with the rest, and found by the path as it was asked', async () => {
	const { api, asked } = server({ files: { 'Open/a.md': true }, folders: { Open: 'unknown' }, agents: { files: { 'Open/a.md': 'private' }, folders: { Open: true } } });
	expect([...(await agentsGet(api, ASKED, goes))]).toEqual([['Open/a.md', 'private'], ['Open/', true]]);
	expect([...(await othersSee(api, ASKED, goes))]).toEqual([['Open/a.md', true]]);
	expect(asked).toEqual([[['Open/a.md'], ['Open'], { agents: true }], [['Open/a.md'], ['Open']]]);
});

test('both of the same paths take one request, and each says only what is sure', async () => {
	const { api, asked } = server({ files: { 'Open/a.md': false }, folders: { Open: 'unknown' }, agents: { files: { 'Open/a.md': 'private' }, folders: { Open: true } } });
	const { others, agents } = await othersAndAgents(api, ASKED, goes);
	expect([[...others], [...agents]]).toEqual([[['Open/a.md', false]], [['Open/a.md', 'private'], ['Open/', true]]]);
	expect(asked).toEqual([[['Open/a.md'], ['Open'], { agents: true }]]);

	const older = await othersAndAgents(server({ files: { 'Open/a.md': true }, folders: {} }).api, ASKED, goes);
	expect([[...older.others], [...older.agents]]).toEqual([[['Open/a.md', true]], []]);
	const gone = await othersAndAgents(server(new Error('gone')).api, ASKED, goes);
	expect([gone.others.size, gone.agents.size]).toEqual([0, 0]);
});

test('an older server, or one out of reach, says nothing of it', async () => {
	for (const answer of [{ files: { 'Open/a.md': true }, folders: { Open: true } } satisfies OthersSeeAnswer, new Error('gone')]) expect([...(await agentsGet(server(answer).api, ASKED, goes))]).toEqual([]);
});
