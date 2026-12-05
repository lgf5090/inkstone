import type { AddressCountryCode } from '../types'

/**
 * Static name romanization for the finite name pools shipped with the address data.
 * Keeping it static avoids sending names to any translation service and keeps seeds reproducible.
 */
const NAME_ROMANIZATION: Partial<Record<AddressCountryCode, Readonly<Record<string, string>>>> = {
  cn: {
    王: 'Wang', 李: 'Li', 张: 'Zhang', 刘: 'Liu', 陈: 'Chen', 杨: 'Yang', 黄: 'Huang',
    赵: 'Zhao', 周: 'Zhou', 吴: 'Wu', 徐: 'Xu', 孙: 'Sun', 马: 'Ma', 胡: 'Hu',
    朱: 'Zhu', 高: 'Gao', 林: 'Lin', 何: 'He', 郭: 'Guo', 罗: 'Luo',
    伟: 'Wei', 芳: 'Fang', 娜: 'Na', 敏: 'Min', 静: 'Jing', 丽: 'Li', 强: 'Qiang',
    磊: 'Lei', 军: 'Jun', 洋: 'Yang', 勇: 'Yong', 艳: 'Yan', 杰: 'Jie', 娟: 'Juan',
    涛: 'Tao', 明: 'Ming', 超: 'Chao', 秀英: 'Xiuying', 霞: 'Xia', 平: 'Ping',
  },
  hk: {
    陈: 'Chan', 林: 'Lam', 黄: 'Wong', 李: 'Lee', 王: 'Wong', 张: 'Cheung',
    刘: 'Lau', 吴: 'Ng', 何: 'Ho', 梁: 'Leung',
    志明: 'Chi Ming', 嘉欣: 'Ka Yan', 家豪: 'Ka Ho', 美玲: 'Mei Ling', 俊杰: 'Chun Kit',
    雅雯: 'Nga Man', 浩然: 'Ho Yin', 咏仪: 'Wing Yee', 子轩: 'Tsz Hin', 晓彤: 'Hiu Tung',
  },
  tw: {
    王: 'Wang', 李: 'Lee', 張: 'Chang', 劉: 'Liu', 陳: 'Chen', 楊: 'Yang', 黃: 'Huang',
    趙: 'Chao', 周: 'Chou', 吳: 'Wu', 徐: 'Hsu', 孫: 'Sun', 馬: 'Ma', 胡: 'Hu',
    朱: 'Chu', 高: 'Kao', 林: 'Lin', 何: 'Ho', 郭: 'Kuo', 羅: 'Lo',
    偉: 'Wei', 芳: 'Fang', 娜: 'Na', 敏: 'Min', 靜: 'Ching', 麗: 'Li', 強: 'Chiang',
    磊: 'Lei', 軍: 'Chun', 洋: 'Yang', 勇: 'Yung', 豔: 'Yen', 傑: 'Chieh', 娟: 'Chuan',
    濤: 'Tao', 明: 'Ming', 超: 'Chao', 秀英: 'Hsiu-ying', 霞: 'Hsia', 平: 'Ping',
  },
  jp: {
    佐藤: 'Sato', 铃木: 'Suzuki', 高桥: 'Takahashi', 田中: 'Tanaka', 伊藤: 'Ito',
    渡边: 'Watanabe', 山本: 'Yamamoto', 中村: 'Nakamura', 小林: 'Kobayashi', 加藤: 'Kato',
    太郎: 'Taro', 花子: 'Hanako', 健太: 'Kenta', 美咲: 'Misaki', 大辅: 'Daisuke',
    结衣: 'Yui', 翔太: 'Shota', 阳子: 'Yoko', 悠真: 'Yuma', 樱: 'Sakura',
  },
  kr: {
    김: 'Kim', 이: 'Lee', 박: 'Park', 최: 'Choi', 정: 'Jung', 강: 'Kang',
    조: 'Cho', 윤: 'Yoon', 장: 'Jang', 임: 'Lim',
    민준: 'Minjun', 서연: 'Seoyeon', 도윤: 'Doyun', 지우: 'Jiwoo', 예준: 'Yeojun',
    하은: 'Haeun', 시우: 'Siwoo', 지민: 'Jimin', 주원: 'Juwon', 수아: 'Sua',
  },
  th: {
    สมชาย: 'Somchai', สมศักดิ์: 'Somsak', อนันต์: 'Anan', มาลี: 'Malee', ศิริ: 'Siri',
    นก: 'Nok', ปรีชา: 'Preecha', กัญญา: 'Kanya', ชัย: 'Chai', ดาว: 'Dao',
    ใจดี: 'Jaidee', รักไทย: 'Rakthai', สุขสันต์: 'Suksan', วัฒนา: 'Wattana', ศรีทอง: 'Srithong',
    วงศ์ไทย: 'Wongthai', ทองดี: 'Thongdee', พูลสุข: 'Poonsuk', แก้วใส: 'Kaewsai', บุญมี: 'Boonmee',
  },
  ru: {
    Александр: 'Aleksandr', Дмитрий: 'Dmitry', Сергей: 'Sergey', Иван: 'Ivan', Алексей: 'Aleksey',
    Елена: 'Elena', Ольга: 'Olga', Наталья: 'Natalya', Анна: 'Anna', Мария: 'Maria',
    Иванов: 'Ivanov', Смирнов: 'Smirnov', Кузнецов: 'Kuznetsov', Попов: 'Popov', Соколов: 'Sokolov',
    Лебедев: 'Lebedev', Козлов: 'Kozlov', Новиков: 'Novikov', Морозов: 'Morozov', Волков: 'Volkov',
  },
}

const FAMILY_NAME_FIRST: readonly AddressCountryCode[] = ['cn', 'hk', 'tw', 'jp', 'kr', 'vn']

function stripDiacritics(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
}

export function transliteratePersonName(
  country: AddressCountryCode,
  firstName: string,
  lastName: string,
): string {
  const map = NAME_ROMANIZATION[country]
  const first = map?.[firstName] ?? (country === 'vn' || country === 'th' ? stripDiacritics(firstName) : firstName)
  const last = map?.[lastName] ?? (country === 'vn' ? stripDiacritics(lastName) : lastName)
  return FAMILY_NAME_FIRST.includes(country) ? `${last} ${first}` : `${first} ${last}`
}
