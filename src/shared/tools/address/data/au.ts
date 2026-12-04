/** Ported from E:\projects\地址生成器站点\script.js countryData.au. */
import type { CountryData } from './types'

export const AU_COUNTRY = {
  "code": "au",
  "names": {
    "en": "Australia",
    "zhCN": "澳大利亚"
  },
  "iso2": "AU",
  "postalRule": "au-postal4",
  "phoneRule": "au",
  "identityRule": "tfn",
  "passportRule": "au",
  "addressFormat": "au",
  "streets": [
    "Collins Street",
    "Bourke Street",
    "Flinders Street",
    "Elizabeth Street",
    "Swanston Street",
    "King Street",
    "Queen Street",
    "George Street",
    "Pitt Street",
    "Market Street"
  ],
  "firstNames": [
    "Oliver",
    "Jack",
    "Noah",
    "William",
    "Thomas",
    "Charlotte",
    "Olivia",
    "Amelia",
    "Isla",
    "Mia",
    "James",
    "Lucas",
    "Henry",
    "Ethan",
    "Liam",
    "Ava",
    "Sophie",
    "Grace",
    "Ella",
    "Chloe"
  ],
  "lastNames": [
    "Smith",
    "Jones",
    "Brown",
    "Williams",
    "Wilson",
    "Taylor",
    "Johnson",
    "Lee",
    "Anderson",
    "Thompson",
    "Walker",
    "White",
    "Harris",
    "Martin",
    "Ryan",
    "Robinson",
    "Kelly",
    "Thomas",
    "Davis",
    "Clark"
  ],
  "phoneAreaCodes": [
    "2",
    "3",
    "7",
    "8",
    "4"
  ],
  "regions": {
    "NSW": {
      "code": "NSW",
      "names": {
        "en": "New South Wales",
        "zhCN": "新南威尔士州"
      },
      "cities": [
        {
          "names": {
            "en": "Sydney",
            "zhCN": "Sydney"
          },
          "postalPrefix": "2000"
        },
        {
          "names": {
            "en": "Newcastle",
            "zhCN": "Newcastle"
          },
          "postalPrefix": "2300"
        },
        {
          "names": {
            "en": "Wollongong",
            "zhCN": "Wollongong"
          },
          "postalPrefix": "2500"
        },
        {
          "names": {
            "en": "Maitland",
            "zhCN": "Maitland"
          },
          "postalPrefix": "2320"
        },
        {
          "names": {
            "en": "Albury",
            "zhCN": "Albury"
          },
          "postalPrefix": "2640"
        }
      ]
    },
    "VIC": {
      "code": "VIC",
      "names": {
        "en": "Victoria",
        "zhCN": "维多利亚州"
      },
      "cities": [
        {
          "names": {
            "en": "Melbourne",
            "zhCN": "Melbourne"
          },
          "postalPrefix": "3000"
        },
        {
          "names": {
            "en": "Geelong",
            "zhCN": "Geelong"
          },
          "postalPrefix": "3220"
        },
        {
          "names": {
            "en": "Ballarat",
            "zhCN": "Ballarat"
          },
          "postalPrefix": "3350"
        },
        {
          "names": {
            "en": "Bendigo",
            "zhCN": "Bendigo"
          },
          "postalPrefix": "3550"
        },
        {
          "names": {
            "en": "Shepparton",
            "zhCN": "Shepparton"
          },
          "postalPrefix": "3630"
        }
      ]
    },
    "QLD": {
      "code": "QLD",
      "names": {
        "en": "Queensland",
        "zhCN": "昆士兰州"
      },
      "cities": [
        {
          "names": {
            "en": "Brisbane",
            "zhCN": "Brisbane"
          },
          "postalPrefix": "4000"
        },
        {
          "names": {
            "en": "Gold Coast",
            "zhCN": "Gold Coast"
          },
          "postalPrefix": "4217"
        },
        {
          "names": {
            "en": "Townsville",
            "zhCN": "Townsville"
          },
          "postalPrefix": "4810"
        },
        {
          "names": {
            "en": "Cairns",
            "zhCN": "Cairns"
          },
          "postalPrefix": "4870"
        },
        {
          "names": {
            "en": "Toowoomba",
            "zhCN": "Toowoomba"
          },
          "postalPrefix": "4350"
        }
      ]
    },
    "WA": {
      "code": "WA",
      "names": {
        "en": "Western Australia",
        "zhCN": "西澳大利亚州"
      },
      "cities": [
        {
          "names": {
            "en": "Perth",
            "zhCN": "Perth"
          },
          "postalPrefix": "6000"
        },
        {
          "names": {
            "en": "Fremantle",
            "zhCN": "Fremantle"
          },
          "postalPrefix": "6160"
        },
        {
          "names": {
            "en": "Rockingham",
            "zhCN": "Rockingham"
          },
          "postalPrefix": "6168"
        },
        {
          "names": {
            "en": "Mandurah",
            "zhCN": "Mandurah"
          },
          "postalPrefix": "6210"
        },
        {
          "names": {
            "en": "Bunbury",
            "zhCN": "Bunbury"
          },
          "postalPrefix": "6230"
        }
      ]
    },
    "SA": {
      "code": "SA",
      "names": {
        "en": "South Australia",
        "zhCN": "南澳大利亚州"
      },
      "cities": [
        {
          "names": {
            "en": "Adelaide",
            "zhCN": "Adelaide"
          },
          "postalPrefix": "5000"
        },
        {
          "names": {
            "en": "Mount Gambier",
            "zhCN": "Mount Gambier"
          },
          "postalPrefix": "5290"
        },
        {
          "names": {
            "en": "Whyalla",
            "zhCN": "Whyalla"
          },
          "postalPrefix": "5600"
        },
        {
          "names": {
            "en": "Port Augusta",
            "zhCN": "Port Augusta"
          },
          "postalPrefix": "5700"
        },
        {
          "names": {
            "en": "Port Pirie",
            "zhCN": "Port Pirie"
          },
          "postalPrefix": "5540"
        }
      ]
    },
    "TAS": {
      "code": "TAS",
      "names": {
        "en": "Tasmania",
        "zhCN": "塔斯马尼亚州"
      },
      "cities": [
        {
          "names": {
            "en": "Hobart",
            "zhCN": "Hobart"
          },
          "postalPrefix": "7000"
        },
        {
          "names": {
            "en": "Launceston",
            "zhCN": "Launceston"
          },
          "postalPrefix": "7250"
        },
        {
          "names": {
            "en": "Devonport",
            "zhCN": "Devonport"
          },
          "postalPrefix": "7310"
        },
        {
          "names": {
            "en": "Burnie",
            "zhCN": "Burnie"
          },
          "postalPrefix": "7320"
        },
        {
          "names": {
            "en": "Kingston",
            "zhCN": "Kingston"
          },
          "postalPrefix": "7050"
        }
      ]
    },
    "NT": {
      "code": "NT",
      "names": {
        "en": "Northern Territory",
        "zhCN": "北领地"
      },
      "cities": [
        {
          "names": {
            "en": "Darwin",
            "zhCN": "Darwin"
          },
          "postalPrefix": "0800"
        },
        {
          "names": {
            "en": "Alice Springs",
            "zhCN": "Alice Springs"
          },
          "postalPrefix": "0870"
        },
        {
          "names": {
            "en": "Katherine",
            "zhCN": "Katherine"
          },
          "postalPrefix": "0850"
        },
        {
          "names": {
            "en": "Palmerston",
            "zhCN": "Palmerston"
          },
          "postalPrefix": "0830"
        },
        {
          "names": {
            "en": "Tennant Creek",
            "zhCN": "Tennant Creek"
          },
          "postalPrefix": "0860"
        }
      ]
    },
    "ACT": {
      "code": "ACT",
      "names": {
        "en": "Australian Capital Territory",
        "zhCN": "首都领地"
      },
      "cities": [
        {
          "names": {
            "en": "Canberra",
            "zhCN": "Canberra"
          },
          "postalPrefix": "2600"
        },
        {
          "names": {
            "en": "Belconnen",
            "zhCN": "Belconnen"
          },
          "postalPrefix": "2617"
        },
        {
          "names": {
            "en": "Tuggeranong",
            "zhCN": "Tuggeranong"
          },
          "postalPrefix": "2900"
        },
        {
          "names": {
            "en": "Woden",
            "zhCN": "Woden"
          },
          "postalPrefix": "2606"
        },
        {
          "names": {
            "en": "Gungahlin",
            "zhCN": "Gungahlin"
          },
          "postalPrefix": "2912"
        }
      ]
    }
  }
} satisfies CountryData
