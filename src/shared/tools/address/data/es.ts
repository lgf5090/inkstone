import type { CountryData } from './types'
import { city, text } from './helpers'

export const ES_COUNTRY = {
  code: 'es',
  names: text('Spain', '西班牙', 'España'),
  iso2: 'ES',
  postalRule: 'es-postal5',
  phoneRule: 'es',
  identityRule: 'es-dni',
  passportRule: 'es',
  addressFormat: 'es',
  streets: [
    'Calle Mayor',
    'Calle Alcalá',
    'Gran Vía',
    'Paseo de la Castellana',
    'Calle de Sevilla',
    'Avenida de América',
    'Calle Real',
    'Plaza de España',
    'Calle del Sol',
    'Rambla de Cataluña',
  ],
  firstNames: [
    'Antonio',
    'José',
    'Manuel',
    'Francisco',
    'David',
    'María',
    'Carmen',
    'Ana',
    'Laura',
    'Lucía',
  ],
  lastNames: [
    'García',
    'Rodríguez',
    'González',
    'Fernández',
    'López',
    'Martínez',
    'Sánchez',
    'Pérez',
    'Gómez',
    'Martín',
  ],
  phoneAreaCodes: ['91', '93', '95', '96', '98', '94'],
  regions: {
    MAD: {
      code: 'MAD',
      names: text('Community of Madrid', '马德里自治区', 'Comunidad de Madrid'),
      cities: [
        city('Madrid', '马德里', '280'),
        city('Alcalá de Henares', '埃纳雷斯堡', '288'),
      ],
    },
    CAT: {
      code: 'CAT',
      names: text('Catalonia', '加泰罗尼亚', 'Catalunya'),
      cities: [
        city('Barcelona', '巴塞罗那', '080'),
        city('Girona', '赫罗纳', '170'),
      ],
    },
    AND: {
      code: 'AND',
      names: text('Andalusia', '安达卢西亚', 'Andalucía'),
      cities: [
        city('Seville', '塞维利亚', '410', { native: 'Sevilla' }),
        city('Málaga', '马拉加', '290'),
      ],
    },
    VAL: {
      code: 'VAL',
      names: text('Valencian Community', '瓦伦西亚自治区', 'Comunitat Valenciana'),
      cities: [
        city('Valencia', '瓦伦西亚', '460', { native: 'València' }),
        city('Alicante', '阿利坎特', '030', { native: 'Alacant' }),
      ],
    },
    PVA: {
      code: 'PVA',
      names: text('Basque Country', '巴斯克自治区', 'Euskadi'),
      cities: [
        city('Bilbao', '毕尔巴鄂', '480', { native: 'Bilbo' }),
        city('San Sebastián', '圣塞瓦斯蒂安', '200', { native: 'Donostia' }),
      ],
    },
    GAL: {
      code: 'GAL',
      names: text('Galicia', '加利西亚', 'Galicia'),
      cities: [
        city('Vigo', '维戈', '362'),
        city('A Coruña', '拉科鲁尼亚', '150'),
      ],
    },
    CYL: {
      code: 'CYL',
      names: text('Castile and León', '卡斯蒂利亚-莱昂', 'Castilla y León'),
      cities: [
        city('Valladolid', '巴利亚多利德', '470'),
        city('Salamanca', '萨拉曼卡', '370'),
      ],
    },
    CAN: {
      code: 'CAN',
      names: text('Canary Islands', '加那利群岛', 'Canarias'),
      cities: [
        city('Las Palmas', '拉斯帕尔马斯', '350'),
        city('Santa Cruz de Tenerife', '圣克鲁斯-德特内里费', '380'),
      ],
    },
  },
} satisfies CountryData
