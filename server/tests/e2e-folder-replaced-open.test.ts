import { expect, test } from 'bun:test';
import { FOLDER_ID_FILE } from '@oxidian/sync-client';
import { online, World } from './harness';

/*
	A sheet is open and was saved a moment ago, as the vault's folder is deleted and another one is put at the same path, with a sheet of the same name.
	What was typed in the old one never goes into the new one's file.
*/
const sheet = (...cells: string[]) => `\`\`\`oxidian-sheet\n{"type":"oxidian-sheet","version":1}\n${cells.map((cell) => `{"sheet":"s1","cell":"${cell}","input":"${cell} hers"}\n`).join('')}\`\`\`\n`;

/** Another folder's id. */
const OTHER = '0123456789abcdef0123456789abcdef';

for (const isReplaced of [false, true])
	test(`a program's sheet at the place of an open one ${isReplaced ? 'in another folder has nothing of what was typed' : 'has what was typed a moment before, in the same folder'}`, async () => {
		const world = new World();
		try {
			const pc = await world.setup('Hers', { agent: { folderChanged: () => true } as object });
			const [before, last] = [sheet('A1'), sheet('A1', 'A2')];
			await pc.fs.writeText('Sheet.md', last);
			await pc.engine.start();
			await online(pc);
			await pc.engine.idle();
			const fileId = pc.engine.fileIdOf('Sheet.md')!;
			expect(fileId).toBeTruthy();
			pc.engine.viewSaved(fileId, before, last);
			const now = sheet('A1', 'E5');
			let asked = 0;
			if (isReplaced) await pc.fs.writeText(FOLDER_ID_FILE, OTHER);
			const text = await pc.engine.ofLast(fileId, now, last, (_from, other) => (asked++, other));
			expect([asked, text]).toEqual(isReplaced ? [0, now] : [1, last]);
		} finally {
			await world.stop();
		}
	}, 30_000);
