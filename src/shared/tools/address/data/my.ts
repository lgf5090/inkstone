import type { CountryData } from './types'
import { city, text } from './helpers'

export const MY_COUNTRY = {
  code: 'my',
  names: text('Malaysia', '马来西亚', 'Malaysia'),
  iso2: 'MY',
  postalRule: 'my-postal5',
  phoneRule: 'my',
  identityRule: 'mykad',
  passportRule: 'my',
  addressFormat: 'my',
  streets: [
    'Jalan Ampang',
    'Jalan Bukit Bintang',
    'Jalan Sultan Ismail',
    'Jalan Tun Razak',
    'Jalan Merdeka',
    'Jalan Masjid India',
    'Jalan Petaling',
    'Jalan Ipoh',
    'Jalan Gurney',
    'Jalan Laksamana',
  ],
  firstNames: ['Ahmad', 'Muhammad', 'Aiman', 'Hakim', 'Faiz', 'Siti', 'Nurul', 'Aisyah', 'Farah', 'Hana'],
  lastNames: [
    'bin Abdullah',
    'bin Ismail',
    'bin Hassan',
    'bin Ahmad',
    'bin Yusof',
    'binti Abdullah',
    'binti Ismail',
    'binti Hassan',
    'binti Ahmad',
    'binti Yusof',
  ],
  phoneAreaCodes: ['3', '4', '5', '6', '7', '9'],
  regions: {
    SGR: {
      code: 'SGR',
      names: text('Selangor', '雪兰莪', 'Selangor'),
      cities: [
        city('Shah Alam', '莎阿南', '400'),
        city('Petaling Jaya', '八打灵再也', '473'),
      ],
    },
    KUL: {
      code: 'KUL',
      names: text('Kuala Lumpur', '吉隆坡', 'Kuala Lumpur'),
      cities: [
        city('Kuala Lumpur', '吉隆坡', '500'),
        city('Cheras', '蕉赖', '560'),
      ],
    },
    PNG: {
      code: 'PNG',
      names: text('Penang', '槟城', 'Pulau Pinang'),
      cities: [
        city('George Town', '乔治市', '100'),
        city('Butterworth', '北海', '120'),
      ],
    },
    JHR: {
      code: 'JHR',
      names: text('Johor', '柔佛', 'Johor'),
      cities: [
        city('Johor Bahru', '新山', '800'),
        city('Batu Pahat', '峇株巴辖', '830'),
      ],
    },
    PRK: {
      code: 'PRK',
      names: text('Perak', '霹雳', 'Perak'),
      cities: [
        city('Ipoh', '怡保', '300'),
        city('Taiping', '太平', '340'),
      ],
    },
    SBH: {
      code: 'SBH',
      names: text('Sabah', '沙巴', 'Sabah'),
      cities: [
        city('Kota Kinabalu', '亚庇', '880'),
        city('Sandakan', '山打根', '900'),
      ],
    },
    SWK: {
      code: 'SWK',
      names: text('Sarawak', '砂拉越', 'Sarawak'),
      cities: [
        city('Kuching', '古晋', '930'),
        city('Miri', '美里', '980'),
      ],
    },
    MLK: {
      code: 'MLK',
      names: text('Malacca', '马六甲', 'Melaka'),
      cities: [
        city('Malacca City', '马六甲市', '750', { native: 'Bandaraya Melaka' }),
        city('Ayer Keroh', '爱极乐', '754'),
      ],
    },
  },
} satisfies CountryData
