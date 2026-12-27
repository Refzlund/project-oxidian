import { afterEach, beforeAll, expect, mock, test } from 'bun:test'
import { DialogStandIn, dialogs, pressEnter } from '../../../testing/dialog-stand-in'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import { useTestDom, window } from '../../maths-editor/test-dom'

useTestDom()
Object.assign(globalThis, { KeyboardEvent: window.KeyboardEvent })
mock.module('obsidian', () => ({ ...obsidianStandIns, Modal: DialogStandIn }))

let askScope: typeof import('./scope-modal').askScope
beforeAll(async () => void ({ askScope } = await import('./scope-modal')))
afterEach(() => [...dialogs].forEach((dialog) => dialog.close()))

test('the Enter that saved a repeating event chooses no repetitions while it is held, and a new one does', async () => {
	const title = document.createElement('input')
	document.body.append(title)
	let answer: ReturnType<typeof askScope> | null = null
	title.addEventListener('keydown', () => (answer = askScope({} as never, 'Practice')))
	title.focus()
	pressEnter()
	for (let i = 0; i < 5; i++) pressEnter(true)
	expect([dialogs.length, document.activeElement?.textContent]).toEqual([1, 'Only this one'])
	pressEnter()
	expect([dialogs.length, await answer!]).toEqual([0, 'one'])
	title.remove()
})

test('each button is its own answer, and closing it is none', async () => {
	const answers = ['Only this one', 'This and the following', 'All of them', 'Cancel'].map((label) => {
		const answer = askScope({} as never, 'Practice')
		dialogs[0].press(label)
		return answer
	})
	const closed = askScope({} as never, 'Practice')
	dialogs[0].close()
	expect(await Promise.all([...answers, closed])).toEqual(['one', 'following', 'all', null, null])
})
