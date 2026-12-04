/** Ported from E:\projects\地址生成器站点\script.js countryData.fr. */
import type { CountryData } from './types'

export const FR_COUNTRY = {
  "code": "fr",
  "names": {
    "en": "France",
    "zhCN": "法国"
  },
  "iso2": "FR",
  "postalRule": "fr-postal5",
  "phoneRule": "fr",
  "identityRule": "nir",
  "passportRule": "fr",
  "addressFormat": "fr",
  "streets": [
    "Rue de la Paix",
    "Avenue des Champs",
    "Rue Victor Hugo",
    "Place de la République",
    "Boulevard Saint-Germain",
    "Rue de Rivoli",
    "Avenue Montaigne",
    "Rue du Faubourg",
    "Place Vendôme",
    "Rue de la Liberté"
  ],
  "firstNames": [
    "Lucas",
    "Gabriel",
    "Louis",
    "Raphaël",
    "Jules",
    "Emma",
    "Jade",
    "Louise",
    "Alice",
    "Chloé",
    "Léo",
    "Adam",
    "Hugo",
    "Arthur",
    "Nathan",
    "Lina",
    "Léa",
    "Manon",
    "Sarah",
    "Camille"
  ],
  "lastNames": [
    "Martin",
    "Bernard",
    "Thomas",
    "Petit",
    "Robert",
    "Richard",
    "Durand",
    "Dubois",
    "Moreau",
    "Laurent",
    "Simon",
    "Michel",
    "Lefebvre",
    "Leroy",
    "Roux",
    "David",
    "Bertrand",
    "Morel",
    "Fournier",
    "Girard"
  ],
  "phoneAreaCodes": [
    "1",
    "4",
    "5",
    "2",
    "3",
    "6",
    "7"
  ],
  "regions": {
    "IDF": {
      "code": "IDF",
      "names": {
        "en": "Île-de-France",
        "zhCN": "法兰西岛"
      },
      "cities": [
        {
          "names": {
            "en": "Paris",
            "zhCN": "Paris"
          },
          "postalPrefix": "75"
        },
        {
          "names": {
            "en": "Boulogne-Billancourt",
            "zhCN": "Boulogne-Billancourt"
          },
          "postalPrefix": "92"
        },
        {
          "names": {
            "en": "Saint-Denis",
            "zhCN": "Saint-Denis"
          },
          "postalPrefix": "93"
        },
        {
          "names": {
            "en": "Argenteuil",
            "zhCN": "Argenteuil"
          },
          "postalPrefix": "95"
        },
        {
          "names": {
            "en": "Montreuil",
            "zhCN": "Montreuil"
          },
          "postalPrefix": "93"
        }
      ]
    },
    "PAC": {
      "code": "PAC",
      "names": {
        "en": "Provence-Alpes-Côte d'Azur",
        "zhCN": "普罗旺斯-阿尔卑斯-蓝色海岸"
      },
      "cities": [
        {
          "names": {
            "en": "Marseille",
            "zhCN": "Marseille"
          },
          "postalPrefix": "13"
        },
        {
          "names": {
            "en": "Nice",
            "zhCN": "Nice"
          },
          "postalPrefix": "06"
        },
        {
          "names": {
            "en": "Toulon",
            "zhCN": "Toulon"
          },
          "postalPrefix": "83"
        },
        {
          "names": {
            "en": "Aix-en-Provence",
            "zhCN": "Aix-en-Provence"
          },
          "postalPrefix": "13"
        },
        {
          "names": {
            "en": "Antibes",
            "zhCN": "Antibes"
          },
          "postalPrefix": "06"
        }
      ]
    },
    "ARA": {
      "code": "ARA",
      "names": {
        "en": "Auvergne-Rhône-Alpes",
        "zhCN": "奥弗涅-罗讷-阿尔卑斯"
      },
      "cities": [
        {
          "names": {
            "en": "Lyon",
            "zhCN": "Lyon"
          },
          "postalPrefix": "69"
        },
        {
          "names": {
            "en": "Grenoble",
            "zhCN": "Grenoble"
          },
          "postalPrefix": "38"
        },
        {
          "names": {
            "en": "Saint-Étienne",
            "zhCN": "Saint-Étienne"
          },
          "postalPrefix": "42"
        },
        {
          "names": {
            "en": "Villeurbanne",
            "zhCN": "Villeurbanne"
          },
          "postalPrefix": "69"
        },
        {
          "names": {
            "en": "Clermont-Ferrand",
            "zhCN": "Clermont-Ferrand"
          },
          "postalPrefix": "63"
        }
      ]
    },
    "NAQ": {
      "code": "NAQ",
      "names": {
        "en": "Nouvelle-Aquitaine",
        "zhCN": "新阿基坦"
      },
      "cities": [
        {
          "names": {
            "en": "Bordeaux",
            "zhCN": "Bordeaux"
          },
          "postalPrefix": "33"
        },
        {
          "names": {
            "en": "Limoges",
            "zhCN": "Limoges"
          },
          "postalPrefix": "87"
        },
        {
          "names": {
            "en": "Poitiers",
            "zhCN": "Poitiers"
          },
          "postalPrefix": "86"
        },
        {
          "names": {
            "en": "Pau",
            "zhCN": "Pau"
          },
          "postalPrefix": "64"
        },
        {
          "names": {
            "en": "La Rochelle",
            "zhCN": "La Rochelle"
          },
          "postalPrefix": "17"
        }
      ]
    },
    "OCC": {
      "code": "OCC",
      "names": {
        "en": "Occitanie",
        "zhCN": "奥克西塔尼"
      },
      "cities": [
        {
          "names": {
            "en": "Toulouse",
            "zhCN": "Toulouse"
          },
          "postalPrefix": "31"
        },
        {
          "names": {
            "en": "Montpellier",
            "zhCN": "Montpellier"
          },
          "postalPrefix": "34"
        },
        {
          "names": {
            "en": "Nîmes",
            "zhCN": "Nîmes"
          },
          "postalPrefix": "30"
        },
        {
          "names": {
            "en": "Perpignan",
            "zhCN": "Perpignan"
          },
          "postalPrefix": "66"
        },
        {
          "names": {
            "en": "Béziers",
            "zhCN": "Béziers"
          },
          "postalPrefix": "34"
        }
      ]
    },
    "HDF": {
      "code": "HDF",
      "names": {
        "en": "Hauts-de-France",
        "zhCN": "上法兰西"
      },
      "cities": [
        {
          "names": {
            "en": "Lille",
            "zhCN": "Lille"
          },
          "postalPrefix": "59"
        },
        {
          "names": {
            "en": "Amiens",
            "zhCN": "Amiens"
          },
          "postalPrefix": "80"
        },
        {
          "names": {
            "en": "Roubaix",
            "zhCN": "Roubaix"
          },
          "postalPrefix": "59"
        },
        {
          "names": {
            "en": "Tourcoing",
            "zhCN": "Tourcoing"
          },
          "postalPrefix": "59"
        },
        {
          "names": {
            "en": "Dunkerque",
            "zhCN": "Dunkerque"
          },
          "postalPrefix": "59"
        }
      ]
    },
    "GES": {
      "code": "GES",
      "names": {
        "en": "Grand Est",
        "zhCN": "大东部"
      },
      "cities": [
        {
          "names": {
            "en": "Strasbourg",
            "zhCN": "Strasbourg"
          },
          "postalPrefix": "67"
        },
        {
          "names": {
            "en": "Nancy",
            "zhCN": "Nancy"
          },
          "postalPrefix": "54"
        },
        {
          "names": {
            "en": "Metz",
            "zhCN": "Metz"
          },
          "postalPrefix": "57"
        },
        {
          "names": {
            "en": "Reims",
            "zhCN": "Reims"
          },
          "postalPrefix": "51"
        },
        {
          "names": {
            "en": "Mulhouse",
            "zhCN": "Mulhouse"
          },
          "postalPrefix": "68"
        }
      ]
    },
    "NOR": {
      "code": "NOR",
      "names": {
        "en": "Normandy",
        "zhCN": "诺曼底",
        "native": "Normandie"
      },
      "cities": [
        {
          "names": {
            "en": "Rouen",
            "zhCN": "Rouen"
          },
          "postalPrefix": "76"
        },
        {
          "names": {
            "en": "Le Havre",
            "zhCN": "Le Havre"
          },
          "postalPrefix": "76"
        },
        {
          "names": {
            "en": "Caen",
            "zhCN": "Caen"
          },
          "postalPrefix": "14"
        },
        {
          "names": {
            "en": "Cherbourg",
            "zhCN": "Cherbourg"
          },
          "postalPrefix": "50"
        },
        {
          "names": {
            "en": "Évreux",
            "zhCN": "Évreux"
          },
          "postalPrefix": "27"
        }
      ]
    }
  }
} satisfies CountryData
