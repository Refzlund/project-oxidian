import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
	The `--older` check against three tiny built plugins, so it is shown to fail where Obsidian would and to pass
	where it wouldn't. Every real build also runs it (`install-into-vault.ts`): that is what keeps Oxidian loadable
	in an old Obsidian.
*/

let root = ''

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), 'oxidian-load-check-'))
	await Bun.write(join(root, 'manifest.json'), JSON.stringify({ id: 'test-plugin', version: '1.0.0', minAppVersion: '1.14.0' }))
	// Field report: a class extending Bases' view, built at the top of the bundle, in an Obsidian without Bases.
	await Bun.write(
		join(root, 'eager.js'),
		`const o = require('obsidian')
		class MonthView extends o.BasesView {}
		module.exports = class extends o.Plugin { async onload() {} }`
	)
	await Bun.write(
		join(root, 'silent.js'),
		`const o = require('obsidian')
		module.exports = class extends o.Plugin { async onload() { if (!o.requireApiVersion(this.manifest.minAppVersion)) return } }`
	)
	await Bun.write(
		join(root, 'gated.js'),
		`const o = require('obsidian')
		module.exports = class extends o.Plugin {
			async onload() {
				const needed = this.manifest.minAppVersion
				if (!o.requireApiVersion(needed)) return void new o.Notice('needs ' + needed + ', this is ' + o.apiVersion)
				class MonthView extends o.BasesView {}
			}
		}`
	)
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

/** Runs the load check on one of the plugins above, in the folder holding its manifest. */
function check(file: string, ...flags: string[]) {
	const run = Bun.spawnSync([process.execPath, join(import.meta.dir, 'load-check.ts'), join(root, file), ...flags], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
	return { exitCode: run.exitCode, output: run.stdout.toString() + run.stderr.toString() }
}

describe('load check in an Obsidian older than minAppVersion', () => {
	test('fails a plugin whose module code uses an API that Obsidian lacks', () => {
		const run = check('eager.js', '--older')
		expect(run.exitCode).toBe(1)
		expect(run.output).toContain('throws while loading in Obsidian 1.7.6')
	})

	test('fails a plugin that loads but says nothing about not running', () => {
		const run = check('silent.js', '--older')
		expect(run.exitCode).toBe(1)
		expect(run.output).toContain("didn't say why")
	})

	test('passes a plugin that checks the version first and says what it needs', () => {
		const run = check('gated.js', '--older')
		expect(run.output).toContain('the plugin loads and says it needs 1.14.0')
		expect(run.exitCode).toBe(0)
	})

	test('in an Obsidian new enough, the same plugin goes past the check', () => {
		const run = check('gated.js')
		expect(run.output).toContain('onload() ran without errors')
		expect(run.exitCode).toBe(0)
	})
})
