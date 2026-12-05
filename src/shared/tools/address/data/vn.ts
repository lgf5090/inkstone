import type { CountryData } from './types'
import { city, district, text } from './helpers'

export const VN_COUNTRY = {
  code: 'vn',
  names: text('Vietnam', '越南', 'Việt Nam'),
  iso2: 'VN',
  postalRule: 'vn-postal6',
  phoneRule: 'vn',
  identityRule: 'vn-cccd',
  passportRule: 'vn',
  addressFormat: 'vn',
  streets: [
    'Đường Nguyễn Huệ',
    'Đường Lê Lợi',
    'Đường Trần Hưng Đạo',
    'Đường Hai Bà Trưng',
    'Đường Lý Thường Kiệt',
    'Đường Nguyễn Trãi',
    'Đường Phạm Văn Đồng',
    'Đường Võ Văn Kiệt',
    'Đường Điện Biên Phủ',
    'Đường Cách Mạng Tháng Tám',
  ],
  firstNames: [
    'Văn An',
    'Thị Bình',
    'Minh Châu',
    'Quốc Bảo',
    'Thu Hà',
    'Đức Huy',
    'Ngọc Lan',
    'Tuấn Minh',
    'Mai Phương',
    'Hữu Thắng',
  ],
  lastNames: ['Nguyễn', 'Trần', 'Lê', 'Phạm', 'Hoàng', 'Huỳnh', 'Phan', 'Vũ', 'Võ', 'Đặng'],
  phoneAreaCodes: ['24', '28', '236', '225', '292', '258'],
  regions: {
    HNI: {
      code: 'HNI',
      names: text('Hanoi', '河内', 'Hà Nội'),
      cities: [
        city('Ba Đình District', '巴亭郡', '100', {
          native: 'Quận Ba Đình',
          districts: [
            district('VN-HNI-PX', 'Phúc Xá Ward', '福舍坊', '100'),
            district('VN-HNI-TB', 'Trúc Bạch Ward', '竹帛坊', '100'),
          ],
        }),
        city('Hoàn Kiếm District', '还剑郡', '110', {
          native: 'Quận Hoàn Kiếm',
          districts: [
            district('VN-HNI-HB', 'Hàng Bạc Ward', '银街坊', '110'),
            district('VN-HNI-TT', 'Tràng Tiền Ward', '钱场坊', '110'),
          ],
        }),
      ],
    },
    HCM: {
      code: 'HCM',
      names: text('Ho Chi Minh City', '胡志明市', 'Thành phố Hồ Chí Minh'),
      cities: [
        city('District 1', '第一郡', '700', {
          native: 'Quận 1',
          districts: [
            district('VN-HCM-BN', 'Bến Nghé Ward', '滨艺坊', '700'),
            district('VN-HCM-DK', 'Đa Kao Ward', '多高坊', '700'),
          ],
        }),
        city('District 3', '第三郡', '720', {
          native: 'Quận 3',
          districts: [
            district('VN-HCM-VS', 'Võ Thị Sáu Ward', '武氏六坊', '720'),
            district('VN-HCM-W1', 'Ward 1', '第一坊', '720'),
          ],
        }),
      ],
    },
    DNG: {
      code: 'DNG',
      names: text('Da Nang', '岘港', 'Đà Nẵng'),
      cities: [
        city('Hải Châu District', '海洲郡', '550', {
          native: 'Quận Hải Châu',
          districts: [
            district('VN-DNG-TT', 'Thạch Thang Ward', '石滩坊', '550'),
            district('VN-DNG-HC', 'Hải Châu 1 Ward', '海洲一坊', '550'),
          ],
        }),
        city('Sơn Trà District', '山茶郡', '551', {
          native: 'Quận Sơn Trà',
          districts: [
            district('VN-DNG-AH', 'An Hải Bắc Ward', '安海北坊', '551'),
            district('VN-DNG-MT', 'Mân Thái Ward', '民泰坊', '551'),
          ],
        }),
      ],
    },
    HPH: {
      code: 'HPH',
      names: text('Hai Phong', '海防', 'Hải Phòng'),
      cities: [
        city('Hồng Bàng District', '鸿庞郡', '180', {
          native: 'Quận Hồng Bàng',
          districts: [
            district('VN-HPH-QT', 'Quang Trung Ward', '光中坊', '180'),
            district('VN-HPH-MK', 'Minh Khai Ward', '明开坊', '180'),
          ],
        }),
        city('Lê Chân District', '黎真郡', '181', {
          native: 'Quận Lê Chân',
          districts: [
            district('VN-HPH-CD', 'Cát Dài Ward', '吉带坊', '181'),
            district('VN-HPH-AB', 'An Biên Ward', '安边坊', '181'),
          ],
        }),
      ],
    },
    CTO: {
      code: 'CTO',
      names: text('Can Tho', '芹苴', 'Cần Thơ'),
      cities: [
        city('Ninh Kiều District', '宁桥郡', '900', {
          native: 'Quận Ninh Kiều',
          districts: [
            district('VN-CTO-TA', 'Tân An Ward', '新安坊', '900'),
            district('VN-CTO-AC', 'An Cư Ward', '安居坊', '900'),
          ],
        }),
        city('Bình Thủy District', '平水郡', '910', {
          native: 'Quận Bình Thủy',
          districts: [
            district('VN-CTO-BH', 'Bùi Hữu Nghĩa Ward', '裴有义坊', '910'),
            district('VN-CTO-LH', 'Long Hòa Ward', '隆和坊', '910'),
          ],
        }),
      ],
    },
    KHH: {
      code: 'KHH',
      names: text('Khanh Hoa', '庆和', 'Khánh Hòa'),
      cities: [
        city('Nha Trang City', '芽庄市', '650', {
          native: 'Thành phố Nha Trang',
          districts: [
            district('VN-KHH-LT', 'Lộc Thọ Ward', '禄寿坊', '650'),
            district('VN-KHH-TL', 'Tân Lập Ward', '新立坊', '650'),
          ],
        }),
        city('Cam Ranh City', '金兰市', '660', {
          native: 'Thành phố Cam Ranh',
          districts: [
            district('VN-KHH-CL', 'Cam Linh Ward', '甘灵坊', '660'),
            district('VN-KHH-CP', 'Cam Phú Ward', '甘富坊', '660'),
          ],
        }),
      ],
    },
  },
} satisfies CountryData
