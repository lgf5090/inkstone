import type { CountryData } from './types'
import { city, text } from './helpers'

export const AR_COUNTRY = {
  code: 'ar',
  names: text('Argentina', '阿根廷', 'Argentina'),
  iso2: 'AR',
  postalRule: 'ar-cpa',
  phoneRule: 'ar',
  identityRule: 'ar-dni',
  passportRule: 'ar',
  addressFormat: 'ar',
  streets: [
    'Avenida 9 de Julio',
    'Avenida Corrientes',
    'Avenida Santa Fe',
    'Avenida Rivadavia',
    'Avenida Belgrano',
    'Calle Florida',
    'Avenida Callao',
    'Avenida Libertador',
    'Calle Lavalle',
    'Avenida San Martín',
  ],
  firstNames: ['Juan', 'Martín', 'Santiago', 'Matías', 'Nicolás', 'María', 'Sofía', 'Valentina', 'Camila', 'Lucía'],
  lastNames: [
    'González',
    'Rodríguez',
    'Fernández',
    'López',
    'Martínez',
    'Pérez',
    'Gómez',
    'Díaz',
    'Álvarez',
    'Romero',
  ],
  phoneAreaCodes: ['11', '341', '351', '261', '387', '299'],
  regions: {
    BUE: {
      code: 'BUE',
      names: text('Buenos Aires Province', '布宜诺斯艾利斯省', 'Provincia de Buenos Aires'),
      cities: [
        city('La Plata', '拉普拉塔', 'B1900'),
        city('Mar del Plata', '马德普拉塔', 'B7600'),
      ],
    },
    CABA: {
      code: 'CABA',
      names: text('Autonomous City of Buenos Aires', '布宜诺斯艾利斯自治市', 'Ciudad Autónoma de Buenos Aires'),
      cities: [
        city('Buenos Aires', '布宜诺斯艾利斯', 'C1000', { addressAlias: 'Capital Federal' }),
        city('Belgrano', '贝尔格拉诺', 'C1426'),
      ],
    },
    COR: {
      code: 'COR',
      names: text('Córdoba', '科尔多瓦省', 'Córdoba'),
      cities: [
        city('Córdoba', '科尔多瓦', 'X5000'),
        city('Villa Carlos Paz', '卡洛斯帕斯镇', 'X5152'),
      ],
    },
    SFE: {
      code: 'SFE',
      names: text('Santa Fe', '圣菲省', 'Santa Fe'),
      cities: [
        city('Rosario', '罗萨里奥', 'S2000'),
        city('Santa Fe', '圣菲', 'S3000'),
      ],
    },
    MZA: {
      code: 'MZA',
      names: text('Mendoza', '门多萨省', 'Mendoza'),
      cities: [
        city('Mendoza', '门多萨', 'M5500'),
        city('San Rafael', '圣拉斐尔', 'M5600'),
      ],
    },
    SAL: {
      code: 'SAL',
      names: text('Salta', '萨尔塔省', 'Salta'),
      cities: [
        city('Salta', '萨尔塔', 'A4400'),
        city('San Ramón de la Nueva Orán', '圣拉蒙', 'A4440'),
      ],
    },
    TUC: {
      code: 'TUC',
      names: text('Tucumán', '图库曼省', 'Tucumán'),
      cities: [
        city('San Miguel de Tucumán', '图库曼', 'T4000'),
        city('Yerba Buena', '耶尔巴布埃纳', 'T4107'),
      ],
    },
    RNE: {
      code: 'RNE',
      names: text('Río Negro', '内格罗河省', 'Río Negro'),
      cities: [
        city('San Carlos de Bariloche', '巴里洛切', 'R8400'),
        city('Viedma', '别德马', 'R8500'),
      ],
    },
  },
} satisfies CountryData
