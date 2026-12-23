import type { CountryData } from './types'
import { city, text } from './helpers'

export const ZA_COUNTRY = {
  code: 'za',
  names: text('South Africa', '南非', 'South Africa'),
  iso2: 'ZA',
  postalRule: 'za-postal4',
  phoneRule: 'za',
  identityRule: 'za-id',
  passportRule: 'za',
  addressFormat: 'za',
  streets: [
    'Church Street',
    'Long Street',
    'Main Road',
    'Vilakazi Street',
    'Beach Road',
    'Nelson Mandela Drive',
    'Jan Smuts Avenue',
    'Voortrekker Road',
  ],
  firstNames: ['Thabo', 'Nomvula', 'Sipho', 'Lerato', 'Johan', 'Zanele', 'Pieter', 'Naledi', 'Musa', 'Anelisa'],
  lastNames: [
    'Nkosi',
    'Dlamini',
    'Botha',
    'Smith',
    'Mokoena',
    'Naidoo',
    'Van der Merwe',
    'Khumalo',
    'Jacobs',
    'Mahlangu',
  ],
  phoneAreaCodes: ['11', '21', '31', '41', '51', '15'],
  regions: {
    GP: {
      code: 'GP',
      names: text('Gauteng', '豪登省', 'Gauteng'),
      cities: [
        city('Johannesburg', '约翰内斯堡', '20'),
        city('Pretoria', '比勒陀利亚', '00'),
      ],
    },
    WC: {
      code: 'WC',
      names: text('Western Cape', '西开普省', 'Western Cape'),
      cities: [
        city('Cape Town', '开普敦', '80'),
        city('Stellenbosch', '斯泰伦博斯', '76'),
      ],
    },
    KZN: {
      code: 'KZN',
      names: text('KwaZulu-Natal', '夸祖鲁-纳塔尔省', 'KwaZulu-Natal'),
      cities: [
        city('Durban', '德班', '40'),
        city('Pietermaritzburg', '彼得马里茨堡', '32'),
      ],
    },
    EC: {
      code: 'EC',
      names: text('Eastern Cape', '东开普省', 'Eastern Cape'),
      cities: [
        city('Port Elizabeth', '伊丽莎白港', '60'),
        city('East London', '东伦敦', '52'),
      ],
    },
    FS: {
      code: 'FS',
      names: text('Free State', '自由邦省', 'Free State'),
      cities: [
        city('Bloemfontein', '布隆方丹', '93'),
        city('Welkom', '韦尔科姆', '94'),
      ],
    },
    LP: {
      code: 'LP',
      names: text('Limpopo', '林波波省', 'Limpopo'),
      cities: [
        city('Polokwane', '波罗克瓦尼', '07'),
        city('Tzaneen', '察嫩', '08'),
      ],
    },
  },
} satisfies CountryData
