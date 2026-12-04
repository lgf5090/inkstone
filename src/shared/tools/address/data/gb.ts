/** Ported from E:\projects\地址生成器站点\script.js countryData.gb. */
import type { CountryData } from './types'

export const GB_COUNTRY = {
  "code": "gb",
  "names": {
    "en": "United Kingdom",
    "zhCN": "英国"
  },
  "iso2": "GB",
  "postalRule": "gb-postal",
  "phoneRule": "gb",
  "identityRule": "nino",
  "passportRule": "gb",
  "addressFormat": "gb",
  "streets": [
    "High Street",
    "Church Lane",
    "Victoria Road",
    "Mill Lane",
    "School Lane",
    "The Green",
    "New Road",
    "Manor Road",
    "Park Road",
    "Queens Road"
  ],
  "firstNames": [
    "Oliver",
    "George",
    "Harry",
    "Jack",
    "Charlie",
    "Amelia",
    "Olivia",
    "Isla",
    "Emily",
    "Poppy",
    "Arthur",
    "Noah",
    "Leo",
    "Oscar",
    "Muhammad",
    "Ava",
    "Mia",
    "Isabella",
    "Sophie",
    "Lily"
  ],
  "lastNames": [
    "Smith",
    "Jones",
    "Taylor",
    "Brown",
    "Williams",
    "Wilson",
    "Johnson",
    "Davies",
    "Robinson",
    "Wright",
    "Thompson",
    "Evans",
    "Walker",
    "White",
    "Roberts",
    "Green",
    "Hall",
    "Wood",
    "Clarke",
    "Jackson"
  ],
  "phoneAreaCodes": [
    "20",
    "121",
    "161",
    "113",
    "141",
    "151",
    "114",
    "117",
    "131",
    "191"
  ],
  "regions": {
    "ENG": {
      "code": "ENG",
      "names": {
        "en": "England",
        "zhCN": "英格兰"
      },
      "cities": [
        {
          "names": {
            "en": "London",
            "zhCN": "London"
          },
          "postalPrefix": "SW"
        },
        {
          "names": {
            "en": "Manchester",
            "zhCN": "Manchester"
          },
          "postalPrefix": "M"
        },
        {
          "names": {
            "en": "Birmingham",
            "zhCN": "Birmingham"
          },
          "postalPrefix": "B"
        },
        {
          "names": {
            "en": "Liverpool",
            "zhCN": "Liverpool"
          },
          "postalPrefix": "L"
        },
        {
          "names": {
            "en": "Leeds",
            "zhCN": "Leeds"
          },
          "postalPrefix": "LS"
        }
      ]
    },
    "SCT": {
      "code": "SCT",
      "names": {
        "en": "Scotland",
        "zhCN": "苏格兰"
      },
      "cities": [
        {
          "names": {
            "en": "Edinburgh",
            "zhCN": "Edinburgh"
          },
          "postalPrefix": "EH"
        },
        {
          "names": {
            "en": "Glasgow",
            "zhCN": "Glasgow"
          },
          "postalPrefix": "G"
        },
        {
          "names": {
            "en": "Aberdeen",
            "zhCN": "Aberdeen"
          },
          "postalPrefix": "AB"
        },
        {
          "names": {
            "en": "Dundee",
            "zhCN": "Dundee"
          },
          "postalPrefix": "DD"
        },
        {
          "names": {
            "en": "Stirling",
            "zhCN": "Stirling"
          },
          "postalPrefix": "FK"
        }
      ]
    },
    "WLS": {
      "code": "WLS",
      "names": {
        "en": "Wales",
        "zhCN": "威尔士"
      },
      "cities": [
        {
          "names": {
            "en": "Cardiff",
            "zhCN": "Cardiff"
          },
          "postalPrefix": "CF"
        },
        {
          "names": {
            "en": "Swansea",
            "zhCN": "Swansea"
          },
          "postalPrefix": "SA"
        },
        {
          "names": {
            "en": "Newport",
            "zhCN": "Newport"
          },
          "postalPrefix": "NP"
        },
        {
          "names": {
            "en": "Wrexham",
            "zhCN": "Wrexham"
          },
          "postalPrefix": "LL"
        },
        {
          "names": {
            "en": "Barry",
            "zhCN": "Barry"
          },
          "postalPrefix": "CF"
        }
      ]
    },
    "NIR": {
      "code": "NIR",
      "names": {
        "en": "Northern Ireland",
        "zhCN": "北爱尔兰"
      },
      "cities": [
        {
          "names": {
            "en": "Belfast",
            "zhCN": "Belfast"
          },
          "postalPrefix": "BT"
        },
        {
          "names": {
            "en": "Derry",
            "zhCN": "Derry"
          },
          "postalPrefix": "BT"
        },
        {
          "names": {
            "en": "Lisburn",
            "zhCN": "Lisburn"
          },
          "postalPrefix": "BT"
        },
        {
          "names": {
            "en": "Newtownabbey",
            "zhCN": "Newtownabbey"
          },
          "postalPrefix": "BT"
        },
        {
          "names": {
            "en": "Bangor",
            "zhCN": "Bangor"
          },
          "postalPrefix": "BT"
        }
      ]
    }
  }
} satisfies CountryData
