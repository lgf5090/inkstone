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
    expect(formatDisplayName({ firstName: '민준', lastName: '김', country: 'kr' })).toBe('김민준')
    expect(formatDisplayName({ firstName: '偉', lastName: '陳', country: 'tw' })).toBe('陳偉')
    expect(formatDisplayName({ firstName: 'Văn An', lastName: 'Nguyễn', country: 'vn' })).toBe('NguyễnVăn An')
    expect(formatDisplayName({ firstName: 'John', lastName: 'Smith', country: 'us' })).toBe('John Smith')
  })

  it('orders the house number per country', () => {
    expect(formatStreet('us', 'Main St', 12)).toBe('12 Main St')
    expect(formatStreet('cn', '中山路', 12)).toBe('中山路12号')
    expect(formatStreet('jp', '中央通り', 12)).toBe('中央通り12丁目')
    expect(formatStreet('tr', 'Atatürk Caddesi', 12)).toBe('Atatürk Caddesi No:12')
    expect(formatStreet('ru', 'ул. Ленина', 12)).toBe('ул. Ленина, д. 12')
    expect(formatStreet('tw', '忠孝東路', 12)).toBe('忠孝東路12號')
    expect(formatStreet('kr', '세종대로', 12)).toBe('세종대로 12')
    expect(formatStreet('es', 'Calle Mayor', 12)).toBe('Calle Mayor, 12')
    expect(formatStreet('th', 'ถนนสุขุมวิท', 12)).toBe('12 ถนนสุขุมวิท')
    expect(formatStreet('vn', 'Đường Nguyễn Huệ', 12)).toBe('12 Đường Nguyễn Huệ')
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

  it('formats the new country layouts with district support', () => {
    expect(
      formatFullAddress({
        country: 'cn',
        street: '中山路12号',
        city: '广州市',
        district: '天河区',
        regionCode: 'GD',
        regionName: '广东省',
        zip: '510000',
        countryName: '中国',
      }),
    ).toBe('广州市天河区中山路12号\n广东省 510000\n中国')
    expect(
      formatFullAddress({
        country: 'cn',
        street: '建国路12号',
        city: '北京市',
        district: '朝阳区',
        regionCode: 'BJ',
        regionName: '北京市',
        zip: '100000',
        countryName: '中国',
      }),
    ).toBe('北京市朝阳区建国路12号\n100000\n中国')
    expect(
      formatFullAddress({
        country: 'tw',
        street: '忠孝東路4號',
        city: '信義區',
        regionCode: 'TPE',
        regionName: '臺北市',
        zip: '110-001',
        countryName: '臺灣',
      }),
    ).toBe('110-001\n臺北市信義區忠孝東路4號\n臺灣')
    expect(
      formatFullAddress({
        country: 'kr',
        street: '세종대로 12',
        city: '종로구',
        district: '종로1가',
        regionCode: 'SEO',
        regionName: '서울특별시',
        zip: '03000',
        countryName: '대한민국',
      }),
    ).toBe('03000\n서울특별시 종로구 종로1가 세종대로 12\n대한민국')
    expect(
      formatFullAddress({
        country: 'it',
        street: 'Via Roma, 12',
        city: 'Milan',
        regionCode: 'LOM',
        regionName: 'Lombardy',
        zip: '20100',
        countryName: 'Italy',
      }),
    ).toBe('Via Roma, 12\n20100 Milan\nLombardy\nItaly')
    expect(
      formatFullAddress({
        country: 'es',
        street: 'Calle Mayor, 12',
        city: 'Madrid',
        regionCode: 'MAD',
        regionName: 'Community of Madrid',
        zip: '28001',
        countryName: 'Spain',
      }),
    ).toBe('Calle Mayor, 12\n28001 Madrid\nCommunity of Madrid\nSpain')
    expect(
      formatFullAddress({
        country: 'nl',
        street: 'Damrak 12',
        city: 'Amsterdam',
        regionCode: 'NH',
        regionName: 'North Holland',
        zip: '1011 AB',
        countryName: 'Netherlands',
      }),
    ).toBe('Damrak 12\n1011 AB Amsterdam\nNetherlands')
    expect(
      formatFullAddress({
        country: 'my',
        street: 'Jalan Ampang 12',
        city: 'Kuala Lumpur',
        regionCode: 'KUL',
        regionName: 'Kuala Lumpur',
        zip: '50000',
        countryName: 'Malaysia',
      }),
    ).toBe('Jalan Ampang 12\n50000 Kuala Lumpur, Kuala Lumpur\nMalaysia')
    expect(
      formatFullAddress({
        country: 'th',
        street: '12 ถนนสุขุมวิท',
        city: 'วัฒนา',
        district: 'คลองตันเหนือ',
        regionCode: 'BKK',
        regionName: 'กรุงเทพมหานคร',
        zip: '10110',
        countryName: 'ประเทศไทย',
      }),
    ).toBe('12 ถนนสุขุมวิท\nคลองตันเหนือ วัฒนา\nกรุงเทพมหานคร 10110\nประเทศไทย')
    expect(
      formatFullAddress({
        country: 'ph',
        street: '123 Rizal Avenue',
        city: 'Manila',
        district: 'Barangay 1',
        regionCode: 'NCR',
        regionName: 'Metro Manila',
        zip: '1000',
        countryName: 'Philippines',
      }),
    ).toBe('123 Rizal Avenue\nBarangay 1, Manila\nMetro Manila 1000\nPhilippines')
    expect(
      formatFullAddress({
        country: 'ar',
        street: 'Avenida 9 de Julio 12',
        city: 'Buenos Aires',
        regionCode: 'CABA',
        regionName: 'Autonomous City of Buenos Aires',
        zip: 'C1000ABC',
        countryName: 'Argentina',
      }),
    ).toBe('Avenida 9 de Julio 12\nC1000ABC Buenos Aires, Autonomous City of Buenos Aires\nArgentina')
    expect(
      formatFullAddress({
        country: 'vn',
        street: '12 Đường Nguyễn Huệ',
        city: 'Quận 1',
        district: 'Phường Bến Nghé',
        regionCode: 'HCM',
        regionName: 'Thành phố Hồ Chí Minh',
        zip: '700000',
        countryName: 'Việt Nam',
      }),
    ).toBe('12 Đường Nguyễn Huệ\nPhường Bến Nghé, Quận 1\nThành phố Hồ Chí Minh 700000\nViệt Nam')
  })
})
