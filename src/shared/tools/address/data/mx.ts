import type { CountryData } from './types'
import { city, text } from './helpers'

export const MX_COUNTRY = {
  code: 'mx',
  names: text('Mexico', '墨西哥', 'México'),
  iso2: 'MX',
  postalRule: 'mx-postal5',
  phoneRule: 'mx',
  identityRule: 'mx-id',
  passportRule: 'mx',
  addressFormat: 'mx',
  streets: [
    'Avenida Reforma',
    'Calle Madero',
    'Avenida Juárez',
    'Calle Hidalgo',
    'Avenida Insurgentes',
    'Calle Morelos',
    'Calle Allende',
    'Avenida Universidad',
  ],
  firstNames: ['Santiago', 'María', 'Diego', 'Sofía', 'Juan', 'Valentina', 'Luis', 'Camila', 'Carlos', 'Fernanda'],
  lastNames: [
    'Hernández',
    'García',
    'Martínez',
    'López',
    'González',
    'Pérez',
    'Rodríguez',
    'Sánchez',
    'Ramírez',
    'Torres',
  ],
  phoneAreaCodes: ['55', '33', '81', '22', '99', '44'],
  regions: {
    CMX: {
      code: 'CMX',
      names: text('Mexico City', '墨西哥城', 'Ciudad de México'),
      cities: [
        city('Mexico City', '墨西哥城', '060'),
        city('Iztapalapa', '伊斯塔帕拉帕', '090'),
      ],
    },
    JAL: {
      code: 'JAL',
      names: text('Jalisco', '哈利斯科州', 'Jalisco'),
      cities: [
        city('Guadalajara', '瓜达拉哈拉', '441'),
        city('Zapopan', '萨波潘', '450'),
      ],
    },
    NL: {
      code: 'NL',
      names: text('Nuevo León', '新莱昂州', 'Nuevo León'),
      cities: [
        city('Monterrey', '蒙特雷', '640'),
        city('Guadalupe', '瓜达卢佩', '671'),
      ],
    },
    PUE: {
      code: 'PUE',
      names: text('Puebla', '普埃布拉州', 'Puebla'),
      cities: [
        city('Puebla', '普埃布拉', '720'),
        city('Tehuacán', '特瓦坎', '757'),
      ],
    },
    YUC: {
      code: 'YUC',
      names: text('Yucatán', '尤卡坦州', 'Yucatán'),
      cities: [
        city('Mérida', '梅里达', '970'),
        city('Valladolid', '巴利亚多利德', '977'),
      ],
    },
    QRO: {
      code: 'QRO',
      names: text('Querétaro', '克雷塔罗州', 'Querétaro'),
      cities: [
        city('Santiago de Querétaro', '克雷塔罗', '760'),
        city('San Juan del Río', '圣胡安德尔里奥', '768'),
      ],
    },
  },
} satisfies CountryData
