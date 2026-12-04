import { describe, expect, it } from 'vitest'
import { formatDisplayName, formatFullAddress, formatStreet, resolveText } from './format'

describe('localized address formatting', () => {
  it('follows the interface language or the country language', () => {
    const tokyo = { en: 'Tokyo', zhCN: '东京', native: '東京' }
    expect(resolveText(tokyo, 'ui', 'zh-CN')).toBe('东京')
    expect(resolveText(tokyo, 'ui', 'en-US')).toBe('Tokyo')
    expect(resolveText(tokyo, 'native', 'en-US')).toBe('東京')
    expect(resolveText({ en: 'Inner Mongolia', zhCN: '内蒙古' }, 'native', 'en-US', 'cn')).toBe('内蒙古')
    expect(resolveText({ en: 'Central', zhCN: '中环' }, 'native', 'en-US', 'hk')).toBe('中環')
  })

  it('orders names by the country convention', () => {
    expect(formatDisplayName({ firstName: '静', lastName: '李', country: 'cn' })).toBe('李静')
    expect(formatDisplayName({ firstName: '樱', lastName: '田中', country: 'jp' })).toBe('田中樱')
    expect(formatDisplayName({ firstName: 'John', lastName: 'Smith', country: 'us' })).toBe('John Smith')
  })

  it('orders the house number per country', () => {
    expect(formatStreet('us', 'Main St', 12)).toBe('12 Main St')
    expect(formatStreet('cn', '中山路', 12)).toBe('中山路12号')
    expect(formatStreet('jp', '中央通り', 12)).toBe('中央通り12丁目')
    expect(formatStreet('tr', 'Atatürk Caddesi', 12)).toBe('Atatürk Caddesi No:12')
    expect(formatStreet('ru', 'ул. Ленина', 12)).toBe('ул. Ленина, д. 12')
  })

  it('formats the full address per country', () => {
    const base = {
      street: '12 Main St',
      city: 'Springfield',
      regionCode: 'IL',
      regionName: 'Illinois',
      zip: '62701',
      countryName: 'United States',
    }
    expect(formatFullAddress({ ...base, country: 'us' })).toBe(
      '12 Main St\nSpringfield, IL 62701\nUnited States',
    )
    expect(
      formatFullAddress({
        ...base,
        country: 'de',
        street: 'Hauptstraße 12',
        city: 'Berlin',
        regionName: 'Berlin',
        zip: '10115',
        countryName: 'Deutschland',
      }),
    ).toBe('Hauptstraße 12\n10115 Berlin\nDeutschland')
    expect(
      formatFullAddress({
        ...base,
        country: 'cn',
        street: '中山路12号',
        city: '广州市',
        regionName: '广东省',
        zip: '510000',
        countryName: '中国',
      }),
    ).toBe('广州市中山路12号\n广东省 510000\n中国')
    expect(
      formatFullAddress({
        ...base,
        country: 'jp',
        street: '中央通り12丁目',
        city: '新宿区',
        regionName: '東京都',
        zip: '160-0001',
        countryName: '日本',
      }),
    ).toBe('〒160-0001\n東京都新宿区中央通り12丁目')
    expect(
      formatFullAddress({
        ...base,
        country: 'sg',
        street: '12 Orchard Road',
        city: 'Singapore',
        zip: '238001',
        countryName: 'Singapore',
      }),
    ).toBe('12 Orchard Road\nSingapore 238001\nSingapore')
  })
})
