import type { CountryData } from './types'
import { city, text } from './helpers'

export const IT_COUNTRY = {
  code: 'it',
  names: text('Italy', '意大利', 'Italia'),
  iso2: 'IT',
  postalRule: 'it-postal5',
  phoneRule: 'it',
  identityRule: 'it-cf',
  passportRule: 'it',
  addressFormat: 'it',
  streets: [
    'Via Roma',
    'Via Milano',
    'Via Dante',
    'Corso Vittorio Emanuele',
    'Via Garibaldi',
    'Via Mazzini',
    'Via Verdi',
    'Via Leonardo da Vinci',
    'Piazza del Duomo',
    'Viale Europa',
  ],
  firstNames: [
    'Marco',
    'Luca',
    'Alessandro',
    'Andrea',
    'Francesco',
    'Giulia',
    'Chiara',
    'Sara',
    'Elena',
    'Martina',
  ],
  lastNames: [
    'Rossi',
    'Bianchi',
    'Ferrari',
    'Esposito',
    'Romano',
    'Colombo',
    'Ricci',
    'Marino',
    'Greco',
    'Gallo',
  ],
  phoneAreaCodes: ['02', '06', '011', '051', '055', '081', '091'],
  regions: {
    LOM: {
      code: 'LOM',
      names: text('Lombardy', '伦巴第', 'Lombardia'),
      cities: [
        city('Milan', '米兰', '201', { native: 'Milano' }),
        city('Bergamo', '贝加莫', '241'),
      ],
    },
    LAZ: {
      code: 'LAZ',
      names: text('Lazio', '拉齐奥', 'Lazio'),
      cities: [
        city('Rome', '罗马', '001', { native: 'Roma' }),
        city('Viterbo', '维泰博', '011'),
      ],
    },
    TOS: {
      code: 'TOS',
      names: text('Tuscany', '托斯卡纳', 'Toscana'),
      cities: [
        city('Florence', '佛罗伦萨', '501', { native: 'Firenze' }),
        city('Pisa', '比萨', '561'),
      ],
    },
    VEN: {
      code: 'VEN',
      names: text('Veneto', '威尼托', 'Veneto'),
      cities: [
        city('Venice', '威尼斯', '301', { native: 'Venezia' }),
        city('Verona', '维罗纳', '371'),
      ],
    },
    EMR: {
      code: 'EMR',
      names: text('Emilia-Romagna', '艾米利亚-罗马涅', 'Emilia-Romagna'),
      cities: [
        city('Bologna', '博洛尼亚', '401'),
        city('Parma', '帕尔马', '431'),
      ],
    },
    PIE: {
      code: 'PIE',
      names: text('Piedmont', '皮埃蒙特', 'Piemonte'),
      cities: [
        city('Turin', '都灵', '101', { native: 'Torino' }),
        city('Novara', '诺瓦拉', '281'),
      ],
    },
    CAM: {
      code: 'CAM',
      names: text('Campania', '坎帕尼亚', 'Campania'),
      cities: [
        city('Naples', '那不勒斯', '801', { native: 'Napoli' }),
        city('Salerno', '萨莱诺', '841'),
      ],
    },
    SIC: {
      code: 'SIC',
      names: text('Sicily', '西西里', 'Sicilia'),
      cities: [
        city('Palermo', '巴勒莫', '901'),
        city('Catania', '卡塔尼亚', '951'),
      ],
    },
  },
} satisfies CountryData
