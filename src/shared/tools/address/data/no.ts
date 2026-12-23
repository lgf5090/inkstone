import type { CountryData } from './types'
import { city, text } from './helpers'

export const NO_COUNTRY = {
  code: 'no',
  names: text('Norway', '挪威', 'Norge'),
  iso2: 'NO',
  postalRule: 'no-postal4',
  phoneRule: 'no',
  identityRule: 'no-id',
  passportRule: 'no',
  addressFormat: 'no',
  streets: [
    'Karl Johans gate',
    'Storgata',
    'Bryggen',
    'Strandgata',
    'Kirkegata',
    'Dronningens gate',
    'Torggata',
    'Parkveien',
  ],
  firstNames: ['Ole', 'Ingrid', 'Magnus', 'Nora', 'Erik', 'Maja', 'Lars', 'Silje', 'Anders', 'Kari'],
  lastNames: [
    'Hansen',
    'Johansen',
    'Olsen',
    'Larsen',
    'Andersen',
    'Pedersen',
    'Nilsen',
    'Kristiansen',
    'Jensen',
    'Karlsen',
  ],
  phoneAreaCodes: ['22', '55', '51', '73', '38', '77'],
  regions: {
    OS: {
      code: 'OS',
      names: text('Oslo', '奥斯陆郡', 'Oslo'),
      cities: [
        city('Oslo', '奥斯陆', '00'),
        city('Lillestrøm', '利勒斯特罗姆', '20'),
      ],
    },
    VL: {
      code: 'VL',
      names: text('Vestland', '韦斯特兰郡', 'Vestland'),
      cities: [
        city('Bergen', '卑尔根', '50'),
        city('Ålesund', '奥勒松', '60'),
      ],
    },
    RO: {
      code: 'RO',
      names: text('Rogaland', '罗加兰郡', 'Rogaland'),
      cities: [
        city('Stavanger', '斯塔万格', '40'),
        city('Sandnes', '桑内斯', '43'),
      ],
    },
    TR: {
      code: 'TR',
      names: text('Trøndelag', '特伦德拉格郡', 'Trøndelag'),
      cities: [
        city('Trondheim', '特隆赫姆', '70'),
        city('Steinkjer', '斯泰恩谢尔', '77'),
      ],
    },
    AG: {
      code: 'AG',
      names: text('Agder', '阿格德尔郡', 'Agder'),
      cities: [
        city('Kristiansand', '克里斯蒂安桑', '46'),
        city('Arendal', '阿伦达尔', '48'),
      ],
    },
    TO: {
      code: 'TO',
      names: text('Troms', '特罗姆斯郡', 'Troms'),
      cities: [
        city('Tromsø', '特罗姆瑟', '90'),
        city('Harstad', '哈尔斯塔', '94'),
      ],
    },
  },
} satisfies CountryData
