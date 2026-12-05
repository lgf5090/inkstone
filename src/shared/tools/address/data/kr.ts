import type { CountryData } from './types'
import { city, district, text } from './helpers'

export const KR_COUNTRY = {
  code: 'kr',
  names: text('South Korea', '韩国', '대한민국'),
  iso2: 'KR',
  postalRule: 'kr-postal5',
  phoneRule: 'kr',
  identityRule: 'kr-rrn',
  passportRule: 'kr',
  addressFormat: 'kr',
  streets: [
    '세종대로',
    '테헤란로',
    '강남대로',
    '종로',
    '을지로',
    '충정로',
    '한강대로',
    '도산대로',
    '반포대로',
    '올림픽로',
  ],
  firstNames: [
    '민준',
    '서연',
    '도윤',
    '지우',
    '예준',
    '하은',
    '시우',
    '지민',
    '주원',
    '수아',
  ],
  lastNames: ['김', '이', '박', '최', '정', '강', '조', '윤', '장', '임'],
  phoneAreaCodes: ['2', '31', '32', '51', '53', '62', '64'],
  regions: {
    SEO: {
      code: 'SEO',
      names: text('Seoul', '首尔特别市', '서울특별시'),
      cities: [
        city('Jongno-gu', '钟路区', '030', {
          native: '종로구',
          districts: [
            district('KR-SEO-J1', 'Jongno 1-ga', '钟路1街', '031'),
            district('KR-SEO-J2', 'Jongno 2-ga', '钟路2街', '031'),
          ],
        }),
        city('Jung-gu', '中区', '045', {
          native: '중구',
          districts: [
            district('KR-SEO-MD', 'Myeongdong', '明洞', '045'),
            district('KR-SEO-EJ', 'Euljiro-dong', '乙支路洞', '045'),
          ],
        }),
      ],
    },
    BUS: {
      code: 'BUS',
      names: text('Busan', '釜山广域市', '부산광역시'),
      cities: [
        city('Haeundae-gu', '海云台区', '480', {
          native: '해운대구',
          districts: [
            district('KR-BUS-UD', 'U-dong', '佑洞', '480'),
            district('KR-BUS-JD', 'Jung-dong', '中洞', '480'),
          ],
        }),
        city('Suyeong-gu', '水营区', '482', {
          native: '수영구',
          districts: [
            district('KR-BUS-GA', 'Gwangan-dong', '广安洞', '482'),
            district('KR-BUS-NC', 'Namcheon-dong', '南川洞', '482'),
          ],
        }),
      ],
    },
    INC: {
      code: 'INC',
      names: text('Incheon', '仁川广域市', '인천광역시'),
      cities: [
        city('Namdong-gu', '南洞区', '215', {
          native: '남동구',
          districts: [
            district('KR-INC-GW', 'Guwol-dong', '九月洞', '215'),
            district('KR-INC-GS', 'Ganseok-dong', '间石洞', '215'),
          ],
        }),
        city('Yeonsu-gu', '延寿区', '220', {
          native: '연수구',
          districts: [
            district('KR-INC-SD', 'Songdo-dong', '松岛洞', '220'),
            district('KR-INC-YS', 'Yeonsu-dong', '延寿洞', '220'),
          ],
        }),
      ],
    },
    DAE: {
      code: 'DAE',
      names: text('Daegu', '大邱广域市', '대구광역시'),
      cities: [
        city('Jung-gu', '中区', '419', {
          native: '중구',
          districts: [
            district('KR-DAE-DS', 'Dongseong-ro', '东城路', '419'),
            district('KR-DAE-SD', 'Samdeok-dong', '三德洞', '419'),
          ],
        }),
        city('Suseong-gu', '寿城区', '422', {
          native: '수성구',
          districts: [
            district('KR-DAE-BM', 'Beomeo-dong', '泛鱼洞', '422'),
            district('KR-DAE-SS', 'Suseong-dong', '寿城洞', '422'),
          ],
        }),
      ],
    },
    DJN: {
      code: 'DJN',
      names: text('Daejeon', '大田广域市', '대전광역시'),
      cities: [
        city('Seo-gu', '西区', '341', {
          native: '서구',
          districts: [
            district('KR-DJN-DS', 'Dunsan-dong', '屯山洞', '341'),
            district('KR-DJN-WP', 'Wolpyeong-dong', '月坪洞', '341'),
          ],
        }),
        city('Yuseong-gu', '儒城区', '344', {
          native: '유성구',
          districts: [
            district('KR-DJN-BM', 'Bongmyeong-dong', '凤鸣洞', '344'),
            district('KR-DJN-DR', 'Doryong-dong', '道龙洞', '344'),
          ],
        }),
      ],
    },
    GGD: {
      code: 'GGD',
      names: text('Gyeonggi Province', '京畿道', '경기도'),
      cities: [
        city('Suwon-si', '水原市', '162', {
          native: '수원시',
          districts: [
            district('KR-GGD-IG', 'Ingye-dong', '仁溪洞', '162'),
            district('KR-GGD-MS', 'Maesan-dong', '梅山洞', '162'),
          ],
        }),
        city('Seongnam-si', '城南市', '135', {
          native: '성남시',
          districts: [
            district('KR-GGD-JJ', 'Jeongja-dong', '亭子洞', '135'),
            district('KR-GGD-SH', 'Seohyeon-dong', '书岘洞', '135'),
          ],
        }),
      ],
    },
    GWD: {
      code: 'GWD',
      names: text('Gangwon Province', '江原道', '강원도'),
      cities: [
        city('Chuncheon-si', '春川市', '242', {
          native: '춘천시',
          districts: [
            district('KR-GWD-TG', 'Toegye-dong', '退溪洞', '242'),
            district('KR-GWD-SS', 'Seoksa-dong', '石寺洞', '242'),
          ],
        }),
        city('Wonju-si', '原州市', '264', {
          native: '원주시',
          districts: [
            district('KR-GWD-DG', 'Dangu-dong', '丹邱洞', '264'),
            district('KR-GWD-MS', 'Musil-dong', '茂实洞', '264'),
          ],
        }),
      ],
    },
    JJD: {
      code: 'JJD',
      names: text('Jeju Province', '济州特别自治道', '제주특별자치도'),
      cities: [
        city('Jeju-si', '济州市', '630', {
          native: '제주시',
          districts: [
            district('KR-JJD-NH', 'Nohyeong-dong', '老衡洞', '630'),
            district('KR-JJD-YD', 'Yeon-dong', '莲洞', '630'),
          ],
        }),
        city('Seogwipo-si', '西归浦市', '635', {
          native: '서귀포시',
          districts: [
            district('KR-JJD-JM', 'Jungmun-dong', '中文洞', '635'),
            district('KR-JJD-SG', 'Seogwi-dong', '西归洞', '635'),
          ],
        }),
      ],
    },
  },
} satisfies CountryData
