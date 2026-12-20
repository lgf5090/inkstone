// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inknoteDisplayName } from '../src/client/features/inknote/names'
import { initI18n, setLocaleAsync } from '../src/client/lib/i18n'
import { INKNOTE_DEFAULT_NAMES } from '../src/shared/inknote/constants'

beforeEach(async () => {
  await initI18n()
}, 30_000)

afterEach(async () => {
  await setLocaleAsync('en-US')
})

describe('inknote default names', () => {
  it('localizes stored markers without changing user names', async () => {
    await setLocaleAsync('zh-CN')
    expect(inknoteDisplayName(INKNOTE_DEFAULT_NAMES.subject)).toBe('我的笔记本')
    expect(inknoteDisplayName(INKNOTE_DEFAULT_NAMES.notebook)).toBe('第一个笔记本')
    expect(inknoteDisplayName(INKNOTE_DEFAULT_NAMES.recoveredNotebook)).toBe('恢复的笔记本')
    expect(inknoteDisplayName(INKNOTE_DEFAULT_NAMES.recording)).toBe('录音')
    expect(inknoteDisplayName('My own notebook')).toBe('My own notebook')

    await setLocaleAsync('en-US')
    expect(inknoteDisplayName(INKNOTE_DEFAULT_NAMES.subject)).toBe('My notebooks')
    expect(inknoteDisplayName(INKNOTE_DEFAULT_NAMES.notebook)).toBe('First notebook')
    expect(inknoteDisplayName(INKNOTE_DEFAULT_NAMES.recoveredNotebook)).toBe('Recovered notebook')
    expect(inknoteDisplayName(INKNOTE_DEFAULT_NAMES.recording)).toBe('Recording')
  }, 30_000)
})
