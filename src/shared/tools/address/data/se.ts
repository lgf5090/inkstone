import type { CountryData } from './types'
import { city, text } from './helpers'

export const SE_COUNTRY = {
  code: 'se',
  names: text('Sweden', '瑞典', 'Sverige'),
  iso2: 'SE',
  postalRule: 'se-postal',
  phoneRule: 'se',
  identityRule: 'se-id',
  passportRule: 'se',
  addressFormat: 'se',
  streets: [
    'Drottninggatan',
    'Kungsgatan',
    'Storgatan',
    'Sveavägen',
    'Avenyn',
    'Vasagatan',
    'Järnvägsgatan',
    'Strandvägen',
  ],
  firstNames: ['Erik', 'Anna', 'Johan', 'Elin', 'Lars', 'Sara', 'Nils', 'Emma', 'Oskar', 'Linnea'],
  lastNames: [
    'Andersson',
    'Johansson',
    'Karlsson',
    'Nilsson',
    'Eriksson',
    'Larsson',
    'Olsson',
    'Persson',
    'Svensson',
    'Gustafsson',
  ],
  phoneAreaCodes: ['8', '31', '13', '40', '90', '35'],
  regions: {
    AB: {
      code: 'AB',
      names: text('Stockholm', '斯德哥尔摩省', 'Stockholms län'),
      cities: [
        city('Stockholm', '斯德哥尔摩', '100'),
        city('Uppsala', '乌普萨拉', '750'),
      ],
    },
    O: {
      code: 'O',
      names: text('Västra Götaland', '西约塔兰省', 'Västra Götalands län'),
      cities: [
        city('Gothenburg', '哥德堡', '400'),
        city('Borås', '布罗斯', '500'),
      ],
    },
    E: {
      code: 'E',
      names: text('Östergötland', '东约特兰省', 'Östergötlands län'),
      cities: [
        city('Linköping', '林雪平', '580'),
        city('Norrköping', '诺尔雪平', '600'),
      ],
    },
    M: {
      code: 'M',
      names: text('Skåne', '斯科讷省', 'Skåne län'),
      cities: [
        city('Malmö', '马尔默', '200'),
        city('Lund', '隆德', '220'),
      ],
    },
    V: {
      code: 'V',
      names: text('Västerbotten', '西博滕省', 'Västerbottens län'),
      cities: [
        city('Umeå', '于默奥', '900'),
        city('Skellefteå', '谢莱夫特奥', '930'),
      ],
    },
    N: {
      code: 'N',
      names: text('Halland', '哈兰省', 'Hallands län'),
      cities: [
        city('Halmstad', '哈尔姆斯塔德', '300'),
        city('Varberg', '瓦尔贝里', '430'),
      ],
    },
  },
} satisfies CountryData
