/** Ported from E:\projects\地址生成器站点\script.js countryData.jp. */
import type { CountryData } from './types'

export const JP_COUNTRY = {
  "code": "jp",
  "names": {
    "en": "Japan",
    "zhCN": "日本",
    "native": "日本"
  },
  "iso2": "JP",
  "postalRule": "jp-postal",
  "phoneRule": "jp",
  "identityRule": "mynumber",
  "passportRule": "jp",
  "addressFormat": "jp",
  "streets": [
    "中央通り",
    "桜通り",
    "本町通り",
    "銀座通り",
    "表参道",
    "青山通り",
    "平和通り",
    "朝日通り",
    "栄通り",
    "花園通り"
  ],
  "firstNames": [
    "太郎",
    "花子",
    "健太",
    "美咲",
    "大辅",
    "结衣",
    "翔太",
    "阳子",
    "悠真",
    "樱"
  ],
  "lastNames": [
    "佐藤",
    "铃木",
    "高桥",
    "田中",
    "伊藤",
    "渡边",
    "山本",
    "中村",
    "小林",
    "加藤"
  ],
  "phoneAreaCodes": [
    "3",
    "6",
    "52",
    "45",
    "75",
    "92"
  ],
  "regions": {
    "TK": {
      "code": "TK",
      "names": {
        "en": "Tokyo",
        "zhCN": "东京都",
        "native": "東京都"
      },
      "cities": [
        {
          "names": {
            "en": "新宿区",
            "zhCN": "新宿区"
          },
          "postalPrefix": "160"
        },
        {
          "names": {
            "en": "渋谷区",
            "zhCN": "涩谷区"
          },
          "postalPrefix": "150"
        },
        {
          "names": {
            "en": "世田谷区",
            "zhCN": "世田谷区"
          },
          "postalPrefix": "154"
        },
        {
          "names": {
            "en": "港区",
            "zhCN": "港区"
          },
          "postalPrefix": "105"
        },
        {
          "names": {
            "en": "練馬区",
            "zhCN": "练马区"
          },
          "postalPrefix": "176"
        }
      ]
    },
    "OS": {
      "code": "OS",
      "names": {
        "en": "Osaka",
        "zhCN": "大阪府",
        "native": "大阪府"
      },
      "cities": [
        {
          "names": {
            "en": "大阪市",
            "zhCN": "大阪市"
          },
          "postalPrefix": "530"
        },
        {
          "names": {
            "en": "堺市",
            "zhCN": "堺市"
          },
          "postalPrefix": "590"
        },
        {
          "names": {
            "en": "東大阪市",
            "zhCN": "东大阪市"
          },
          "postalPrefix": "577"
        },
        {
          "names": {
            "en": "豊中市",
            "zhCN": "丰中市"
          },
          "postalPrefix": "561"
        },
        {
          "names": {
            "en": "吹田市",
            "zhCN": "吹田市"
          },
          "postalPrefix": "564"
        }
      ]
    },
    "KY": {
      "code": "KY",
      "names": {
        "en": "Kyoto",
        "zhCN": "京都府",
        "native": "京都府"
      },
      "cities": [
        {
          "names": {
            "en": "京都市",
            "zhCN": "京都市"
          },
          "postalPrefix": "600"
        },
        {
          "names": {
            "en": "宇治市",
            "zhCN": "宇治市"
          },
          "postalPrefix": "611"
        },
        {
          "names": {
            "en": "亀岡市",
            "zhCN": "龟冈市"
          },
          "postalPrefix": "621"
        },
        {
          "names": {
            "en": "長岡京市",
            "zhCN": "长冈京市"
          },
          "postalPrefix": "617"
        },
        {
          "names": {
            "en": "舞鶴市",
            "zhCN": "舞鹤市"
          },
          "postalPrefix": "625"
        }
      ]
    },
    "KN": {
      "code": "KN",
      "names": {
        "en": "Kanagawa",
        "zhCN": "神奈川县",
        "native": "神奈川県"
      },
      "cities": [
        {
          "names": {
            "en": "横浜市",
            "zhCN": "横滨市"
          },
          "postalPrefix": "220"
        },
        {
          "names": {
            "en": "川崎市",
            "zhCN": "川崎市"
          },
          "postalPrefix": "210"
        },
        {
          "names": {
            "en": "相模原市",
            "zhCN": "相模原市"
          },
          "postalPrefix": "229"
        },
        {
          "names": {
            "en": "藤沢市",
            "zhCN": "藤泽市"
          },
          "postalPrefix": "251"
        },
        {
          "names": {
            "en": "横須賀市",
            "zhCN": "横须贺市"
          },
          "postalPrefix": "238"
        }
      ]
    },
    "AI": {
      "code": "AI",
      "names": {
        "en": "Aichi",
        "zhCN": "爱知县",
        "native": "愛知県"
      },
      "cities": [
        {
          "names": {
            "en": "名古屋市",
            "zhCN": "名古屋市"
          },
          "postalPrefix": "460"
        },
        {
          "names": {
            "en": "豊田市",
            "zhCN": "丰田市"
          },
          "postalPrefix": "471"
        },
        {
          "names": {
            "en": "岡崎市",
            "zhCN": "冈崎市"
          },
          "postalPrefix": "444"
        },
        {
          "names": {
            "en": "一宮市",
            "zhCN": "一宫市"
          },
          "postalPrefix": "491"
        },
        {
          "names": {
            "en": "豊橋市",
            "zhCN": "丰桥市"
          },
          "postalPrefix": "441"
        }
      ]
    },
    "FK": {
      "code": "FK",
      "names": {
        "en": "Fukuoka",
        "zhCN": "福冈县",
        "native": "福岡県"
      },
      "cities": [
        {
          "names": {
            "en": "福岡市",
            "zhCN": "福冈市"
          },
          "postalPrefix": "810"
        },
        {
          "names": {
            "en": "北九州市",
            "zhCN": "北九州市"
          },
          "postalPrefix": "802"
        },
        {
          "names": {
            "en": "久留米市",
            "zhCN": "久留米市"
          },
          "postalPrefix": "830"
        },
        {
          "names": {
            "en": "飯塚市",
            "zhCN": "饭冢市"
          },
          "postalPrefix": "820"
        },
        {
          "names": {
            "en": "大牟田市",
            "zhCN": "大牟田市"
          },
          "postalPrefix": "836"
        }
      ]
    },
    "HD": {
      "code": "HD",
      "names": {
        "en": "Hokkaido",
        "zhCN": "北海道",
        "native": "北海道"
      },
      "cities": [
        {
          "names": {
            "en": "札幌市",
            "zhCN": "札幌市"
          },
          "postalPrefix": "060"
        },
        {
          "names": {
            "en": "旭川市",
            "zhCN": "旭川市"
          },
          "postalPrefix": "070"
        },
        {
          "names": {
            "en": "函館市",
            "zhCN": "函馆市"
          },
          "postalPrefix": "040"
        },
        {
          "names": {
            "en": "小樽市",
            "zhCN": "小樽市"
          },
          "postalPrefix": "047"
        },
        {
          "names": {
            "en": "帯広市",
            "zhCN": "带广市"
          },
          "postalPrefix": "080"
        }
      ]
    },
    "HG": {
      "code": "HG",
      "names": {
        "en": "Hyogo",
        "zhCN": "兵库县",
        "native": "兵庫県"
      },
      "cities": [
        {
          "names": {
            "en": "神戸市",
            "zhCN": "神户市"
          },
          "postalPrefix": "650"
        },
        {
          "names": {
            "en": "姫路市",
            "zhCN": "姬路市"
          },
          "postalPrefix": "670"
        },
        {
          "names": {
            "en": "西宮市",
            "zhCN": "西宫市"
          },
          "postalPrefix": "662"
        },
        {
          "names": {
            "en": "尼崎市",
            "zhCN": "尼崎市"
          },
          "postalPrefix": "660"
        },
        {
          "names": {
            "en": "明石市",
            "zhCN": "明石市"
          },
          "postalPrefix": "673"
        }
      ]
    }
  }
} satisfies CountryData
