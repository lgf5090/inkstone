import type { CountryData } from './types'
import { city, text } from './helpers'

export const IE_COUNTRY = {
  code: 'ie',
  names: text('Ireland', '爱尔兰', 'Ireland'),
  iso2: 'IE',
  postalRule: 'ie-eircode',
  phoneRule: 'ie',
  identityRule: 'ie-id',
  passportRule: 'ie',
  addressFormat: 'ie',
  streets: [
    'O\'Connell Street',
    'Grafton Street',
    'Patrick Street',
    'Shop Street',
    'Main Street',
    'Church Street',
    'Dame Street',
    'Henry Street',
  ],
  firstNames: ['Jack', 'Emily', 'Sean', 'Aoife', 'Conor', 'Niamh', 'Liam', 'Saoirse', 'Cian', 'Orla'],
  lastNames: [
    'Murphy',
    'Kelly',
    'O\'Sullivan',
    'Walsh',
    'O\'Brien',
    'Byrne',
    'O\'Connor',
    'Ryan',
    'Doyle',
    'McCarthy',
  ],
  phoneAreaCodes: ['1', '21', '91', '71', '74'],
  regions: {
    D: {
      code: 'D',
      names: text('Leinster', '伦斯特省', 'Leinster'),
      cities: [
        city('Dublin', '都柏林', 'D02'),
        city('Kilkenny', '基尔肯尼', 'R95'),
      ],
    },
    M: {
      code: 'M',
      names: text('Munster', '芒斯特省', 'Munster'),
      cities: [
        city('Cork', '科克', 'T12'),
        city('Limerick', '利默里克', 'V94'),
      ],
    },
    C: {
      code: 'C',
      names: text('Connacht', '康诺特省', 'Connacht'),
      cities: [
        city('Galway', '戈尔韦', 'H91'),
        city('Sligo', '斯莱戈', 'F91'),
      ],
    },
    U: {
      code: 'U',
      names: text('Ulster', '阿尔斯特省', 'Ulster'),
      cities: [
        city('Donegal', '多尼戈尔', 'F92'),
        city('Monaghan', '莫纳亨', 'H18'),
      ],
    },
  },
} satisfies CountryData
