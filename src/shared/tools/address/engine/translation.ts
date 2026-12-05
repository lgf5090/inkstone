import type { AddressCountryCode } from '../types'
import type { CityData, CountryData, DistrictData, RegionData } from '../data/types'
import { formatFullAddress, formatStreet } from './format'

interface StreetTranslations {
  en?: Readonly<Record<string, string>>
  zh?: Readonly<Record<string, string>>
}

/** Static street translations for the finite street pools; Latin-script countries need none. */
const STREET_TRANSLATIONS: Partial<Record<AddressCountryCode, StreetTranslations>> = {
  cn: {
    en: {
      中山路: 'Zhongshan Road',
      人民路: 'Renmin Road',
      建设路: 'Jianshe Road',
      解放路: 'Jiefang Road',
      长江路: 'Changjiang Road',
      和平路: 'Heping Road',
      文化路: 'Wenhua Road',
      新华路: 'Xinhua Road',
      幸福街: 'Xingfu Street',
      光明路: 'Guangming Road',
    },
  },
  tw: {
    en: {
      忠孝東路: 'Zhongxiao East Road',
      中山路: 'Zhongshan Road',
      信義路: 'Xinyi Road',
      仁愛路: "Ren'ai Road",
      和平東路: 'Heping East Road',
      中華路: 'Zhonghua Road',
      民生路: 'Minsheng Road',
      復興路: 'Fuxing Road',
      建國路: 'Jianguo Road',
      南京東路: 'Nanjing East Road',
    },
    zh: {
      忠孝東路: '忠孝东路',
      中山路: '中山路',
      信義路: '信义路',
      仁愛路: '仁爱路',
      和平東路: '和平东路',
      中華路: '中华路',
      民生路: '民生路',
      復興路: '复兴路',
      建國路: '建国路',
      南京東路: '南京东路',
    },
  },
  jp: {
    en: {
      中央通り: 'Chuo-dori',
      桜通り: 'Sakura-dori',
      本町通り: 'Honmachi-dori',
      銀座通り: 'Ginza-dori',
      表参道: 'Omotesando',
      青山通り: 'Aoyama-dori',
      平和通り: 'Heiwa-dori',
      朝日通り: 'Asahi-dori',
      栄通り: 'Sakae-dori',
      花園通り: 'Hanazono-dori',
    },
  },
  kr: {
    en: {
      세종대로: 'Sejong-daero',
      테헤란로: 'Teheran-ro',
      강남대로: 'Gangnam-daero',
      종로: 'Jongno',
      을지로: 'Euljiro',
      충정로: 'Chungjeong-ro',
      한강대로: 'Hangang-daero',
      도산대로: 'Dosan-daero',
      반포대로: 'Banpo-daero',
      올림픽로: 'Olympic-ro',
    },
  },
  th: {
    en: {
      'ถนนสุขุมวิท': 'Sukhumvit Road',
      'ถนนสีลม': 'Silom Road',
      'ถนนพระรามที่ 1': 'Rama I Road',
      'ถนนรัชดาภิเษก': 'Ratchadaphisek Road',
      'ถนนเพชรบุรี': 'Phetchaburi Road',
      'ถนนพหลโยธิน': 'Phahonyothin Road',
      'ถนนนิมมานเหมินท์': 'Nimmanhaemin Road',
      'ถนนท่าแพ': 'Tha Phae Road',
      'ถนนเจริญกรุง': 'Charoen Krung Road',
      'ถนนอโศก': 'Asok Road',
    },
  },
  vn: {
    en: {
      'Đường Nguyễn Huệ': 'Nguyen Hue Street',
      'Đường Lê Lợi': 'Le Loi Street',
      'Đường Trần Hưng Đạo': 'Tran Hung Dao Street',
      'Đường Hai Bà Trưng': 'Hai Ba Trung Street',
      'Đường Lý Thường Kiệt': 'Ly Thuong Kiet Street',
      'Đường Nguyễn Trãi': 'Nguyen Trai Street',
      'Đường Phạm Văn Đồng': 'Pham Van Dong Street',
      'Đường Võ Văn Kiệt': 'Vo Van Kiet Street',
      'Đường Điện Biên Phủ': 'Dien Bien Phu Street',
      'Đường Cách Mạng Tháng Tám': 'Cach Mang Thang Tam Street',
    },
  },
}

/** Romanized city names for data files whose `en` label is still the local script. */
const CITY_TRANSLATIONS: Partial<Record<AddressCountryCode, Readonly<Record<string, string>>>> = {
  hk: {
    中环: 'Central',
    湾仔: 'Wan Chai',
    铜锣湾: 'Causeway Bay',
    北角: 'North Point',
    鲗鱼涌: 'Quarry Bay',
    西环: 'Sai Wan',
    香港仔: 'Aberdeen',
    赤柱: 'Stanley',
    尖沙咀: 'Tsim Sha Tsui',
    旺角: 'Mong Kok',
    观塘: 'Kwun Tong',
    深水埗: 'Sham Shui Po',
    九龙城: 'Kowloon City',
    黄大仙: 'Wong Tai Sin',
    油麻地: 'Yau Ma Tei',
    红磡: 'Hung Hom',
    沙田: 'Sha Tin',
    荃湾: 'Tsuen Wan',
    屯门: 'Tuen Mun',
    元朗: 'Yuen Long',
    大埔: 'Tai Po',
    葵涌: 'Kwai Chung',
    将军澳: 'Tseung Kwan O',
    离岛: 'Outlying Islands',
    北区: 'North District',
  },
  jp: {
    新宿区: 'Shinjuku',
    渋谷区: 'Shibuya',
    世田谷区: 'Setagaya',
    港区: 'Minato',
    練馬区: 'Nerima',
    大阪市: 'Osaka',
    堺市: 'Sakai',
    東大阪市: 'Higashiosaka',
    豊中市: 'Toyonaka',
    吹田市: 'Suita',
    京都市: 'Kyoto',
    宇治市: 'Uji',
    亀岡市: 'Kameoka',
    長岡京市: 'Nagaokakyo',
    舞鶴市: 'Maizuru',
    横浜市: 'Yokohama',
    川崎市: 'Kawasaki',
    相模原市: 'Sagamihara',
    藤沢市: 'Fujisawa',
    横須賀市: 'Yokosuka',
    名古屋市: 'Nagoya',
    豊田市: 'Toyota',
    岡崎市: 'Okazaki',
    一宮市: 'Ichinomiya',
    豊橋市: 'Toyohashi',
    福岡市: 'Fukuoka',
    北九州市: 'Kitakyushu',
    久留米市: 'Kurume',
    飯塚市: 'Iizuka',
    大牟田市: 'Omuta',
    札幌市: 'Sapporo',
    旭川市: 'Asahikawa',
    函館市: 'Hakodate',
    小樽市: 'Otaru',
    帯広市: 'Obihiro',
    神戸市: 'Kobe',
    姫路市: 'Himeji',
    西宮市: 'Nishinomiya',
    尼崎市: 'Amagasaki',
    明石市: 'Akashi',
  },
}

function translatedCityName(country: AddressCountryCode, city: CityData): string {
  return CITY_TRANSLATIONS[country]?.[city.names.en] ?? city.names.en
}

export interface AddressTranslationContext {
  country: CountryData
  region: RegionData
  city: CityData
  district?: DistrictData
  streetName: string
  houseNumber: number
  zip: string
}

function translateStreet(country: AddressCountryCode, street: string, language: 'en' | 'zh'): string {
  return STREET_TRANSLATIONS[country]?.[language]?.[street] ?? street
}

function englishAddress(
  context: AddressTranslationContext,
  street: string,
  city: string,
  district: string | undefined,
  region: string,
  country: string,
): string {
  const code = context.country.code
  switch (code) {
    case 'cn':
    case 'tw':
    case 'kr':
    case 'th':
    case 'ph':
    case 'vn': {
      const cityRegion = city === region ? city : `${city}, ${region}`
      return `${street}\n${district ? `${district}, ` : ''}${cityRegion} ${context.zip}\n${country}`
    }
    case 'jp':
      return `${street}\n${city}, ${region} ${context.zip}\n${country}`
    default:
      return formatFullAddress({
        country: code,
        street,
        city,
        district,
        regionCode: context.region.code,
        regionName: region,
        zip: context.zip,
        countryName: country,
      })
  }
}

/**
 * Builds the English and Chinese renderings of the same generated address.
 * Place names come from the country data; streets use the static pool above.
 */
export function buildTranslatedAddresses(context: AddressTranslationContext): {
  translatedAddress: string
  translatedAddressZh: string
} {
  const { country, region, city, district, streetName, houseNumber, zip } = context
  const code = country.code
  const streetEn = `${houseNumber} ${translateStreet(code, streetName, 'en')}`
  const streetZh = formatStreet(code, translateStreet(code, streetName, 'zh'), houseNumber)

  const cityNameEn = translatedCityName(code, city)

  if (code === 'hk') {
    return {
      translatedAddress: `${streetEn}\n${district ? `${district.names.en}, ` : ''}${cityNameEn}, ${region.names.en}\n${country.names.en}`,
      translatedAddressZh: `香港${city.names.zhCN}${district?.names.zhCN ?? ''}${streetZh}\n${country.names.zhCN}`,
    }
  }

  const translatedAddress = englishAddress(
    context,
    streetEn,
    cityNameEn,
    district?.names.en,
    region.names.en,
    country.names.en,
  )
  const translatedAddressZhBase = formatFullAddress({
    country: code,
    street: streetZh,
    city: city.names.zhCN,
    district: district?.names.zhCN,
    regionCode: region.code,
    regionName: region.names.zhCN,
    zip,
    countryName: country.names.zhCN,
  })
  const translatedAddressZh =
    code === 'jp' ? `${translatedAddressZhBase}\n${country.names.zhCN}` : translatedAddressZhBase
  return { translatedAddress, translatedAddressZh }
}
