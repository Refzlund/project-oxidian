import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
	The load check against tiny built plugins, so it is shown to fail where Obsidian would (or where the plugin
	wouldn't start) and to pass where neither happens. Every real build also runs it (`install-into-vault.ts`):
	that is what keeps Oxidian loadable in an old Obsidian, and started in a new one.
*/

let root = ''

/** A plugin whose `onload` is `body`; `this.manifest.minAppVersion` is 1.14.0 and `o` is Obsidian's module. */
const plugin = (body: string, top = '') => `const o = require('obsidian')
${top}
module.exports = class extends o.Plugin { async onload() { ${body} } }`

/** The version check as `src/main.ts` makes it, with `notice` shown when Obsidian is too old. */
const tooOld = (notice: string) => `const needed = this.manifest.minAppVersion
if (!o.requireApiVersion(needed)) return void (${notice})
this.addSettingTab({})`

const fixtures: Record<string, string> = {
	// Field report: a class extending Bases' view, built at the top of the bundle, in an Obsidian without Bases.
	'eager.js': plugin('this.addSettingTab(new MonthView())', 'class MonthView extends o.BasesView {}'),
	'silent.js': plugin(tooOld('undefined')),
	'twice.js': plugin(tooOld("new o.Notice('needs ' + needed + ', this is ' + o.apiVersion), new o.Notice('needs ' + needed)")),
	'no-running-version.js': plugin(tooOld("new o.Notice('needs Obsidian ' + needed)")),
	'gated.js': plugin(tooOld("new o.Notice('needs ' + needed + ', this is ' + o.apiVersion)")),
	// A version check that refuses every Obsidian, as a typo in minAppVersion would.
	'never-starts.js': plugin("new o.Notice('needs ' + this.manifest.minAppVersion + ', this is ' + o.apiVersion)")
}

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), 'oxidian-load-check-'))
	await Bun.write(join(root, 'manifest.json'), JSON.stringify({ id: 'test-plugin', name: 'Test', version: '1.0.0', minAppVersion: '1.14.0' }))
	for (const [name, code] of Object.entries(fixtures)) await Bun.write(join(root, name), code)
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

/** Runs the load check on one of the plugins above, with their manifest. */
function check(file: string, ...flags: string[]) {
	const run = Bun.spawnSync([process.execPath, join(import.meta.dir, 'load-check.ts'), join(root, file), join(root, 'manifest.json'), ...flags], {
		stdout: 'pipe',
		stderr: 'pipe'
	})
	return { exitCode: run.exitCode, output: run.stdout.toString() + run.stderr.toString() }
}

describe('load check in an Obsidian older than minAppVersion', () => {
	test('fails a plugin whose module code uses an API that Obsidian lacks', () => {
		const run = check('eager.js', '--older')
		expect(run.output).toContain('throws while loading in Obsidian 1.7.6')
		expect(run.exitCode).toBe(1)
	})

	test.each(['silent.js', 'twice.js', 'no-running-version.js'])('fails %s: not one notice naming both versions', (file) => {
		const run = check(file, '--older')
		expect(run.output).toContain("didn't say why it isn't running, once and naming both versions")
		expect(run.exitCode).toBe(1)
	})

	test('passes a plugin that checks the version first and says what it needs', () => {
		const run = check('gated.js', '--older')
		expect(run.output).toContain('the plugin loads and says it needs 1.14.0')
		expect(run.exitCode).toBe(0)
	})
})

describe('load check in the Obsidian the build is typed against', () => {
	test('passes the same plugin, which starts', () => {
		const run = check('gated.js')
		expect(run.output).toContain('onload() ran without errors and the plugin started')
		expect(run.exitCode).toBe(0)
	})

	test('fails a plugin that loads but never starts', () => {
		const run = check('never-starts.js')
		expect(run.output).toContain("onload() ran but the plugin didn't start (settings tabs added: 0")
		expect(run.exitCode).toBe(1)
	})
})
