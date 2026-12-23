import type { CountryData } from './types'
import { city, text } from './helpers'

export const IN_COUNTRY = {
  code: 'in',
  names: text('India', '印度', 'India'),
  iso2: 'IN',
  postalRule: 'in-postal6',
  phoneRule: 'in',
  identityRule: 'in-id',
  passportRule: 'in',
  addressFormat: 'in',
  streets: [
    'MG Road',
    'Connaught Place',
    'Linking Road',
    'Brigade Road',
    'Anna Salai',
    'Park Street',
    'Banjara Hills',
    'Residency Road',
  ],
  firstNames: ['Aarav', 'Priya', 'Rohan', 'Ananya', 'Arjun', 'Kavya', 'Vikram', 'Sneha', 'Rahul', 'Pooja'],
  lastNames: [
    'Sharma',
    'Patel',
    'Singh',
    'Kumar',
    'Reddy',
    'Nair',
    'Iyer',
    'Gupta',
    'Verma',
    'Rao',
  ],
  phoneAreaCodes: ['11', '22', '80', '44', '33', '40'],
  regions: {
    DL: {
      code: 'DL',
      names: text('Delhi', '德里', 'Delhi'),
      cities: [
        city('New Delhi', '新德里', '110'),
        city('Dwarka', '德瓦卡', '110'),
      ],
    },
    MH: {
      code: 'MH',
      names: text('Maharashtra', '马哈拉施特拉邦', 'Maharashtra'),
      cities: [
        city('Mumbai', '孟买', '400'),
        city('Pune', '浦那', '411'),
      ],
    },
    KA: {
      code: 'KA',
      names: text('Karnataka', '卡纳塔克邦', 'Karnataka'),
      cities: [
        city('Bengaluru', '班加罗尔', '560'),
        city('Mysuru', '迈苏尔', '570'),
      ],
    },
    TN: {
      code: 'TN',
      names: text('Tamil Nadu', '泰米尔纳德邦', 'Tamil Nadu'),
      cities: [
        city('Chennai', '金奈', '600'),
        city('Coimbatore', '哥印拜陀', '641'),
      ],
    },
    WB: {
      code: 'WB',
      names: text('West Bengal', '西孟加拉邦', 'West Bengal'),
      cities: [
        city('Kolkata', '加尔各答', '700'),
        city('Howrah', '豪拉', '711'),
      ],
    },
    TG: {
      code: 'TG',
      names: text('Telangana', '特伦甘纳邦', 'Telangana'),
      cities: [
        city('Hyderabad', '海得拉巴', '500'),
        city('Warangal', '瓦朗加尔', '506'),
      ],
    },
  },
} satisfies CountryData
