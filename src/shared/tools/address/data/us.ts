/** Ported from E:\projects\地址生成器站点\script.js countryData.us. */
import type { CountryData } from './types'

export const US_COUNTRY = {
  "code": "us",
  "names": {
    "en": "United States",
    "zhCN": "美国"
  },
  "iso2": "US",
  "postalRule": "us-zip5",
  "phoneRule": "us",
  "identityRule": "ssn",
  "passportRule": "us",
  "addressFormat": "us",
  "streets": [
    "Main St",
    "Oak Ave",
    "Park Rd",
    "Elm St",
    "Washington Blvd",
    "First Ave",
    "Second St",
    "Third Ave",
    "Maple Dr",
    "Cedar Ln",
    "Birch Rd",
    "Pine St",
    "Lake Dr",
    "Hill Rd",
    "Walnut Ave",
    "Sunset Blvd",
    "Broadway",
    "Church St",
    "Market St",
    "Highland Ave"
  ],
  "firstNames": [
    "James",
    "John",
    "Robert",
    "Michael",
    "William",
    "David",
    "Richard",
    "Joseph",
    "Mary",
    "Patricia",
    "Jennifer",
    "Linda",
    "Barbara",
    "Elizabeth",
    "Susan",
    "Jessica",
    "Sarah",
    "Karen",
    "Lisa",
    "Nancy",
    "Betty",
    "Ashley",
    "Kimberly",
    "Emily",
    "Donna",
    "Michelle"
  ],
  "lastNames": [
    "Smith",
    "Johnson",
    "Williams",
    "Brown",
    "Jones",
    "Garcia",
    "Miller",
    "Davis",
    "Rodriguez",
    "Martinez",
    "Hernandez",
    "Lopez",
    "Gonzalez",
    "Wilson",
    "Anderson",
    "Thomas",
    "Taylor",
    "Moore",
    "Jackson",
    "Martin",
    "Lee",
    "Perez",
    "Thompson",
    "White",
    "Harris",
    "Sanchez",
    "Clark",
    "Ramirez",
    "Lewis",
    "Robinson"
  ],
  "phoneAreaCodes": [
    "201",
    "202",
    "212",
    "213",
    "305",
    "310",
    "312",
    "404",
    "415",
    "469",
    "503",
    "512",
    "602",
    "614",
    "702",
    "713",
    "817",
    "858",
    "917"
  ],
  "regions": {
    "AL": {
      "code": "AL",
      "names": {
        "en": "Alabama",
        "zhCN": "阿拉巴马州"
      },
      "cities": [
        {
          "names": {
            "en": "Birmingham",
            "zhCN": "Birmingham"
          },
          "postalPrefix": "352"
        },
        {
          "names": {
            "en": "Montgomery",
            "zhCN": "Montgomery"
          },
          "postalPrefix": "361"
        },
        {
          "names": {
            "en": "Mobile",
            "zhCN": "Mobile"
          },
          "postalPrefix": "366"
        },
        {
          "names": {
            "en": "Huntsville",
            "zhCN": "Huntsville"
          },
          "postalPrefix": "358"
        },
        {
          "names": {
            "en": "Tuscaloosa",
            "zhCN": "Tuscaloosa"
          },
          "postalPrefix": "354"
        }
      ]
    },
    "AK": {
      "code": "AK",
      "names": {
        "en": "Alaska",
        "zhCN": "阿拉斯加州"
      },
      "cities": [
        {
          "names": {
            "en": "Anchorage",
            "zhCN": "Anchorage"
          },
          "postalPrefix": "995"
        },
        {
          "names": {
            "en": "Fairbanks",
            "zhCN": "Fairbanks"
          },
          "postalPrefix": "997"
        },
        {
          "names": {
            "en": "Juneau",
            "zhCN": "Juneau"
          },
          "postalPrefix": "998"
        },
        {
          "names": {
            "en": "Sitka",
            "zhCN": "Sitka"
          },
          "postalPrefix": "998"
        },
        {
          "names": {
            "en": "Ketchikan",
            "zhCN": "Ketchikan"
          },
          "postalPrefix": "999"
        }
      ]
    },
    "AZ": {
      "code": "AZ",
      "names": {
        "en": "Arizona",
        "zhCN": "亚利桑那州"
      },
      "cities": [
        {
          "names": {
            "en": "Phoenix",
            "zhCN": "Phoenix"
          },
          "postalPrefix": "850"
        },
        {
          "names": {
            "en": "Tucson",
            "zhCN": "Tucson"
          },
          "postalPrefix": "857"
        },
        {
          "names": {
            "en": "Mesa",
            "zhCN": "Mesa"
          },
          "postalPrefix": "852"
        },
        {
          "names": {
            "en": "Chandler",
            "zhCN": "Chandler"
          },
          "postalPrefix": "852"
        },
        {
          "names": {
            "en": "Scottsdale",
            "zhCN": "Scottsdale"
          },
          "postalPrefix": "852"
        }
      ]
    },
    "AR": {
      "code": "AR",
      "names": {
        "en": "Arkansas",
        "zhCN": "阿肯色州"
      },
      "cities": [
        {
          "names": {
            "en": "Little Rock",
            "zhCN": "Little Rock"
          },
          "postalPrefix": "722"
        },
        {
          "names": {
            "en": "Fort Smith",
            "zhCN": "Fort Smith"
          },
          "postalPrefix": "729"
        },
        {
          "names": {
            "en": "Fayetteville",
            "zhCN": "Fayetteville"
          },
          "postalPrefix": "727"
        },
        {
          "names": {
            "en": "Springdale",
            "zhCN": "Springdale"
          },
          "postalPrefix": "727"
        },
        {
          "names": {
            "en": "Jonesboro",
            "zhCN": "Jonesboro"
          },
          "postalPrefix": "724"
        }
      ]
    },
    "CA": {
      "code": "CA",
      "names": {
        "en": "California",
        "zhCN": "加利福尼亚州"
      },
      "cities": [
        {
          "names": {
            "en": "Los Angeles",
            "zhCN": "Los Angeles"
          },
          "postalPrefix": "900"
        },
        {
          "names": {
            "en": "San Francisco",
            "zhCN": "San Francisco"
          },
          "postalPrefix": "941"
        },
        {
          "names": {
            "en": "San Diego",
            "zhCN": "San Diego"
          },
          "postalPrefix": "921"
        },
        {
          "names": {
            "en": "Sacramento",
            "zhCN": "Sacramento"
          },
          "postalPrefix": "958"
        },
        {
          "names": {
            "en": "San Jose",
            "zhCN": "San Jose"
          },
          "postalPrefix": "951"
        }
      ]
    },
    "CO": {
      "code": "CO",
      "names": {
        "en": "Colorado",
        "zhCN": "科罗拉多州"
      },
      "cities": [
        {
          "names": {
            "en": "Denver",
            "zhCN": "Denver"
          },
          "postalPrefix": "802"
        },
        {
          "names": {
            "en": "Colorado Springs",
            "zhCN": "Colorado Springs"
          },
          "postalPrefix": "809"
        },
        {
          "names": {
            "en": "Aurora",
            "zhCN": "Aurora"
          },
          "postalPrefix": "800"
        },
        {
          "names": {
            "en": "Fort Collins",
            "zhCN": "Fort Collins"
          },
          "postalPrefix": "805"
        },
        {
          "names": {
            "en": "Boulder",
            "zhCN": "Boulder"
          },
          "postalPrefix": "803"
        }
      ]
    },
    "CT": {
      "code": "CT",
      "names": {
        "en": "Connecticut",
        "zhCN": "康涅狄格州"
      },
      "cities": [
        {
          "names": {
            "en": "Bridgeport",
            "zhCN": "Bridgeport"
          },
          "postalPrefix": "066"
        },
        {
          "names": {
            "en": "New Haven",
            "zhCN": "New Haven"
          },
          "postalPrefix": "065"
        },
        {
          "names": {
            "en": "Hartford",
            "zhCN": "Hartford"
          },
          "postalPrefix": "061"
        },
        {
          "names": {
            "en": "Stamford",
            "zhCN": "Stamford"
          },
          "postalPrefix": "069"
        },
        {
          "names": {
            "en": "Waterbury",
            "zhCN": "Waterbury"
          },
          "postalPrefix": "067"
        }
      ]
    },
    "DE": {
      "code": "DE",
      "names": {
        "en": "Delaware",
        "zhCN": "特拉华州"
      },
      "cities": [
        {
          "names": {
            "en": "Wilmington",
            "zhCN": "Wilmington"
          },
          "postalPrefix": "198"
        },
        {
          "names": {
            "en": "Dover",
            "zhCN": "Dover"
          },
          "postalPrefix": "199"
        },
        {
          "names": {
            "en": "Newark",
            "zhCN": "Newark"
          },
          "postalPrefix": "197"
        },
        {
          "names": {
            "en": "Middletown",
            "zhCN": "Middletown"
          },
          "postalPrefix": "197"
        },
        {
          "names": {
            "en": "Smyrna",
            "zhCN": "Smyrna"
          },
          "postalPrefix": "199"
        }
      ]
    },
    "DC": {
      "code": "DC",
      "names": {
        "en": "District of Columbia",
        "zhCN": "华盛顿特区"
      },
      "cities": [
        {
          "names": {
            "en": "Washington",
            "zhCN": "Washington"
          },
          "postalPrefix": "200"
        }
      ]
    },
    "FL": {
      "code": "FL",
      "names": {
        "en": "Florida",
        "zhCN": "佛罗里达州"
      },
      "cities": [
        {
          "names": {
            "en": "Miami",
            "zhCN": "Miami"
          },
          "postalPrefix": "331"
        },
        {
          "names": {
            "en": "Orlando",
            "zhCN": "Orlando"
          },
          "postalPrefix": "328"
        },
        {
          "names": {
            "en": "Tampa",
            "zhCN": "Tampa"
          },
          "postalPrefix": "336"
        },
        {
          "names": {
            "en": "Jacksonville",
            "zhCN": "Jacksonville"
          },
          "postalPrefix": "322"
        },
        {
          "names": {
            "en": "Tallahassee",
            "zhCN": "Tallahassee"
          },
          "postalPrefix": "323"
        }
      ]
    },
    "GA": {
      "code": "GA",
      "names": {
        "en": "Georgia",
        "zhCN": "佐治亚州"
      },
      "cities": [
        {
          "names": {
            "en": "Atlanta",
            "zhCN": "Atlanta"
          },
          "postalPrefix": "303"
        },
        {
          "names": {
            "en": "Augusta",
            "zhCN": "Augusta"
          },
          "postalPrefix": "309"
        },
        {
          "names": {
            "en": "Savannah",
            "zhCN": "Savannah"
          },
          "postalPrefix": "314"
        },
        {
          "names": {
            "en": "Athens",
            "zhCN": "Athens"
          },
          "postalPrefix": "306"
        },
        {
          "names": {
            "en": "Macon",
            "zhCN": "Macon"
          },
          "postalPrefix": "312"
        }
      ]
    },
    "HI": {
      "code": "HI",
      "names": {
        "en": "Hawaii",
        "zhCN": "夏威夷州"
      },
      "cities": [
        {
          "names": {
            "en": "Honolulu",
            "zhCN": "Honolulu"
          },
          "postalPrefix": "968"
        },
        {
          "names": {
            "en": "Hilo",
            "zhCN": "Hilo"
          },
          "postalPrefix": "967"
        },
        {
          "names": {
            "en": "Kailua",
            "zhCN": "Kailua"
          },
          "postalPrefix": "967"
        },
        {
          "names": {
            "en": "Kapolei",
            "zhCN": "Kapolei"
          },
          "postalPrefix": "967"
        },
        {
          "names": {
            "en": "Pearl City",
            "zhCN": "Pearl City"
          },
          "postalPrefix": "967"
        }
      ]
    },
    "ID": {
      "code": "ID",
      "names": {
        "en": "Idaho",
        "zhCN": "爱达荷州"
      },
      "cities": [
        {
          "names": {
            "en": "Boise",
            "zhCN": "Boise"
          },
          "postalPrefix": "837"
        },
        {
          "names": {
            "en": "Meridian",
            "zhCN": "Meridian"
          },
          "postalPrefix": "836"
        },
        {
          "names": {
            "en": "Nampa",
            "zhCN": "Nampa"
          },
          "postalPrefix": "836"
        },
        {
          "names": {
            "en": "Idaho Falls",
            "zhCN": "Idaho Falls"
          },
          "postalPrefix": "834"
        },
        {
          "names": {
            "en": "Pocatello",
            "zhCN": "Pocatello"
          },
          "postalPrefix": "832"
        }
      ]
    },
    "IL": {
      "code": "IL",
      "names": {
        "en": "Illinois",
        "zhCN": "伊利诺伊州"
      },
      "cities": [
        {
          "names": {
            "en": "Chicago",
            "zhCN": "Chicago"
          },
          "postalPrefix": "606"
        },
        {
          "names": {
            "en": "Aurora",
            "zhCN": "Aurora"
          },
          "postalPrefix": "605"
        },
        {
          "names": {
            "en": "Rockford",
            "zhCN": "Rockford"
          },
          "postalPrefix": "611"
        },
        {
          "names": {
            "en": "Joliet",
            "zhCN": "Joliet"
          },
          "postalPrefix": "604"
        },
        {
          "names": {
            "en": "Naperville",
            "zhCN": "Naperville"
          },
          "postalPrefix": "605"
        }
      ]
    },
    "IN": {
      "code": "IN",
      "names": {
        "en": "Indiana",
        "zhCN": "印第安纳州"
      },
      "cities": [
        {
          "names": {
            "en": "Indianapolis",
            "zhCN": "Indianapolis"
          },
          "postalPrefix": "462"
        },
        {
          "names": {
            "en": "Fort Wayne",
            "zhCN": "Fort Wayne"
          },
          "postalPrefix": "468"
        },
        {
          "names": {
            "en": "Evansville",
            "zhCN": "Evansville"
          },
          "postalPrefix": "477"
        },
        {
          "names": {
            "en": "South Bend",
            "zhCN": "South Bend"
          },
          "postalPrefix": "466"
        },
        {
          "names": {
            "en": "Carmel",
            "zhCN": "Carmel"
          },
          "postalPrefix": "460"
        }
      ]
    },
    "IA": {
      "code": "IA",
      "names": {
        "en": "Iowa",
        "zhCN": "爱荷华州"
      },
      "cities": [
        {
          "names": {
            "en": "Des Moines",
            "zhCN": "Des Moines"
          },
          "postalPrefix": "503"
        },
        {
          "names": {
            "en": "Cedar Rapids",
            "zhCN": "Cedar Rapids"
          },
          "postalPrefix": "524"
        },
        {
          "names": {
            "en": "Davenport",
            "zhCN": "Davenport"
          },
          "postalPrefix": "528"
        },
        {
          "names": {
            "en": "Sioux City",
            "zhCN": "Sioux City"
          },
          "postalPrefix": "511"
        },
        {
          "names": {
            "en": "Iowa City",
            "zhCN": "Iowa City"
          },
          "postalPrefix": "522"
        }
      ]
    },
    "KS": {
      "code": "KS",
      "names": {
        "en": "Kansas",
        "zhCN": "堪萨斯州"
      },
      "cities": [
        {
          "names": {
            "en": "Wichita",
            "zhCN": "Wichita"
          },
          "postalPrefix": "672"
        },
        {
          "names": {
            "en": "Overland Park",
            "zhCN": "Overland Park"
          },
          "postalPrefix": "662"
        },
        {
          "names": {
            "en": "Kansas City",
            "zhCN": "Kansas City"
          },
          "postalPrefix": "661"
        },
        {
          "names": {
            "en": "Olathe",
            "zhCN": "Olathe"
          },
          "postalPrefix": "660"
        },
        {
          "names": {
            "en": "Topeka",
            "zhCN": "Topeka"
          },
          "postalPrefix": "666"
        }
      ]
    },
    "KY": {
      "code": "KY",
      "names": {
        "en": "Kentucky",
        "zhCN": "肯塔基州"
      },
      "cities": [
        {
          "names": {
            "en": "Louisville",
            "zhCN": "Louisville"
          },
          "postalPrefix": "402"
        },
        {
          "names": {
            "en": "Lexington",
            "zhCN": "Lexington"
          },
          "postalPrefix": "405"
        },
        {
          "names": {
            "en": "Bowling Green",
            "zhCN": "Bowling Green"
          },
          "postalPrefix": "421"
        },
        {
          "names": {
            "en": "Owensboro",
            "zhCN": "Owensboro"
          },
          "postalPrefix": "423"
        },
        {
          "names": {
            "en": "Covington",
            "zhCN": "Covington"
          },
          "postalPrefix": "410"
        }
      ]
    },
    "LA": {
      "code": "LA",
      "names": {
        "en": "Louisiana",
        "zhCN": "路易斯安那州"
      },
      "cities": [
        {
          "names": {
            "en": "New Orleans",
            "zhCN": "New Orleans"
          },
          "postalPrefix": "701"
        },
        {
          "names": {
            "en": "Baton Rouge",
            "zhCN": "Baton Rouge"
          },
          "postalPrefix": "708"
        },
        {
          "names": {
            "en": "Shreveport",
            "zhCN": "Shreveport"
          },
          "postalPrefix": "711"
        },
        {
          "names": {
            "en": "Lafayette",
            "zhCN": "Lafayette"
          },
          "postalPrefix": "705"
        },
        {
          "names": {
            "en": "Lake Charles",
            "zhCN": "Lake Charles"
          },
          "postalPrefix": "706"
        }
      ]
    },
    "ME": {
      "code": "ME",
      "names": {
        "en": "Maine",
        "zhCN": "缅因州"
      },
      "cities": [
        {
          "names": {
            "en": "Portland",
            "zhCN": "Portland"
          },
          "postalPrefix": "041"
        },
        {
          "names": {
            "en": "Lewiston",
            "zhCN": "Lewiston"
          },
          "postalPrefix": "042"
        },
        {
          "names": {
            "en": "Bangor",
            "zhCN": "Bangor"
          },
          "postalPrefix": "044"
        },
        {
          "names": {
            "en": "South Portland",
            "zhCN": "South Portland"
          },
          "postalPrefix": "041"
        },
        {
          "names": {
            "en": "Auburn",
            "zhCN": "Auburn"
          },
          "postalPrefix": "042"
        }
      ]
    },
    "MD": {
      "code": "MD",
      "names": {
        "en": "Maryland",
        "zhCN": "马里兰州"
      },
      "cities": [
        {
          "names": {
            "en": "Baltimore",
            "zhCN": "Baltimore"
          },
          "postalPrefix": "212"
        },
        {
          "names": {
            "en": "Frederick",
            "zhCN": "Frederick"
          },
          "postalPrefix": "217"
        },
        {
          "names": {
            "en": "Rockville",
            "zhCN": "Rockville"
          },
          "postalPrefix": "208"
        },
        {
          "names": {
            "en": "Gaithersburg",
            "zhCN": "Gaithersburg"
          },
          "postalPrefix": "208"
        },
        {
          "names": {
            "en": "Bowie",
            "zhCN": "Bowie"
          },
          "postalPrefix": "207"
        }
      ]
    },
    "MA": {
      "code": "MA",
      "names": {
        "en": "Massachusetts",
        "zhCN": "马萨诸塞州"
      },
      "cities": [
        {
          "names": {
            "en": "Boston",
            "zhCN": "Boston"
          },
          "postalPrefix": "021"
        },
        {
          "names": {
            "en": "Worcester",
            "zhCN": "Worcester"
          },
          "postalPrefix": "016"
        },
        {
          "names": {
            "en": "Springfield",
            "zhCN": "Springfield"
          },
          "postalPrefix": "011"
        },
        {
          "names": {
            "en": "Cambridge",
            "zhCN": "Cambridge"
          },
          "postalPrefix": "021"
        },
        {
          "names": {
            "en": "Lowell",
            "zhCN": "Lowell"
          },
          "postalPrefix": "018"
        }
      ]
    },
    "MI": {
      "code": "MI",
      "names": {
        "en": "Michigan",
        "zhCN": "密歇根州"
      },
      "cities": [
        {
          "names": {
            "en": "Detroit",
            "zhCN": "Detroit"
          },
          "postalPrefix": "482"
        },
        {
          "names": {
            "en": "Grand Rapids",
            "zhCN": "Grand Rapids"
          },
          "postalPrefix": "495"
        },
        {
          "names": {
            "en": "Ann Arbor",
            "zhCN": "Ann Arbor"
          },
          "postalPrefix": "481"
        },
        {
          "names": {
            "en": "Lansing",
            "zhCN": "Lansing"
          },
          "postalPrefix": "489"
        },
        {
          "names": {
            "en": "Flint",
            "zhCN": "Flint"
          },
          "postalPrefix": "485"
        }
      ]
    },
    "MN": {
      "code": "MN",
      "names": {
        "en": "Minnesota",
        "zhCN": "明尼苏达州"
      },
      "cities": [
        {
          "names": {
            "en": "Minneapolis",
            "zhCN": "Minneapolis"
          },
          "postalPrefix": "554"
        },
        {
          "names": {
            "en": "Saint Paul",
            "zhCN": "Saint Paul"
          },
          "postalPrefix": "551"
        },
        {
          "names": {
            "en": "Rochester",
            "zhCN": "Rochester"
          },
          "postalPrefix": "559"
        },
        {
          "names": {
            "en": "Duluth",
            "zhCN": "Duluth"
          },
          "postalPrefix": "558"
        },
        {
          "names": {
            "en": "Bloomington",
            "zhCN": "Bloomington"
          },
          "postalPrefix": "554"
        }
      ]
    },
    "MS": {
      "code": "MS",
      "names": {
        "en": "Mississippi",
        "zhCN": "密西西比州"
      },
      "cities": [
        {
          "names": {
            "en": "Jackson",
            "zhCN": "Jackson"
          },
          "postalPrefix": "392"
        },
        {
          "names": {
            "en": "Gulfport",
            "zhCN": "Gulfport"
          },
          "postalPrefix": "395"
        },
        {
          "names": {
            "en": "Southaven",
            "zhCN": "Southaven"
          },
          "postalPrefix": "386"
        },
        {
          "names": {
            "en": "Hattiesburg",
            "zhCN": "Hattiesburg"
          },
          "postalPrefix": "394"
        },
        {
          "names": {
            "en": "Biloxi",
            "zhCN": "Biloxi"
          },
          "postalPrefix": "395"
        }
      ]
    },
    "MO": {
      "code": "MO",
      "names": {
        "en": "Missouri",
        "zhCN": "密苏里州"
      },
      "cities": [
        {
          "names": {
            "en": "Kansas City",
            "zhCN": "Kansas City"
          },
          "postalPrefix": "641"
        },
        {
          "names": {
            "en": "St. Louis",
            "zhCN": "St. Louis"
          },
          "postalPrefix": "631"
        },
        {
          "names": {
            "en": "Springfield",
            "zhCN": "Springfield"
          },
          "postalPrefix": "658"
        },
        {
          "names": {
            "en": "Columbia",
            "zhCN": "Columbia"
          },
          "postalPrefix": "652"
        },
        {
          "names": {
            "en": "Independence",
            "zhCN": "Independence"
          },
          "postalPrefix": "640"
        }
      ]
    },
    "MT": {
      "code": "MT",
      "names": {
        "en": "Montana",
        "zhCN": "蒙大拿州"
      },
      "cities": [
        {
          "names": {
            "en": "Billings",
            "zhCN": "Billings"
          },
          "postalPrefix": "591"
        },
        {
          "names": {
            "en": "Missoula",
            "zhCN": "Missoula"
          },
          "postalPrefix": "598"
        },
        {
          "names": {
            "en": "Great Falls",
            "zhCN": "Great Falls"
          },
          "postalPrefix": "594"
        },
        {
          "names": {
            "en": "Bozeman",
            "zhCN": "Bozeman"
          },
          "postalPrefix": "597"
        },
        {
          "names": {
            "en": "Helena",
            "zhCN": "Helena"
          },
          "postalPrefix": "596"
        }
      ]
    },
    "NE": {
      "code": "NE",
      "names": {
        "en": "Nebraska",
        "zhCN": "内布拉斯加州"
      },
      "cities": [
        {
          "names": {
            "en": "Omaha",
            "zhCN": "Omaha"
          },
          "postalPrefix": "681"
        },
        {
          "names": {
            "en": "Lincoln",
            "zhCN": "Lincoln"
          },
          "postalPrefix": "685"
        },
        {
          "names": {
            "en": "Bellevue",
            "zhCN": "Bellevue"
          },
          "postalPrefix": "680"
        },
        {
          "names": {
            "en": "Grand Island",
            "zhCN": "Grand Island"
          },
          "postalPrefix": "688"
        },
        {
          "names": {
            "en": "Kearney",
            "zhCN": "Kearney"
          },
          "postalPrefix": "688"
        }
      ]
    },
    "NV": {
      "code": "NV",
      "names": {
        "en": "Nevada",
        "zhCN": "内华达州"
      },
      "cities": [
        {
          "names": {
            "en": "Las Vegas",
            "zhCN": "Las Vegas"
          },
          "postalPrefix": "891"
        },
        {
          "names": {
            "en": "Reno",
            "zhCN": "Reno"
          },
          "postalPrefix": "895"
        },
        {
          "names": {
            "en": "Henderson",
            "zhCN": "Henderson"
          },
          "postalPrefix": "890"
        },
        {
          "names": {
            "en": "North Las Vegas",
            "zhCN": "North Las Vegas"
          },
          "postalPrefix": "890"
        },
        {
          "names": {
            "en": "Sparks",
            "zhCN": "Sparks"
          },
          "postalPrefix": "894"
        }
      ]
    },
    "NH": {
      "code": "NH",
      "names": {
        "en": "New Hampshire",
        "zhCN": "新罕布什尔州"
      },
      "cities": [
        {
          "names": {
            "en": "Manchester",
            "zhCN": "Manchester"
          },
          "postalPrefix": "031"
        },
        {
          "names": {
            "en": "Nashua",
            "zhCN": "Nashua"
          },
          "postalPrefix": "030"
        },
        {
          "names": {
            "en": "Concord",
            "zhCN": "Concord"
          },
          "postalPrefix": "033"
        },
        {
          "names": {
            "en": "Derry",
            "zhCN": "Derry"
          },
          "postalPrefix": "030"
        },
        {
          "names": {
            "en": "Dover",
            "zhCN": "Dover"
          },
          "postalPrefix": "038"
        }
      ]
    },
    "NJ": {
      "code": "NJ",
      "names": {
        "en": "New Jersey",
        "zhCN": "新泽西州"
      },
      "cities": [
        {
          "names": {
            "en": "Newark",
            "zhCN": "Newark"
          },
          "postalPrefix": "071"
        },
        {
          "names": {
            "en": "Jersey City",
            "zhCN": "Jersey City"
          },
          "postalPrefix": "073"
        },
        {
          "names": {
            "en": "Paterson",
            "zhCN": "Paterson"
          },
          "postalPrefix": "075"
        },
        {
          "names": {
            "en": "Elizabeth",
            "zhCN": "Elizabeth"
          },
          "postalPrefix": "072"
        },
        {
          "names": {
            "en": "Trenton",
            "zhCN": "Trenton"
          },
          "postalPrefix": "086"
        }
      ]
    },
    "NM": {
      "code": "NM",
      "names": {
        "en": "New Mexico",
        "zhCN": "新墨西哥州"
      },
      "cities": [
        {
          "names": {
            "en": "Albuquerque",
            "zhCN": "Albuquerque"
          },
          "postalPrefix": "871"
        },
        {
          "names": {
            "en": "Las Cruces",
            "zhCN": "Las Cruces"
          },
          "postalPrefix": "880"
        },
        {
          "names": {
            "en": "Santa Fe",
            "zhCN": "Santa Fe"
          },
          "postalPrefix": "875"
        },
        {
          "names": {
            "en": "Rio Rancho",
            "zhCN": "Rio Rancho"
          },
          "postalPrefix": "871"
        },
        {
          "names": {
            "en": "Roswell",
            "zhCN": "Roswell"
          },
          "postalPrefix": "882"
        }
      ]
    },
    "NY": {
      "code": "NY",
      "names": {
        "en": "New York",
        "zhCN": "纽约州"
      },
      "cities": [
        {
          "names": {
            "en": "New York City",
            "zhCN": "New York City"
          },
          "postalPrefix": "100"
        },
        {
          "names": {
            "en": "Buffalo",
            "zhCN": "Buffalo"
          },
          "postalPrefix": "142"
        },
        {
          "names": {
            "en": "Rochester",
            "zhCN": "Rochester"
          },
          "postalPrefix": "146"
        },
        {
          "names": {
            "en": "Syracuse",
            "zhCN": "Syracuse"
          },
          "postalPrefix": "132"
        },
        {
          "names": {
            "en": "Albany",
            "zhCN": "Albany"
          },
          "postalPrefix": "122"
        }
      ]
    },
    "NC": {
      "code": "NC",
      "names": {
        "en": "North Carolina",
        "zhCN": "北卡罗来纳州"
      },
      "cities": [
        {
          "names": {
            "en": "Charlotte",
            "zhCN": "Charlotte"
          },
          "postalPrefix": "282"
        },
        {
          "names": {
            "en": "Raleigh",
            "zhCN": "Raleigh"
          },
          "postalPrefix": "276"
        },
        {
          "names": {
            "en": "Greensboro",
            "zhCN": "Greensboro"
          },
          "postalPrefix": "274"
        },
        {
          "names": {
            "en": "Durham",
            "zhCN": "Durham"
          },
          "postalPrefix": "277"
        },
        {
          "names": {
            "en": "Chapel Hill",
            "zhCN": "Chapel Hill"
          },
          "postalPrefix": "275"
        }
      ]
    },
    "ND": {
      "code": "ND",
      "names": {
        "en": "North Dakota",
        "zhCN": "北达科他州"
      },
      "cities": [
        {
          "names": {
            "en": "Fargo",
            "zhCN": "Fargo"
          },
          "postalPrefix": "581"
        },
        {
          "names": {
            "en": "Bismarck",
            "zhCN": "Bismarck"
          },
          "postalPrefix": "585"
        },
        {
          "names": {
            "en": "Grand Forks",
            "zhCN": "Grand Forks"
          },
          "postalPrefix": "582"
        },
        {
          "names": {
            "en": "Minot",
            "zhCN": "Minot"
          },
          "postalPrefix": "587"
        },
        {
          "names": {
            "en": "West Fargo",
            "zhCN": "West Fargo"
          },
          "postalPrefix": "580"
        }
      ]
    },
    "OH": {
      "code": "OH",
      "names": {
        "en": "Ohio",
        "zhCN": "俄亥俄州"
      },
      "cities": [
        {
          "names": {
            "en": "Columbus",
            "zhCN": "Columbus"
          },
          "postalPrefix": "432"
        },
        {
          "names": {
            "en": "Cleveland",
            "zhCN": "Cleveland"
          },
          "postalPrefix": "441"
        },
        {
          "names": {
            "en": "Cincinnati",
            "zhCN": "Cincinnati"
          },
          "postalPrefix": "452"
        },
        {
          "names": {
            "en": "Toledo",
            "zhCN": "Toledo"
          },
          "postalPrefix": "436"
        },
        {
          "names": {
            "en": "Akron",
            "zhCN": "Akron"
          },
          "postalPrefix": "443"
        }
      ]
    },
    "OK": {
      "code": "OK",
      "names": {
        "en": "Oklahoma",
        "zhCN": "俄克拉荷马州"
      },
      "cities": [
        {
          "names": {
            "en": "Oklahoma City",
            "zhCN": "Oklahoma City"
          },
          "postalPrefix": "731"
        },
        {
          "names": {
            "en": "Tulsa",
            "zhCN": "Tulsa"
          },
          "postalPrefix": "741"
        },
        {
          "names": {
            "en": "Norman",
            "zhCN": "Norman"
          },
          "postalPrefix": "730"
        },
        {
          "names": {
            "en": "Broken Arrow",
            "zhCN": "Broken Arrow"
          },
          "postalPrefix": "740"
        },
        {
          "names": {
            "en": "Edmond",
            "zhCN": "Edmond"
          },
          "postalPrefix": "730"
        }
      ]
    },
    "OR": {
      "code": "OR",
      "names": {
        "en": "Oregon",
        "zhCN": "俄勒冈州"
      },
      "cities": [
        {
          "names": {
            "en": "Portland",
            "zhCN": "Portland"
          },
          "postalPrefix": "972"
        },
        {
          "names": {
            "en": "Salem",
            "zhCN": "Salem"
          },
          "postalPrefix": "973"
        },
        {
          "names": {
            "en": "Eugene",
            "zhCN": "Eugene"
          },
          "postalPrefix": "974"
        },
        {
          "names": {
            "en": "Gresham",
            "zhCN": "Gresham"
          },
          "postalPrefix": "970"
        },
        {
          "names": {
            "en": "Hillsboro",
            "zhCN": "Hillsboro"
          },
          "postalPrefix": "971"
        }
      ]
    },
    "PA": {
      "code": "PA",
      "names": {
        "en": "Pennsylvania",
        "zhCN": "宾夕法尼亚州"
      },
      "cities": [
        {
          "names": {
            "en": "Philadelphia",
            "zhCN": "Philadelphia"
          },
          "postalPrefix": "191"
        },
        {
          "names": {
            "en": "Pittsburgh",
            "zhCN": "Pittsburgh"
          },
          "postalPrefix": "152"
        },
        {
          "names": {
            "en": "Allentown",
            "zhCN": "Allentown"
          },
          "postalPrefix": "181"
        },
        {
          "names": {
            "en": "Erie",
            "zhCN": "Erie"
          },
          "postalPrefix": "165"
        },
        {
          "names": {
            "en": "Reading",
            "zhCN": "Reading"
          },
          "postalPrefix": "196"
        }
      ]
    },
    "RI": {
      "code": "RI",
      "names": {
        "en": "Rhode Island",
        "zhCN": "罗德岛州"
      },
      "cities": [
        {
          "names": {
            "en": "Providence",
            "zhCN": "Providence"
          },
          "postalPrefix": "029"
        },
        {
          "names": {
            "en": "Warwick",
            "zhCN": "Warwick"
          },
          "postalPrefix": "028"
        },
        {
          "names": {
            "en": "Cranston",
            "zhCN": "Cranston"
          },
          "postalPrefix": "029"
        },
        {
          "names": {
            "en": "Pawtucket",
            "zhCN": "Pawtucket"
          },
          "postalPrefix": "028"
        },
        {
          "names": {
            "en": "East Providence",
            "zhCN": "East Providence"
          },
          "postalPrefix": "029"
        }
      ]
    },
    "SC": {
      "code": "SC",
      "names": {
        "en": "South Carolina",
        "zhCN": "南卡罗来纳州"
      },
      "cities": [
        {
          "names": {
            "en": "Charleston",
            "zhCN": "Charleston"
          },
          "postalPrefix": "294"
        },
        {
          "names": {
            "en": "Columbia",
            "zhCN": "Columbia"
          },
          "postalPrefix": "292"
        },
        {
          "names": {
            "en": "North Charleston",
            "zhCN": "North Charleston"
          },
          "postalPrefix": "294"
        },
        {
          "names": {
            "en": "Mount Pleasant",
            "zhCN": "Mount Pleasant"
          },
          "postalPrefix": "294"
        },
        {
          "names": {
            "en": "Rock Hill",
            "zhCN": "Rock Hill"
          },
          "postalPrefix": "297"
        }
      ]
    },
    "SD": {
      "code": "SD",
      "names": {
        "en": "South Dakota",
        "zhCN": "南达科他州"
      },
      "cities": [
        {
          "names": {
            "en": "Sioux Falls",
            "zhCN": "Sioux Falls"
          },
          "postalPrefix": "571"
        },
        {
          "names": {
            "en": "Rapid City",
            "zhCN": "Rapid City"
          },
          "postalPrefix": "577"
        },
        {
          "names": {
            "en": "Aberdeen",
            "zhCN": "Aberdeen"
          },
          "postalPrefix": "574"
        },
        {
          "names": {
            "en": "Brookings",
            "zhCN": "Brookings"
          },
          "postalPrefix": "570"
        },
        {
          "names": {
            "en": "Watertown",
            "zhCN": "Watertown"
          },
          "postalPrefix": "572"
        }
      ]
    },
    "TN": {
      "code": "TN",
      "names": {
        "en": "Tennessee",
        "zhCN": "田纳西州"
      },
      "cities": [
        {
          "names": {
            "en": "Nashville",
            "zhCN": "Nashville"
          },
          "postalPrefix": "372"
        },
        {
          "names": {
            "en": "Memphis",
            "zhCN": "Memphis"
          },
          "postalPrefix": "381"
        },
        {
          "names": {
            "en": "Knoxville",
            "zhCN": "Knoxville"
          },
          "postalPrefix": "379"
        },
        {
          "names": {
            "en": "Chattanooga",
            "zhCN": "Chattanooga"
          },
          "postalPrefix": "374"
        },
        {
          "names": {
            "en": "Clarksville",
            "zhCN": "Clarksville"
          },
          "postalPrefix": "370"
        }
      ]
    },
    "TX": {
      "code": "TX",
      "names": {
        "en": "Texas",
        "zhCN": "德克萨斯州"
      },
      "cities": [
        {
          "names": {
            "en": "Houston",
            "zhCN": "Houston"
          },
          "postalPrefix": "770"
        },
        {
          "names": {
            "en": "San Antonio",
            "zhCN": "San Antonio"
          },
          "postalPrefix": "782"
        },
        {
          "names": {
            "en": "Dallas",
            "zhCN": "Dallas"
          },
          "postalPrefix": "752"
        },
        {
          "names": {
            "en": "Austin",
            "zhCN": "Austin"
          },
          "postalPrefix": "787"
        },
        {
          "names": {
            "en": "Fort Worth",
            "zhCN": "Fort Worth"
          },
          "postalPrefix": "761"
        }
      ]
    },
    "UT": {
      "code": "UT",
      "names": {
        "en": "Utah",
        "zhCN": "犹他州"
      },
      "cities": [
        {
          "names": {
            "en": "Salt Lake City",
            "zhCN": "Salt Lake City"
          },
          "postalPrefix": "841"
        },
        {
          "names": {
            "en": "West Valley City",
            "zhCN": "West Valley City"
          },
          "postalPrefix": "841"
        },
        {
          "names": {
            "en": "Provo",
            "zhCN": "Provo"
          },
          "postalPrefix": "846"
        },
        {
          "names": {
            "en": "West Jordan",
            "zhCN": "West Jordan"
          },
          "postalPrefix": "840"
        },
        {
          "names": {
            "en": "Orem",
            "zhCN": "Orem"
          },
          "postalPrefix": "840"
        }
      ]
    },
    "VT": {
      "code": "VT",
      "names": {
        "en": "Vermont",
        "zhCN": "佛蒙特州"
      },
      "cities": [
        {
          "names": {
            "en": "Burlington",
            "zhCN": "Burlington"
          },
          "postalPrefix": "054"
        },
        {
          "names": {
            "en": "South Burlington",
            "zhCN": "South Burlington"
          },
          "postalPrefix": "054"
        },
        {
          "names": {
            "en": "Rutland",
            "zhCN": "Rutland"
          },
          "postalPrefix": "057"
        },
        {
          "names": {
            "en": "Barre",
            "zhCN": "Barre"
          },
          "postalPrefix": "056"
        },
        {
          "names": {
            "en": "Montpelier",
            "zhCN": "Montpelier"
          },
          "postalPrefix": "056"
        }
      ]
    },
    "VA": {
      "code": "VA",
      "names": {
        "en": "Virginia",
        "zhCN": "弗吉尼亚州"
      },
      "cities": [
        {
          "names": {
            "en": "Virginia Beach",
            "zhCN": "Virginia Beach"
          },
          "postalPrefix": "234"
        },
        {
          "names": {
            "en": "Norfolk",
            "zhCN": "Norfolk"
          },
          "postalPrefix": "235"
        },
        {
          "names": {
            "en": "Chesapeake",
            "zhCN": "Chesapeake"
          },
          "postalPrefix": "233"
        },
        {
          "names": {
            "en": "Richmond",
            "zhCN": "Richmond"
          },
          "postalPrefix": "232"
        },
        {
          "names": {
            "en": "Arlington",
            "zhCN": "Arlington"
          },
          "postalPrefix": "222"
        }
      ]
    },
    "WA": {
      "code": "WA",
      "names": {
        "en": "Washington",
        "zhCN": "华盛顿州"
      },
      "cities": [
        {
          "names": {
            "en": "Seattle",
            "zhCN": "Seattle"
          },
          "postalPrefix": "981"
        },
        {
          "names": {
            "en": "Spokane",
            "zhCN": "Spokane"
          },
          "postalPrefix": "992"
        },
        {
          "names": {
            "en": "Tacoma",
            "zhCN": "Tacoma"
          },
          "postalPrefix": "984"
        },
        {
          "names": {
            "en": "Vancouver",
            "zhCN": "Vancouver"
          },
          "postalPrefix": "986"
        },
        {
          "names": {
            "en": "Bellevue",
            "zhCN": "Bellevue"
          },
          "postalPrefix": "980"
        }
      ]
    },
    "WV": {
      "code": "WV",
      "names": {
        "en": "West Virginia",
        "zhCN": "西弗吉尼亚州"
      },
      "cities": [
        {
          "names": {
            "en": "Charleston",
            "zhCN": "Charleston"
          },
          "postalPrefix": "253"
        },
        {
          "names": {
            "en": "Huntington",
            "zhCN": "Huntington"
          },
          "postalPrefix": "257"
        },
        {
          "names": {
            "en": "Morgantown",
            "zhCN": "Morgantown"
          },
          "postalPrefix": "265"
        },
        {
          "names": {
            "en": "Parkersburg",
            "zhCN": "Parkersburg"
          },
          "postalPrefix": "261"
        },
        {
          "names": {
            "en": "Wheeling",
            "zhCN": "Wheeling"
          },
          "postalPrefix": "260"
        }
      ]
    },
    "WI": {
      "code": "WI",
      "names": {
        "en": "Wisconsin",
        "zhCN": "威斯康星州"
      },
      "cities": [
        {
          "names": {
            "en": "Milwaukee",
            "zhCN": "Milwaukee"
          },
          "postalPrefix": "532"
        },
        {
          "names": {
            "en": "Madison",
            "zhCN": "Madison"
          },
          "postalPrefix": "537"
        },
        {
          "names": {
            "en": "Green Bay",
            "zhCN": "Green Bay"
          },
          "postalPrefix": "543"
        },
        {
          "names": {
            "en": "Kenosha",
            "zhCN": "Kenosha"
          },
          "postalPrefix": "531"
        },
        {
          "names": {
            "en": "Racine",
            "zhCN": "Racine"
          },
          "postalPrefix": "534"
        }
      ]
    },
    "WY": {
      "code": "WY",
      "names": {
        "en": "Wyoming",
        "zhCN": "怀俄明州"
      },
      "cities": [
        {
          "names": {
            "en": "Cheyenne",
            "zhCN": "Cheyenne"
          },
          "postalPrefix": "820"
        },
        {
          "names": {
            "en": "Casper",
            "zhCN": "Casper"
          },
          "postalPrefix": "826"
        },
        {
          "names": {
            "en": "Laramie",
            "zhCN": "Laramie"
          },
          "postalPrefix": "820"
        },
        {
          "names": {
            "en": "Gillette",
            "zhCN": "Gillette"
          },
          "postalPrefix": "827"
        },
        {
          "names": {
            "en": "Sheridan",
            "zhCN": "Sheridan"
          },
          "postalPrefix": "828"
        }
      ]
    }
  }
} satisfies CountryData
