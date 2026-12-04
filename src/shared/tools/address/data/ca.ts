/** Ported from E:\projects\地址生成器站点\script.js countryData.ca. */
import type { CountryData } from './types'

export const CA_COUNTRY = {
  "code": "ca",
  "names": {
    "en": "Canada",
    "zhCN": "加拿大"
  },
  "iso2": "CA",
  "postalRule": "ca-postal",
  "phoneRule": "ca",
  "identityRule": "sin",
  "passportRule": "ca",
  "addressFormat": "ca",
  "streets": [
    "Main St",
    "King St",
    "Queen St",
    "Yonge St",
    "Bay St",
    "College St",
    "Dundas St",
    "Bloor St",
    "Front St",
    "Church St"
  ],
  "firstNames": [
    "Liam",
    "Noah",
    "Jackson",
    "Lucas",
    "Benjamin",
    "Olivia",
    "Emma",
    "Charlotte",
    "Amelia",
    "Sophia",
    "William",
    "Ethan",
    "James",
    "Alexander",
    "Henry",
    "Mia",
    "Evelyn",
    "Ava",
    "Isabella",
    "Chloe"
  ],
  "lastNames": [
    "Smith",
    "Brown",
    "Tremblay",
    "Martin",
    "Roy",
    "Wilson",
    "MacDonald",
    "Gagnon",
    "Johnson",
    "Taylor",
    "Campbell",
    "Anderson",
    "Thompson",
    "Lee",
    "White",
    "Young",
    "Scott",
    "Clark",
    "Walker",
    "Thomas"
  ],
  "phoneAreaCodes": [
    "416",
    "604",
    "403",
    "514",
    "780",
    "905",
    "613",
    "519",
    "289",
    "647"
  ],
  "regions": {
    "ON": {
      "code": "ON",
      "names": {
        "en": "Ontario",
        "zhCN": "安大略省"
      },
      "cities": [
        {
          "names": {
            "en": "Toronto",
            "zhCN": "Toronto"
          },
          "postalPrefix": "M5A"
        },
        {
          "names": {
            "en": "Ottawa",
            "zhCN": "Ottawa"
          },
          "postalPrefix": "K1A"
        },
        {
          "names": {
            "en": "Hamilton",
            "zhCN": "Hamilton"
          },
          "postalPrefix": "L8P"
        },
        {
          "names": {
            "en": "London",
            "zhCN": "London"
          },
          "postalPrefix": "N6A"
        },
        {
          "names": {
            "en": "Windsor",
            "zhCN": "Windsor"
          },
          "postalPrefix": "N9A"
        }
      ]
    },
    "QC": {
      "code": "QC",
      "names": {
        "en": "Quebec",
        "zhCN": "魁北克省"
      },
      "cities": [
        {
          "names": {
            "en": "Montreal",
            "zhCN": "Montreal"
          },
          "postalPrefix": "H2X"
        },
        {
          "names": {
            "en": "Quebec City",
            "zhCN": "Quebec City"
          },
          "postalPrefix": "G1R"
        },
        {
          "names": {
            "en": "Laval",
            "zhCN": "Laval"
          },
          "postalPrefix": "H7T"
        },
        {
          "names": {
            "en": "Gatineau",
            "zhCN": "Gatineau"
          },
          "postalPrefix": "J8X"
        },
        {
          "names": {
            "en": "Sherbrooke",
            "zhCN": "Sherbrooke"
          },
          "postalPrefix": "J1H"
        }
      ]
    },
    "BC": {
      "code": "BC",
      "names": {
        "en": "British Columbia",
        "zhCN": "不列颠哥伦比亚省"
      },
      "cities": [
        {
          "names": {
            "en": "Vancouver",
            "zhCN": "Vancouver"
          },
          "postalPrefix": "V6B"
        },
        {
          "names": {
            "en": "Victoria",
            "zhCN": "Victoria"
          },
          "postalPrefix": "V8W"
        },
        {
          "names": {
            "en": "Surrey",
            "zhCN": "Surrey"
          },
          "postalPrefix": "V3T"
        },
        {
          "names": {
            "en": "Burnaby",
            "zhCN": "Burnaby"
          },
          "postalPrefix": "V5G"
        },
        {
          "names": {
            "en": "Richmond",
            "zhCN": "Richmond"
          },
          "postalPrefix": "V6X"
        }
      ]
    },
    "AB": {
      "code": "AB",
      "names": {
        "en": "Alberta",
        "zhCN": "阿尔伯塔省"
      },
      "cities": [
        {
          "names": {
            "en": "Calgary",
            "zhCN": "Calgary"
          },
          "postalPrefix": "T2P"
        },
        {
          "names": {
            "en": "Edmonton",
            "zhCN": "Edmonton"
          },
          "postalPrefix": "T5J"
        },
        {
          "names": {
            "en": "Red Deer",
            "zhCN": "Red Deer"
          },
          "postalPrefix": "T4N"
        },
        {
          "names": {
            "en": "Lethbridge",
            "zhCN": "Lethbridge"
          },
          "postalPrefix": "T1J"
        },
        {
          "names": {
            "en": "Medicine Hat",
            "zhCN": "Medicine Hat"
          },
          "postalPrefix": "T1A"
        }
      ]
    },
    "MB": {
      "code": "MB",
      "names": {
        "en": "Manitoba",
        "zhCN": "曼尼托巴省"
      },
      "cities": [
        {
          "names": {
            "en": "Winnipeg",
            "zhCN": "Winnipeg"
          },
          "postalPrefix": "R3C"
        },
        {
          "names": {
            "en": "Brandon",
            "zhCN": "Brandon"
          },
          "postalPrefix": "R7A"
        },
        {
          "names": {
            "en": "Steinbach",
            "zhCN": "Steinbach"
          },
          "postalPrefix": "R5G"
        },
        {
          "names": {
            "en": "Thompson",
            "zhCN": "Thompson"
          },
          "postalPrefix": "R8N"
        },
        {
          "names": {
            "en": "Portage la Prairie",
            "zhCN": "Portage la Prairie"
          },
          "postalPrefix": "R1N"
        }
      ]
    },
    "SK": {
      "code": "SK",
      "names": {
        "en": "Saskatchewan",
        "zhCN": "萨斯喀彻温省"
      },
      "cities": [
        {
          "names": {
            "en": "Saskatoon",
            "zhCN": "Saskatoon"
          },
          "postalPrefix": "S7K"
        },
        {
          "names": {
            "en": "Regina",
            "zhCN": "Regina"
          },
          "postalPrefix": "S4P"
        },
        {
          "names": {
            "en": "Prince Albert",
            "zhCN": "Prince Albert"
          },
          "postalPrefix": "S6V"
        },
        {
          "names": {
            "en": "Moose Jaw",
            "zhCN": "Moose Jaw"
          },
          "postalPrefix": "S6H"
        },
        {
          "names": {
            "en": "Yorkton",
            "zhCN": "Yorkton"
          },
          "postalPrefix": "S3N"
        }
      ]
    },
    "NS": {
      "code": "NS",
      "names": {
        "en": "Nova Scotia",
        "zhCN": "新斯科舍省"
      },
      "cities": [
        {
          "names": {
            "en": "Halifax",
            "zhCN": "Halifax"
          },
          "postalPrefix": "B3J"
        },
        {
          "names": {
            "en": "Sydney",
            "zhCN": "Sydney"
          },
          "postalPrefix": "B1P"
        },
        {
          "names": {
            "en": "Truro",
            "zhCN": "Truro"
          },
          "postalPrefix": "B2N"
        },
        {
          "names": {
            "en": "New Glasgow",
            "zhCN": "New Glasgow"
          },
          "postalPrefix": "B2H"
        },
        {
          "names": {
            "en": "Glace Bay",
            "zhCN": "Glace Bay"
          },
          "postalPrefix": "B1A"
        }
      ]
    },
    "NB": {
      "code": "NB",
      "names": {
        "en": "New Brunswick",
        "zhCN": "新不伦瑞克省"
      },
      "cities": [
        {
          "names": {
            "en": "Moncton",
            "zhCN": "Moncton"
          },
          "postalPrefix": "E1C"
        },
        {
          "names": {
            "en": "Saint John",
            "zhCN": "Saint John"
          },
          "postalPrefix": "E2L"
        },
        {
          "names": {
            "en": "Fredericton",
            "zhCN": "Fredericton"
          },
          "postalPrefix": "E3B"
        },
        {
          "names": {
            "en": "Dieppe",
            "zhCN": "Dieppe"
          },
          "postalPrefix": "E1A"
        },
        {
          "names": {
            "en": "Miramichi",
            "zhCN": "Miramichi"
          },
          "postalPrefix": "E1N"
        }
      ]
    }
  }
} satisfies CountryData
