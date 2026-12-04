/** Ported from E:\projects\地址生成器站点\script.js countryData.tr. */
import type { CountryData } from './types'

export const TR_COUNTRY = {
  "code": "tr",
  "names": {
    "en": "Türkiye",
    "zhCN": "土耳其"
  },
  "iso2": "TR",
  "postalRule": "tr-postal5",
  "phoneRule": "tr",
  "identityRule": "tckn",
  "passportRule": "tr",
  "addressFormat": "tr",
  "streets": [
    "Atatürk Caddesi",
    "İstiklal Caddesi",
    "Cumhuriyet Caddesi",
    "Bağdat Caddesi",
    "Gazi Bulvarı",
    "İnönü Caddesi",
    "Bahçelievler Caddesi",
    "Mithatpaşa Caddesi"
  ],
  "firstNames": [
    "Ahmet",
    "Mehmet",
    "Mustafa",
    "Ali",
    "Ayşe",
    "Fatma",
    "Zeynep",
    "Elif",
    "Emre",
    "Buse"
  ],
  "lastNames": [
    "Yılmaz",
    "Kaya",
    "Demir",
    "Şahin",
    "Çelik",
    "Yıldız",
    "Öztürk",
    "Aydın",
    "Arslan",
    "Doğan"
  ],
  "phoneAreaCodes": [
    "532",
    "533",
    "535",
    "542",
    "544",
    "555"
  ],
  "regions": {
    "IST": {
      "code": "IST",
      "names": {
        "en": "Istanbul",
        "zhCN": "伊斯坦布尔",
        "native": "İstanbul"
      },
      "cities": [
        {
          "names": {
            "en": "Kadıköy",
            "zhCN": "卡德柯伊"
          },
          "postalPrefix": "347"
        },
        {
          "names": {
            "en": "Beşiktaş",
            "zhCN": "贝西克塔斯"
          },
          "postalPrefix": "343"
        },
        {
          "names": {
            "en": "Şişli",
            "zhCN": "希什利"
          },
          "postalPrefix": "343"
        },
        {
          "names": {
            "en": "Üsküdar",
            "zhCN": "于斯屈达尔"
          },
          "postalPrefix": "346"
        },
        {
          "names": {
            "en": "Bakırköy",
            "zhCN": "巴克尔柯伊"
          },
          "postalPrefix": "341"
        }
      ]
    },
    "ANK": {
      "code": "ANK",
      "names": {
        "en": "Ankara",
        "zhCN": "安卡拉"
      },
      "cities": [
        {
          "names": {
            "en": "Çankaya",
            "zhCN": "钱卡亚"
          },
          "postalPrefix": "065"
        },
        {
          "names": {
            "en": "Keçiören",
            "zhCN": "凯奇厄伦"
          },
          "postalPrefix": "064"
        },
        {
          "names": {
            "en": "Yenimahalle",
            "zhCN": "耶尼马哈勒"
          },
          "postalPrefix": "060"
        },
        {
          "names": {
            "en": "Etimesgut",
            "zhCN": "埃蒂梅斯古特"
          },
          "postalPrefix": "068"
        },
        {
          "names": {
            "en": "Mamak",
            "zhCN": "马马克"
          },
          "postalPrefix": "062"
        }
      ]
    },
    "IZM": {
      "code": "IZM",
      "names": {
        "en": "Izmir",
        "zhCN": "伊兹密尔",
        "native": "İzmir"
      },
      "cities": [
        {
          "names": {
            "en": "Konak",
            "zhCN": "科纳克"
          },
          "postalPrefix": "352"
        },
        {
          "names": {
            "en": "Buca",
            "zhCN": "布卡"
          },
          "postalPrefix": "353"
        },
        {
          "names": {
            "en": "Karşıyaka",
            "zhCN": "卡尔希亚卡"
          },
          "postalPrefix": "355"
        },
        {
          "names": {
            "en": "Bornova",
            "zhCN": "博尔诺瓦"
          },
          "postalPrefix": "350"
        },
        {
          "names": {
            "en": "Çiğli",
            "zhCN": "奇利"
          },
          "postalPrefix": "356"
        }
      ]
    },
    "ANT": {
      "code": "ANT",
      "names": {
        "en": "Antalya",
        "zhCN": "安塔利亚"
      },
      "cities": [
        {
          "names": {
            "en": "Muratpaşa",
            "zhCN": "穆拉特帕夏"
          },
          "postalPrefix": "070"
        },
        {
          "names": {
            "en": "Konyaaltı",
            "zhCN": "科尼亚尔蒂"
          },
          "postalPrefix": "071"
        },
        {
          "names": {
            "en": "Kepez",
            "zhCN": "凯佩兹"
          },
          "postalPrefix": "072"
        },
        {
          "names": {
            "en": "Aksu",
            "zhCN": "阿克苏"
          },
          "postalPrefix": "071"
        },
        {
          "names": {
            "en": "Döşemealtı",
            "zhCN": "多舍梅阿尔特"
          },
          "postalPrefix": "073"
        }
      ]
    },
    "BUR": {
      "code": "BUR",
      "names": {
        "en": "Bursa",
        "zhCN": "布尔萨"
      },
      "cities": [
        {
          "names": {
            "en": "Osmangazi",
            "zhCN": "奥斯曼加齐"
          },
          "postalPrefix": "160"
        },
        {
          "names": {
            "en": "Nilüfer",
            "zhCN": "尼吕费尔"
          },
          "postalPrefix": "161"
        },
        {
          "names": {
            "en": "Yıldırım",
            "zhCN": "耶尔德勒姆"
          },
          "postalPrefix": "162"
        },
        {
          "names": {
            "en": "Gemlik",
            "zhCN": "盖姆利克"
          },
          "postalPrefix": "166"
        },
        {
          "names": {
            "en": "İnegöl",
            "zhCN": "伊内格尔"
          },
          "postalPrefix": "164"
        }
      ]
    },
    "ADA": {
      "code": "ADA",
      "names": {
        "en": "Adana",
        "zhCN": "阿达纳"
      },
      "cities": [
        {
          "names": {
            "en": "Seyhan",
            "zhCN": "塞伊汉"
          },
          "postalPrefix": "010"
        },
        {
          "names": {
            "en": "Yüreğir",
            "zhCN": "尤雷伊尔"
          },
          "postalPrefix": "011"
        },
        {
          "names": {
            "en": "Ceyhan",
            "zhCN": "杰伊汉"
          },
          "postalPrefix": "013"
        },
        {
          "names": {
            "en": "Kozan",
            "zhCN": "科赞"
          },
          "postalPrefix": "015"
        },
        {
          "names": {
            "en": "İmamoğlu",
            "zhCN": "伊马姆奥卢"
          },
          "postalPrefix": "012"
        }
      ]
    }
  }
} satisfies CountryData
