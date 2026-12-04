/** Ported from E:\projects\地址生成器站点\script.js countryData.de. */
import type { CountryData } from './types'

export const DE_COUNTRY = {
  "code": "de",
  "names": {
    "en": "Germany",
    "zhCN": "德国",
    "native": "Deutschland"
  },
  "iso2": "DE",
  "postalRule": "de-postal5",
  "phoneRule": "de",
  "identityRule": "steuer",
  "passportRule": "de",
  "addressFormat": "de",
  "streets": [
    "Hauptstraße",
    "Bahnhofstraße",
    "Kirchstraße",
    "Gartenstraße",
    "Schulstraße",
    "Mühlenstraße",
    "Dorfstraße",
    "Lindenstraße",
    "Bergstraße",
    "Waldstraße"
  ],
  "firstNames": [
    "Maximilian",
    "Paul",
    "Alexander",
    "Felix",
    "Leon",
    "Sophie",
    "Emma",
    "Mia",
    "Hannah",
    "Anna",
    "Lukas",
    "Jonas",
    "Elias",
    "Noah",
    "Ben",
    "Marie",
    "Lena",
    "Emilia",
    "Lina",
    "Lea"
  ],
  "lastNames": [
    "Müller",
    "Schmidt",
    "Schneider",
    "Fischer",
    "Weber",
    "Meyer",
    "Wagner",
    "Becker",
    "Hoffmann",
    "Schäfer",
    "Koch",
    "Bauer",
    "Richter",
    "Klein",
    "Wolf",
    "Schröder",
    "Neumann",
    "Schwarz",
    "Zimmermann",
    "Braun"
  ],
  "phoneAreaCodes": [
    "30",
    "40",
    "69",
    "89",
    "711",
    "221",
    "211",
    "341",
    "511",
    "201"
  ],
  "regions": {
    "BY": {
      "code": "BY",
      "names": {
        "en": "Bavaria",
        "zhCN": "巴伐利亚州",
        "native": "Bayern"
      },
      "cities": [
        {
          "names": {
            "en": "Munich",
            "zhCN": "Munich",
            "native": "München"
          },
          "postalPrefix": "80"
        },
        {
          "names": {
            "en": "Nuremberg",
            "zhCN": "Nuremberg",
            "native": "Nürnberg"
          },
          "postalPrefix": "90"
        },
        {
          "names": {
            "en": "Augsburg",
            "zhCN": "Augsburg"
          },
          "postalPrefix": "86"
        },
        {
          "names": {
            "en": "Würzburg",
            "zhCN": "Würzburg"
          },
          "postalPrefix": "97"
        },
        {
          "names": {
            "en": "Regensburg",
            "zhCN": "Regensburg"
          },
          "postalPrefix": "93"
        }
      ]
    },
    "BW": {
      "code": "BW",
      "names": {
        "en": "Baden-Württemberg",
        "zhCN": "巴登-符腾堡州"
      },
      "cities": [
        {
          "names": {
            "en": "Stuttgart",
            "zhCN": "Stuttgart"
          },
          "postalPrefix": "70"
        },
        {
          "names": {
            "en": "Mannheim",
            "zhCN": "Mannheim"
          },
          "postalPrefix": "68"
        },
        {
          "names": {
            "en": "Karlsruhe",
            "zhCN": "Karlsruhe"
          },
          "postalPrefix": "76"
        },
        {
          "names": {
            "en": "Freiburg",
            "zhCN": "Freiburg"
          },
          "postalPrefix": "79"
        },
        {
          "names": {
            "en": "Heidelberg",
            "zhCN": "Heidelberg"
          },
          "postalPrefix": "69"
        }
      ]
    },
    "NW": {
      "code": "NW",
      "names": {
        "en": "North Rhine-Westphalia",
        "zhCN": "北莱茵-威斯特法伦州",
        "native": "Nordrhein-Westfalen"
      },
      "cities": [
        {
          "names": {
            "en": "Cologne",
            "zhCN": "Cologne",
            "native": "Köln"
          },
          "postalPrefix": "50"
        },
        {
          "names": {
            "en": "Düsseldorf",
            "zhCN": "Düsseldorf"
          },
          "postalPrefix": "40"
        },
        {
          "names": {
            "en": "Dortmund",
            "zhCN": "Dortmund"
          },
          "postalPrefix": "44"
        },
        {
          "names": {
            "en": "Essen",
            "zhCN": "Essen"
          },
          "postalPrefix": "45"
        },
        {
          "names": {
            "en": "Duisburg",
            "zhCN": "Duisburg"
          },
          "postalPrefix": "47"
        }
      ]
    },
    "HE": {
      "code": "HE",
      "names": {
        "en": "Hesse",
        "zhCN": "黑森州",
        "native": "Hessen"
      },
      "cities": [
        {
          "names": {
            "en": "Frankfurt",
            "zhCN": "Frankfurt"
          },
          "postalPrefix": "60"
        },
        {
          "names": {
            "en": "Wiesbaden",
            "zhCN": "Wiesbaden"
          },
          "postalPrefix": "65"
        },
        {
          "names": {
            "en": "Kassel",
            "zhCN": "Kassel"
          },
          "postalPrefix": "34"
        },
        {
          "names": {
            "en": "Darmstadt",
            "zhCN": "Darmstadt"
          },
          "postalPrefix": "64"
        },
        {
          "names": {
            "en": "Offenbach",
            "zhCN": "Offenbach"
          },
          "postalPrefix": "63"
        }
      ]
    },
    "SN": {
      "code": "SN",
      "names": {
        "en": "Saxony",
        "zhCN": "萨克森州",
        "native": "Sachsen"
      },
      "cities": [
        {
          "names": {
            "en": "Leipzig",
            "zhCN": "Leipzig"
          },
          "postalPrefix": "04"
        },
        {
          "names": {
            "en": "Dresden",
            "zhCN": "Dresden"
          },
          "postalPrefix": "01"
        },
        {
          "names": {
            "en": "Chemnitz",
            "zhCN": "Chemnitz"
          },
          "postalPrefix": "09"
        },
        {
          "names": {
            "en": "Zwickau",
            "zhCN": "Zwickau"
          },
          "postalPrefix": "08"
        },
        {
          "names": {
            "en": "Görlitz",
            "zhCN": "Görlitz"
          },
          "postalPrefix": "02"
        }
      ]
    },
    "NI": {
      "code": "NI",
      "names": {
        "en": "Lower Saxony",
        "zhCN": "下萨克森州",
        "native": "Niedersachsen"
      },
      "cities": [
        {
          "names": {
            "en": "Hanover",
            "zhCN": "Hanover",
            "native": "Hannover"
          },
          "postalPrefix": "30"
        },
        {
          "names": {
            "en": "Braunschweig",
            "zhCN": "Braunschweig"
          },
          "postalPrefix": "38"
        },
        {
          "names": {
            "en": "Osnabrück",
            "zhCN": "Osnabrück"
          },
          "postalPrefix": "49"
        },
        {
          "names": {
            "en": "Oldenburg",
            "zhCN": "Oldenburg"
          },
          "postalPrefix": "26"
        },
        {
          "names": {
            "en": "Wolfsburg",
            "zhCN": "Wolfsburg"
          },
          "postalPrefix": "38"
        }
      ]
    },
    "RP": {
      "code": "RP",
      "names": {
        "en": "Rhineland-Palatinate",
        "zhCN": "莱茵兰-普法尔茨州",
        "native": "Rheinland-Pfalz"
      },
      "cities": [
        {
          "names": {
            "en": "Mainz",
            "zhCN": "Mainz"
          },
          "postalPrefix": "55"
        },
        {
          "names": {
            "en": "Ludwigshafen",
            "zhCN": "Ludwigshafen"
          },
          "postalPrefix": "67"
        },
        {
          "names": {
            "en": "Koblenz",
            "zhCN": "Koblenz"
          },
          "postalPrefix": "56"
        },
        {
          "names": {
            "en": "Trier",
            "zhCN": "Trier"
          },
          "postalPrefix": "54"
        },
        {
          "names": {
            "en": "Kaiserslautern",
            "zhCN": "Kaiserslautern"
          },
          "postalPrefix": "67"
        }
      ]
    },
    "BE": {
      "code": "BE",
      "names": {
        "en": "Berlin",
        "zhCN": "柏林"
      },
      "cities": [
        {
          "names": {
            "en": "Berlin",
            "zhCN": "Berlin"
          },
          "postalPrefix": "10"
        }
      ]
    }
  }
} satisfies CountryData
