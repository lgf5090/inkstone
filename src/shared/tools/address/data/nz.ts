import type { CountryData } from './types'
import { city, text } from './helpers'

export const NZ_COUNTRY = {
  code: 'nz',
  names: text('New Zealand', '新西兰', 'New Zealand'),
  iso2: 'NZ',
  postalRule: 'nz-postal4',
  phoneRule: 'nz',
  identityRule: 'nz-id',
  passportRule: 'nz',
  addressFormat: 'nz',
  streets: [
    'Queen Street',
    'Karangahape Road',
    'Cuba Street',
    'Lambton Quay',
    'Riccarton Road',
    'Victoria Street',
    'Ponsonby Road',
    'Devon Street',
  ],
  firstNames: ['Oliver', 'Charlotte', 'Liam', 'Isla', 'Noah', 'Amelia', 'Jack', 'Ruby', 'James', 'Ella'],
  lastNames: [
    'Smith',
    'Wilson',
    'Williams',
    'Brown',
    'Taylor',
    'Jones',
    'Anderson',
    'Thompson',
    'Clark',
    'Campbell',
  ],
  phoneAreaCodes: ['9', '4', '3', '7', '6', '5'],
  regions: {
    AUK: {
      code: 'AUK',
      names: text('Auckland', '奥克兰大区', 'Auckland'),
      cities: [
        city('Auckland', '奥克兰', '10'),
        city('Manukau', '马努考', '21'),
      ],
    },
    WGN: {
      code: 'WGN',
      names: text('Wellington', '惠灵顿大区', 'Wellington'),
      cities: [
        city('Wellington', '惠灵顿', '60'),
        city('Lower Hutt', '下哈特', '50'),
      ],
    },
    CAN: {
      code: 'CAN',
      names: text('Canterbury', '坎特伯雷大区', 'Canterbury'),
      cities: [
        city('Christchurch', '基督城', '80'),
        city('Timaru', '蒂马鲁', '79'),
      ],
    },
    WKO: {
      code: 'WKO',
      names: text('Waikato', '怀卡托大区', 'Waikato'),
      cities: [
        city('Hamilton', '汉密尔顿', '32'),
        city('Taupō', '陶波', '33'),
      ],
    },
    OTA: {
      code: 'OTA',
      names: text('Otago', '奥塔哥大区', 'Otago'),
      cities: [
        city('Dunedin', '达尼丁', '90'),
        city('Queenstown', '皇后镇', '93'),
      ],
    },
    BOP: {
      code: 'BOP',
      names: text('Bay of Plenty', '丰盛湾大区', 'Bay of Plenty'),
      cities: [
        city('Tauranga', '陶朗加', '31'),
        city('Rotorua', '罗托鲁瓦', '30'),
      ],
    },
  },
} satisfies CountryData
