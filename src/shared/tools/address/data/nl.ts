import type { CountryData } from './types'
import { city, text } from './helpers'

export const NL_COUNTRY = {
  code: 'nl',
  names: text('Netherlands', '荷兰', 'Nederland'),
  iso2: 'NL',
  postalRule: 'nl-postal',
  phoneRule: 'nl',
  identityRule: 'nl-bsn',
  passportRule: 'nl',
  addressFormat: 'nl',
  streets: [
    'Damrak',
    'Kalverstraat',
    'Herengracht',
    'Keizersgracht',
    'Prinsengracht',
    'Coolsingel',
    'Oude Markt',
    'Stationsweg',
    'Dorpsstraat',
    'Molenweg',
  ],
  firstNames: ['Daan', 'Sem', 'Milan', 'Levi', 'Bram', 'Emma', 'Julia', 'Sophie', 'Anna', 'Lotte'],
  lastNames: [
    'de Jong',
    'Jansen',
    'de Vries',
    'van den Berg',
    'van Dijk',
    'Bakker',
    'Visser',
    'Smit',
    'Meijer',
    'Mulder',
  ],
  phoneAreaCodes: ['20', '10', '30', '40', '70', '50'],
  regions: {
    NH: {
      code: 'NH',
      names: text('North Holland', '北荷兰省', 'Noord-Holland'),
      cities: [
        city('Amsterdam', '阿姆斯特丹', '1011'),
        city('Haarlem', '哈勒姆', '2011'),
      ],
    },
    ZH: {
      code: 'ZH',
      names: text('South Holland', '南荷兰省', 'Zuid-Holland'),
      cities: [
        city('Rotterdam', '鹿特丹', '3011'),
        city('The Hague', '海牙', '2511', { native: 'Den Haag' }),
      ],
    },
    UT: {
      code: 'UT',
      names: text('Utrecht', '乌得勒支省', 'Utrecht'),
      cities: [
        city('Utrecht', '乌得勒支', '3511'),
        city('Amersfoort', '阿默斯福特', '3811'),
      ],
    },
    NB: {
      code: 'NB',
      names: text('North Brabant', '北布拉班特省', 'Noord-Brabant'),
      cities: [
        city('Eindhoven', '埃因霍温', '5611'),
        city('Tilburg', '蒂尔堡', '5038'),
      ],
    },
    GE: {
      code: 'GE',
      names: text('Gelderland', '海尔德兰省', 'Gelderland'),
      cities: [
        city('Arnhem', '阿纳姆', '6811'),
        city('Nijmegen', '奈梅亨', '6511'),
      ],
    },
    LI: {
      code: 'LI',
      names: text('Limburg', '林堡省', 'Limburg'),
      cities: [
        city('Maastricht', '马斯特里赫特', '6211'),
        city('Venlo', '芬洛', '5911'),
      ],
    },
    OV: {
      code: 'OV',
      names: text('Overijssel', '上艾瑟尔省', 'Overijssel'),
      cities: [
        city('Zwolle', '兹沃勒', '8011'),
        city('Enschede', '恩斯赫德', '7511'),
      ],
    },
    FR: {
      code: 'FR',
      names: text('Friesland', '弗里斯兰省', 'Friesland'),
      cities: [
        city('Leeuwarden', '吕伐登', '8911'),
        city('Sneek', '斯内克', '8601'),
      ],
    },
  },
} satisfies CountryData
