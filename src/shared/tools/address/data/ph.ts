import type { CountryData } from './types'
import { city, district, text } from './helpers'

export const PH_COUNTRY = {
  code: 'ph',
  names: text('Philippines', '菲律宾', 'Pilipinas'),
  iso2: 'PH',
  postalRule: 'ph-postal4',
  phoneRule: 'ph',
  identityRule: 'ph-psn',
  passportRule: 'ph',
  addressFormat: 'ph',
  streets: [
    'Rizal Avenue',
    'Mabini Street',
    'Bonifacio Avenue',
    'Quezon Avenue',
    'Ayala Avenue',
    'Roxas Boulevard',
    'Osmeña Boulevard',
    'Colon Street',
    'Session Road',
    'JP Laurel Avenue',
  ],
  firstNames: ['Juan', 'Jose', 'Andres', 'Emilio', 'Ramon', 'Maria', 'Ana', 'Rosa', 'Liza', 'Grace'],
  lastNames: [
    'Dela Cruz',
    'Reyes',
    'Santos',
    'Garcia',
    'Mendoza',
    'Bautista',
    'Ramos',
    'Aquino',
    'Villanueva',
    'Castillo',
  ],
  phoneAreaCodes: ['2', '32', '33', '34', '82', '84'],
  regions: {
    NCR: {
      code: 'NCR',
      names: text('Metro Manila', '马尼拉大都会', 'Kalakhang Maynila'),
      cities: [
        city('Manila', '马尼拉', '1000', {
          districts: [
            district('PH-MNL-B1', 'Barangay 1', '第一村', '1000'),
            district('PH-MNL-B2', 'Barangay 2', '第二村', '1000'),
          ],
        }),
        city('Quezon City', '奎松市', '1100', {
          districts: [
            district('PH-QC-CW', 'Barangay Commonwealth', '联邦村', '1100'),
            district('PH-QC-BH', 'Barangay Batasan Hills', '巴塔山村', '1100'),
          ],
        }),
      ],
    },
    CAL: {
      code: 'CAL',
      names: text('CALABARZON', '卡拉巴松', 'CALABARZON'),
      cities: [
        city('Calamba', '卡兰巴', '4027', {
          districts: [
            district('PH-CAL-RE', 'Barangay Real', '雷亚尔村', '4027'),
            district('PH-CAL-CN', 'Barangay Canlubang', '坎卢邦村', '4027'),
          ],
        }),
        city('Antipolo', '安蒂波洛', '1870', {
          districts: [
            district('PH-CAL-SR', 'Barangay San Roque', '圣罗克村', '1870'),
            district('PH-CAL-DP', 'Barangay Dela Paz', '德拉帕斯村', '1870'),
          ],
        }),
      ],
    },
    CL: {
      code: 'CL',
      names: text('Central Luzon', '中央吕宋', 'Gitnang Luzon'),
      cities: [
        city('San Fernando', '圣费尔南多', '2000', {
          districts: [
            district('PH-CL-SJ', 'Barangay San Jose', '圣何塞村', '2000'),
            district('PH-CL-DL', 'Barangay Dolores', '多洛雷斯村', '2000'),
          ],
        }),
        city('Angeles', '安赫莱斯', '2009', {
          districts: [
            district('PH-CL-BL', 'Barangay Balibago', '巴利巴戈村', '2009'),
            district('PH-CL-PM', 'Barangay Pampang', '潘庞村', '2009'),
          ],
        }),
      ],
    },
    CV: {
      code: 'CV',
      names: text('Central Visayas', '中米沙鄢', 'Gitnang Kabisayaan'),
      cities: [
        city('Cebu City', '宿务市', '6000', {
          districts: [
            district('PH-CV-LH', 'Barangay Lahug', '拉胡格村', '6000'),
            district('PH-CV-GD', 'Barangay Guadalupe', '瓜达卢佩村', '6000'),
          ],
        }),
        city('Lapu-Lapu City', '拉普拉普市', '6015', {
          districts: [
            district('PH-CV-PS', 'Barangay Pusok', '普索克村', '6015'),
            district('PH-CV-MC', 'Barangay Mactan', '麦克坦村', '6015'),
          ],
        }),
      ],
    },
    WV: {
      code: 'WV',
      names: text('Western Visayas', '西米沙鄢', 'Kanlurang Kabisayaan'),
      cities: [
        city('Iloilo City', '伊洛伊洛市', '5000', {
          districts: [
            district('PH-WV-SP', 'Barangay San Pedro', '圣佩德罗村', '5000'),
            district('PH-WV-MD', 'Barangay Mandurriao', '曼杜里奥村', '5000'),
          ],
        }),
        city('Bacolod', '巴科洛德', '6100', {
          districts: [
            district('PH-WV-VL', 'Barangay Villamonte', '维拉蒙特村', '6100'),
            district('PH-WV-ML', 'Barangay Mandalagan', '曼达拉甘村', '6100'),
          ],
        }),
      ],
    },
    DVO: {
      code: 'DVO',
      names: text('Davao Region', '达沃大区', 'Rehiyon ng Davao'),
      cities: [
        city('Davao City', '达沃市', '8000', {
          districts: [
            district('PH-DVO-PB', 'Barangay Poblacion', '波布拉西翁村', '8000'),
            district('PH-DVO-MT', 'Barangay Matina', '马蒂纳村', '8000'),
          ],
        }),
        city('Tagum', '塔古姆', '8100', {
          districts: [
            district('PH-DVO-MG', 'Barangay Magugpo', '马古格波村', '8100'),
            district('PH-DVO-AP', 'Barangay Apokon', '阿波孔村', '8100'),
          ],
        }),
      ],
    },
    NM: {
      code: 'NM',
      names: text('Northern Mindanao', '北棉兰老', 'Hilagang Mindanao'),
      cities: [
        city('Cagayan de Oro', '卡加延德奥罗', '9000', {
          districts: [
            district('PH-NM-LP', 'Barangay Lapasan', '拉帕桑村', '9000'),
            district('PH-NM-CR', 'Barangay Carmen', '卡门村', '9000'),
          ],
        }),
        city('Iligan', '伊利甘', '9200', {
          districts: [
            district('PH-NM-PB', 'Barangay Poblacion', '波布拉西翁村', '9200'),
            district('PH-NM-TB', 'Barangay Tubod', '图博德村', '9200'),
          ],
        }),
      ],
    },
    IL: {
      code: 'IL',
      names: text('Ilocos Region', '伊罗戈大区', 'Rehiyon ng Ilocos'),
      cities: [
        city('Laoag', '拉瓦格', '2900', {
          districts: [
            district('PH-IL-SN', 'Barangay San Nicolas', '圣尼古拉斯村', '2900'),
            district('PH-IL-PB', 'Barangay Poblacion', '波布拉西翁村', '2900'),
          ],
        }),
        city('Vigan', '维甘', '2700', {
          districts: [
            district('PH-IL-TM', 'Barangay Tamag', '塔马格村', '2700'),
            district('PH-IL-BT', 'Barangay Bantay', '班泰村', '2700'),
          ],
        }),
      ],
    },
  },
} satisfies CountryData
