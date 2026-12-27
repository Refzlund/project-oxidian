import { afterAll, afterEach, beforeAll, expect, mock, test } from 'bun:test'
import { useTestDom } from '../features/maths-editor/test-dom'
import { DialogStandIn, dialogs, pressEnter } from '../testing/dialog-stand-in'
import { obsidianStandIns } from '../testing/obsidian-stand-ins'

afterAll(useTestDom())
mock.module('obsidian', () => ({ ...obsidianStandIns, Modal: DialogStandIn }))

let confirmChoice: typeof import('./confirm-choice').confirmChoice
beforeAll(async () => void ({ confirmChoice } = await import('./confirm-choice')))
afterEach(() => [...dialogs].forEach((dialog) => dialog.close()))

const ask = () => confirmChoice({} as never, { title: 'Really?', message: 'It goes.', confirm: 'Go ahead' })

test('the Enter that opened the question answers nothing while it is held, and a new one goes ahead', async () => {
	const opener = document.createElement('button')
	document.body.append(opener)
	let answer: Promise<boolean> | null = null
	opener.addEventListener('click', () => (answer = ask()))
	opener.focus()
	pressEnter()
	for (let i = 0; i < 5; i++) pressEnter(true)
	expect([dialogs.length, document.activeElement?.textContent]).toEqual([1, 'Go ahead'])
	pressEnter()
	expect(dialogs.length).toBe(0)
	expect(await answer!).toBe(true)
	opener.remove()
})

test('Cancel, or closing it, is a no', async () => {
	const cancelled = ask()
	dialogs[0].press('Cancel')
	const closed = ask()
	dialogs[0].close()
	expect([await cancelled, await closed]).toEqual([false, false])
})
