import type { CountryData } from './types'
import { city, text } from './helpers'

export const ID_COUNTRY = {
  code: 'id',
  names: text('Indonesia', '印度尼西亚', 'Indonesia'),
  iso2: 'ID',
  postalRule: 'id-postal5',
  phoneRule: 'id',
  identityRule: 'id-id',
  passportRule: 'id',
  addressFormat: 'id',
  streets: [
    'Jalan Sudirman',
    'Jalan Thamrin',
    'Jalan Merdeka',
    'Jalan Gatot Subroto',
    'Jalan Diponegoro',
    'Jalan Ahmad Yani',
    'Jalan Braga',
    'Jalan Malioboro',
  ],
  firstNames: ['Budi', 'Siti', 'Andi', 'Dewi', 'Rudi', 'Putri', 'Agus', 'Rina', 'Joko', 'Ayu'],
  lastNames: [
    'Santoso',
    'Wijaya',
    'Pratama',
    'Hidayat',
    'Setiawan',
    'Kusuma',
    'Saputra',
    'Lestari',
    'Nugroho',
    'Susanto',
  ],
  phoneAreaCodes: ['21', '22', '24', '31', '36', '61'],
  regions: {
    JK: {
      code: 'JK',
      names: text('Jakarta', '雅加达首都特区', 'Jakarta'),
      cities: [
        city('Jakarta', '雅加达', '101'),
        city('South Jakarta', '南雅加达', '121'),
      ],
    },
    JB: {
      code: 'JB',
      names: text('West Java', '西爪哇省', 'Jawa Barat'),
      cities: [
        city('Bandung', '万隆', '401'),
        city('Bekasi', '勿加泗', '171'),
      ],
    },
    JT: {
      code: 'JT',
      names: text('Central Java', '中爪哇省', 'Jawa Tengah'),
      cities: [
        city('Semarang', '三宝垄', '501'),
        city('Surakarta', '梭罗', '571'),
      ],
    },
    JI: {
      code: 'JI',
      names: text('East Java', '东爪哇省', 'Jawa Timur'),
      cities: [
        city('Surabaya', '泗水', '601'),
        city('Malang', '玛琅', '651'),
      ],
    },
    BA: {
      code: 'BA',
      names: text('Bali', '巴厘省', 'Bali'),
      cities: [
        city('Denpasar', '登巴萨', '801'),
        city('Singaraja', '辛加拉惹', '811'),
      ],
    },
    SU: {
      code: 'SU',
      names: text('North Sumatra', '北苏门答腊省', 'Sumatera Utara'),
      cities: [
        city('Medan', '棉兰', '201'),
        city('Binjai', '宾贾伊', '207'),
      ],
    },
  },
} satisfies CountryData
