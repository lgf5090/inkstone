/** Ported from E:\projects\地址生成器站点\script.js countryData.ru. */
import type { CountryData } from './types'

export const RU_COUNTRY = {
  "code": "ru",
  "names": {
    "en": "Russia",
    "zhCN": "俄罗斯",
    "native": "Россия"
  },
  "iso2": "RU",
  "postalRule": "ru-postal6",
  "phoneRule": "ru",
  "identityRule": "inn",
  "passportRule": "ru",
  "addressFormat": "ru",
  "streets": [
    "ул. Ленина",
    "ул. Гагарина",
    "ул. Пушкина",
    "ул. Мира",
    "ул. Советская",
    "ул. Садовая",
    "ул. Кирова",
    "пр-т Ленина"
  ],
  "firstNames": [
    "Александр",
    "Дмитрий",
    "Сергей",
    "Иван",
    "Алексей",
    "Елена",
    "Ольга",
    "Наталья",
    "Анна",
    "Мария"
  ],
  "lastNames": [
    "Иванов",
    "Смирнов",
    "Кузнецов",
    "Попов",
    "Соколов",
    "Лебедев",
    "Козлов",
    "Новиков",
    "Морозов",
    "Волков"
  ],
  "phoneAreaCodes": [
    "495",
    "812",
    "383",
    "343",
    "861",
    "423",
    "846",
    "902",
    "908",
    "909"
  ],
  "regions": {
    "MOW": {
      "code": "MOW",
      "names": {
        "en": "Москва",
        "zhCN": "莫斯科"
      },
      "cities": [
        {
          "names": {
            "en": "Москва",
            "zhCN": "莫斯科"
          },
          "postalPrefix": "101"
        }
      ]
    },
    "SPB": {
      "code": "SPB",
      "names": {
        "en": "Санкт-Петербург",
        "zhCN": "圣彼得堡"
      },
      "cities": [
        {
          "names": {
            "en": "Санкт-Петербург",
            "zhCN": "圣彼得堡"
          },
          "postalPrefix": "190"
        }
      ]
    },
    "MOS": {
      "code": "MOS",
      "names": {
        "en": "Московская область",
        "zhCN": "莫斯科州"
      },
      "cities": [
        {
          "names": {
            "en": "Химки",
            "zhCN": "希姆基"
          },
          "postalPrefix": "141"
        },
        {
          "names": {
            "en": "Подольск",
            "zhCN": "波多利斯克"
          },
          "postalPrefix": "142"
        },
        {
          "names": {
            "en": "Мытищи",
            "zhCN": "梅季希"
          },
          "postalPrefix": "141"
        },
        {
          "names": {
            "en": "Королёв",
            "zhCN": "科罗廖夫"
          },
          "postalPrefix": "141"
        },
        {
          "names": {
            "en": "Люберцы",
            "zhCN": "柳别尔齐"
          },
          "postalPrefix": "140"
        }
      ]
    },
    "LEN": {
      "code": "LEN",
      "names": {
        "en": "Ленинградская область",
        "zhCN": "列宁格勒州"
      },
      "cities": [
        {
          "names": {
            "en": "Гатчина",
            "zhCN": "加特契纳"
          },
          "postalPrefix": "188"
        },
        {
          "names": {
            "en": "Выборг",
            "zhCN": "维堡"
          },
          "postalPrefix": "188"
        },
        {
          "names": {
            "en": "Всеволожск",
            "zhCN": "弗谢沃洛日斯克"
          },
          "postalPrefix": "188"
        },
        {
          "names": {
            "en": "Сосновый Бор",
            "zhCN": "索斯诺维博尔"
          },
          "postalPrefix": "188"
        },
        {
          "names": {
            "en": "Тихвин",
            "zhCN": "季赫温"
          },
          "postalPrefix": "187"
        }
      ]
    },
    "TAT": {
      "code": "TAT",
      "names": {
        "en": "Республика Татарстан",
        "zhCN": "鞑靼斯坦共和国"
      },
      "cities": [
        {
          "names": {
            "en": "Казань",
            "zhCN": "喀山"
          },
          "postalPrefix": "420"
        },
        {
          "names": {
            "en": "Набережные Челны",
            "zhCN": "卡马河畔切尔尼"
          },
          "postalPrefix": "423"
        },
        {
          "names": {
            "en": "Нижнекамск",
            "zhCN": "下卡姆斯克"
          },
          "postalPrefix": "423"
        },
        {
          "names": {
            "en": "Альметьевск",
            "zhCN": "阿尔梅季耶夫斯克"
          },
          "postalPrefix": "423"
        },
        {
          "names": {
            "en": "Зеленодольск",
            "zhCN": "泽列诺多尔斯克"
          },
          "postalPrefix": "422"
        }
      ]
    },
    "NVS": {
      "code": "NVS",
      "names": {
        "en": "Новосибирская область",
        "zhCN": "新西伯利亚州"
      },
      "cities": [
        {
          "names": {
            "en": "Новосибирск",
            "zhCN": "新西伯利亚"
          },
          "postalPrefix": "630"
        },
        {
          "names": {
            "en": "Бердск",
            "zhCN": "别尔茨克"
          },
          "postalPrefix": "633"
        },
        {
          "names": {
            "en": "Искитим",
            "zhCN": "伊斯基季姆"
          },
          "postalPrefix": "633"
        },
        {
          "names": {
            "en": "Кольцово",
            "zhCN": "科利佐沃"
          },
          "postalPrefix": "630"
        }
      ]
    },
    "SVE": {
      "code": "SVE",
      "names": {
        "en": "Свердловская область",
        "zhCN": "斯维尔德洛夫斯克州"
      },
      "cities": [
        {
          "names": {
            "en": "Екатеринбург",
            "zhCN": "叶卡捷琳堡"
          },
          "postalPrefix": "620"
        },
        {
          "names": {
            "en": "Нижний Тагил",
            "zhCN": "下塔吉尔"
          },
          "postalPrefix": "622"
        },
        {
          "names": {
            "en": "Каменск-Уральский",
            "zhCN": "卡缅斯克-乌拉尔斯基"
          },
          "postalPrefix": "623"
        },
        {
          "names": {
            "en": "Первоуральск",
            "zhCN": "佩尔沃乌拉尔斯克"
          },
          "postalPrefix": "623"
        }
      ]
    },
    "KDA": {
      "code": "KDA",
      "names": {
        "en": "Краснодарский край",
        "zhCN": "克拉斯诺达尔边疆区"
      },
      "cities": [
        {
          "names": {
            "en": "Краснодар",
            "zhCN": "克拉斯诺达尔"
          },
          "postalPrefix": "350"
        },
        {
          "names": {
            "en": "Сочи",
            "zhCN": "索契"
          },
          "postalPrefix": "354"
        },
        {
          "names": {
            "en": "Новороссийск",
            "zhCN": "新罗西斯克"
          },
          "postalPrefix": "353"
        },
        {
          "names": {
            "en": "Армавир",
            "zhCN": "阿尔马维尔"
          },
          "postalPrefix": "352"
        }
      ]
    },
    "PRI": {
      "code": "PRI",
      "names": {
        "en": "Приморский край",
        "zhCN": "滨海边疆区"
      },
      "cities": [
        {
          "names": {
            "en": "Владивосток",
            "zhCN": "符拉迪沃斯托克"
          },
          "postalPrefix": "690"
        },
        {
          "names": {
            "en": "Уссурийск",
            "zhCN": "乌苏里斯克"
          },
          "postalPrefix": "692"
        },
        {
          "names": {
            "en": "Находка",
            "zhCN": "纳霍德卡"
          },
          "postalPrefix": "692"
        },
        {
          "names": {
            "en": "Артём",
            "zhCN": "阿尔乔姆"
          },
          "postalPrefix": "692"
        }
      ]
    },
    "SAM": {
      "code": "SAM",
      "names": {
        "en": "Самарская область",
        "zhCN": "萨马拉州"
      },
      "cities": [
        {
          "names": {
            "en": "Самара",
            "zhCN": "萨马拉"
          },
          "postalPrefix": "443"
        },
        {
          "names": {
            "en": "Тольятти",
            "zhCN": "陶里亚蒂"
          },
          "postalPrefix": "445"
        },
        {
          "names": {
            "en": "Сызрань",
            "zhCN": "瑟兹兰"
          },
          "postalPrefix": "446"
        },
        {
          "names": {
            "en": "Новокуйбышевск",
            "zhCN": "新古比雪夫斯克"
          },
          "postalPrefix": "446"
        }
      ]
    }
  }
} satisfies CountryData
