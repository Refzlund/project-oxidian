import { expect, test } from 'bun:test';

/** Runs a few lines in a process of their own, as these errors end one. */
async function run(exe: string, lines: string): Promise<string> {
	const child = Bun.spawn([exe, '--input-type=module', '-e', lines].filter((a) => exe !== process.execPath || a !== '--input-type=module'), { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe', windowsHide: true });
	return (await new Response(child.stdout).text()) + (await new Response(child.stderr).text());
}

test('an error nobody handles is told, one handled a moment later is not, and the process goes on', async () => {
	const built = await Bun.build({ entrypoints: [`${import.meta.dir}/stray.ts`], target: 'node', format: 'esm' });
	const code = (await built.outputs[0].text()).replace(/export \{[^}]*\};?/, '');
	const lines = `${code}
const strays = new Strays((e) => console.log('told', e.message));
Promise.reject(new Error('lost'));
const late = Promise.reject(new Error('late'));
setTimeout(() => late.catch(() => {}), 100);
setTimeout(() => console.log('still here', strays.now.map((e) => e.message).join()), 1500);`;
	for (const exe of [process.execPath, ...(Bun.which('node') ? ['node'] : [])]) expect((await run(exe, lines)).trim().split(/\r?\n/)).toEqual(['told lost', 'still here lost']);
}, 120_000);
