import type { CountryData } from './types'
import { city, text } from './helpers'

export const CH_COUNTRY = {
  code: 'ch',
  names: text('Switzerland', '瑞士', 'Schweiz'),
  iso2: 'CH',
  postalRule: 'ch-postal4',
  phoneRule: 'ch',
  identityRule: 'ch-id',
  passportRule: 'ch',
  addressFormat: 'ch',
  streets: [
    'Bahnhofstrasse',
    'Limmatquai',
    'Rue du Rhône',
    'Rue de la Paix',
    'Bundesplatz',
    'Avenue de la Gare',
    'Marktgasse',
    'Seestrasse',
  ],
  firstNames: ['Luca', 'Emma', 'Noah', 'Mia', 'Leon', 'Hannah', 'Jonas', 'Laura', 'David', 'Nina'],
  lastNames: [
    'Müller',
    'Meier',
    'Schmid',
    'Keller',
    'Weber',
    'Huber',
    'Schneider',
    'Meyer',
    'Steiner',
    'Fischer',
  ],
  phoneAreaCodes: ['44', '21', '31', '22', '61', '91'],
  regions: {
    ZH: {
      code: 'ZH',
      names: text('Zurich', '苏黎世州', 'Zürich'),
      cities: [
        city('Zurich', '苏黎世', '80'),
        city('Winterthur', '温特图尔', '84'),
      ],
    },
    GE: {
      code: 'GE',
      names: text('Geneva', '日内瓦州', 'Genève'),
      cities: [
        city('Geneva', '日内瓦', '12'),
        city('Carouge', '卡鲁日', '12'),
      ],
    },
    BE: {
      code: 'BE',
      names: text('Bern', '伯尔尼州', 'Bern'),
      cities: [
        city('Bern', '伯尔尼', '30'),
        city('Thun', '图恩', '36'),
      ],
    },
    VD: {
      code: 'VD',
      names: text('Vaud', '沃州', 'Vaud'),
      cities: [
        city('Lausanne', '洛桑', '10'),
        city('Montreux', '蒙特勒', '18'),
      ],
    },
    BS: {
      code: 'BS',
      names: text('Basel-Stadt', '巴塞尔城市州', 'Basel-Stadt'),
      cities: [
        city('Basel', '巴塞尔', '40'),
        city('Riehen', '里恩', '41'),
      ],
    },
    TI: {
      code: 'TI',
      names: text('Ticino', '提契诺州', 'Ticino'),
      cities: [
        city('Lugano', '卢加诺', '69'),
        city('Bellinzona', '贝林佐纳', '65'),
      ],
    },
  },
} satisfies CountryData
