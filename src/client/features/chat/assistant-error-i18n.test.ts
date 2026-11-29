// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest'
import { initI18nForReading, translateAssistantMessage } from '../../lib/i18n'
import { routeApiError } from '../../lib/api'

beforeAll(async () => {
  await initI18nForReading('zh-CN')
})

describe('assistant error localization', () => {
  it('translates stored dynamic failures without leaving English advice behind', () => {
    const message = translateAssistantMessage('The model was cut off at its 4096-token output limit, so the answer above stops where it does. Raise “Max output tokens” for this model and ask again.')
    expect(message).toContain('4096')
    expect(message).toContain('最大输出 tokens')
    expect(message).not.toContain('Raise')
  })

  it('uses a localized fallback for an unknown provider line', () => {
    expect(translateAssistantMessage('upstream returned an undocumented failure')).toBe('服务商返回了错误。')
  })

  it('localizes the account attachment quota refusal', () => {
    expect(translateAssistantMessage('This account has reached its chat attachment limit of 500 files or 512 MB. Delete unused files and try again.'))
      .toBe('此账号已达到聊天附件上限。请删除不再使用的文件后重试。')
  })

  it('distinguishes an unreadable stored credential from a missing key', () => {
    expect(translateAssistantMessage('A stored credential could not be decrypted. Enter it again.'))
      .toBe('已保存的凭据无法解密，请重新录入。')
  })

  it('localizes assistant route details while leaving other routes untouched', () => {
    const body = { error: { code: 'conflict', message: 'Nothing to retry.' } }
    expect(routeApiError(409, body, undefined, true).serverMessage).toBe('没有可重试的回答。')
    expect(routeApiError(409, body).serverMessage).toBe('Nothing to retry.')
  })
})
