import type { CountryData } from './types'
import { city, district, text } from './helpers'

export const TH_COUNTRY = {
  code: 'th',
  names: text('Thailand', '泰国', 'ประเทศไทย'),
  iso2: 'TH',
  postalRule: 'th-postal5',
  phoneRule: 'th',
  identityRule: 'th-id',
  passportRule: 'th',
  addressFormat: 'th',
  streets: [
    'ถนนสุขุมวิท',
    'ถนนสีลม',
    'ถนนพระรามที่ 1',
    'ถนนรัชดาภิเษก',
    'ถนนเพชรบุรี',
    'ถนนพหลโยธิน',
    'ถนนนิมมานเหมินท์',
    'ถนนท่าแพ',
    'ถนนเจริญกรุง',
    'ถนนอโศก',
  ],
  firstNames: ['สมชาย', 'สมศักดิ์', 'อนันต์', 'มาลี', 'ศิริ', 'นก', 'ปรีชา', 'กัญญา', 'ชัย', 'ดาว'],
  lastNames: [
    'ใจดี',
    'รักไทย',
    'สุขสันต์',
    'วัฒนา',
    'ศรีทอง',
    'วงศ์ไทย',
    'ทองดี',
    'พูลสุข',
    'แก้วใส',
    'บุญมี',
  ],
  phoneAreaCodes: ['2', '53', '76', '43', '38', '74'],
  regions: {
    BKK: {
      code: 'BKK',
      names: text('Bangkok', '曼谷', 'กรุงเทพมหานคร'),
      cities: [
        city('Watthana', '瓦他那县', '101', {
          native: 'วัฒนา',
          districts: [
            district('TH-BKK-KT', 'Khlong Tan Nuea', '空丹暖', '101'),
            district('TH-BKK-KE', 'Khlong Toei Nuea', '空堤暖', '101'),
          ],
        }),
        city('Bang Rak', '邦拉县', '105', {
          native: 'บางรัก',
          districts: [
            district('TH-BKK-SL', 'Si Lom', '是隆', '105'),
            district('TH-BKK-BR', 'Bang Rak', '邦拉', '105'),
          ],
        }),
      ],
    },
    CNX: {
      code: 'CNX',
      names: text('Chiang Mai', '清迈', 'เชียงใหม่'),
      cities: [
        city('Mueang Chiang Mai', '清迈府城县', '502', {
          native: 'เมืองเชียงใหม่',
          districts: [
            district('TH-CNX-ST', 'Suthep', '素贴', '502'),
            district('TH-CNX-CP', 'Chang Phueak', '昌蒲', '502'),
          ],
        }),
        city('Hang Dong', '杭东县', '503', {
          native: 'หางดง',
          districts: [
            district('TH-CNX-HD', 'Hang Dong', '杭东', '503'),
            district('TH-CNX-SP', 'San Phak Wan', '山帕湾', '503'),
          ],
        }),
      ],
    },
    PKT: {
      code: 'PKT',
      names: text('Phuket', '普吉', 'ภูเก็ต'),
      cities: [
        city('Mueang Phuket', '普吉府城县', '830', {
          native: 'เมืองภูเก็ต',
          districts: [
            district('TH-PKT-TY', 'Talat Yai', '塔拉艾', '830'),
            district('TH-PKT-RS', 'Ratsada', '拉沙达', '830'),
          ],
        }),
        city('Kathu', '卡图县', '831', {
          native: 'กะทู้',
          districts: [
            district('TH-PKT-PT', 'Patong', '芭东', '831'),
            district('TH-PKT-KM', 'Kamala', '卡马拉', '831'),
          ],
        }),
      ],
    },
    KKN: {
      code: 'KKN',
      names: text('Khon Kaen', '孔敬', 'ขอนแก่น'),
      cities: [
        city('Mueang Khon Kaen', '孔敬府城县', '400', {
          native: 'เมืองขอนแก่น',
          districts: [
            district('TH-KKN-NM', 'Nai Mueang', '内城县', '400'),
            district('TH-KKN-BP', 'Ban Pet', '班佩', '400'),
          ],
        }),
        city('Ban Phai', '班派县', '401', {
          native: 'บ้านไผ่',
          districts: [
            district('TH-KKN-BPH', 'Ban Phai', '班派', '401'),
            district('TH-KKN-NP', 'Nong Ping', '农平', '401'),
          ],
        }),
      ],
    },
    CBI: {
      code: 'CBI',
      names: text('Chonburi', '春武里', 'ชลบุรี'),
      cities: [
        city('Mueang Chonburi', '春武里府城县', '200', {
          native: 'เมืองชลบุรี',
          districts: [
            district('TH-CBI-BS', 'Ban Suan', '班顺', '200'),
            district('TH-CBI-SS', 'Saen Suk', '盛素', '200'),
          ],
        }),
        city('Si Racha', '是拉差县', '201', {
          native: 'ศรีราชา',
          districts: [
            district('TH-CBI-SR', 'Si Racha', '是拉差', '201'),
            district('TH-CBI-SU', 'Surasak', '素拉沙', '201'),
          ],
        }),
      ],
    },
    SKA: {
      code: 'SKA',
      names: text('Songkhla', '宋卡', 'สงขลา'),
      cities: [
        city('Hat Yai', '合艾县', '901', {
          native: 'หาดใหญ่',
          districts: [
            district('TH-SKA-HY', 'Hat Yai', '合艾', '901'),
            district('TH-SKA-KH', 'Kho Hong', '库宏', '901'),
          ],
        }),
        city('Mueang Songkhla', '宋卡府城县', '900', {
          native: 'เมืองสงขลา',
          districts: [
            district('TH-SKA-BY', 'Bo Yang', '博扬', '900'),
            district('TH-SKA-KR', 'Khao Rup Chang', '考鲁昌', '900'),
          ],
        }),
      ],
    },
  },
} satisfies CountryData
