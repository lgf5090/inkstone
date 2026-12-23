import type { CountryData } from './types'
import { city, text } from './helpers'

export const BR_COUNTRY = {
  code: 'br',
  names: text('Brazil', '巴西', 'Brasil'),
  iso2: 'BR',
  postalRule: 'br-cep',
  phoneRule: 'br',
  identityRule: 'br-id',
  passportRule: 'br',
  addressFormat: 'br',
  streets: [
    'Avenida Paulista',
    'Rua Augusta',
    'Avenida Brasil',
    'Rua das Flores',
    'Rua XV de Novembro',
    'Avenida Atlântica',
    'Rua Direita',
    'Rua São João',
  ],
  firstNames: ['Ana', 'João', 'Maria', 'Pedro', 'Lucas', 'Julia', 'Rafael', 'Beatriz', 'Gabriel', 'Camila'],
  lastNames: [
    'Silva',
    'Santos',
    'Oliveira',
    'Souza',
    'Pereira',
    'Costa',
    'Rodrigues',
    'Almeida',
    'Nascimento',
    'Lima',
  ],
  phoneAreaCodes: ['11', '21', '31', '51', '71', '41'],
  regions: {
    SP: {
      code: 'SP',
      names: text('São Paulo', '圣保罗州', 'São Paulo'),
      cities: [
        city('São Paulo', '圣保罗', '01010'),
        city('Campinas', '坎皮纳斯', '13010'),
      ],
    },
    RJ: {
      code: 'RJ',
      names: text('Rio de Janeiro', '里约热内卢州', 'Rio de Janeiro'),
      cities: [
        city('Rio de Janeiro', '里约热内卢', '20010'),
        city('Niterói', '尼泰罗伊', '24020'),
      ],
    },
    MG: {
      code: 'MG',
      names: text('Minas Gerais', '米纳斯吉拉斯州', 'Minas Gerais'),
      cities: [
        city('Belo Horizonte', '贝洛奥里藏特', '30110'),
        city('Uberlândia', '乌贝兰迪亚', '38400'),
      ],
    },
    RS: {
      code: 'RS',
      names: text('Rio Grande do Sul', '南里奥格兰德州', 'Rio Grande do Sul'),
      cities: [
        city('Porto Alegre', '阿雷格里港', '90010'),
        city('Caxias do Sul', '卡希亚斯杜苏尔', '95010'),
      ],
    },
    BA: {
      code: 'BA',
      names: text('Bahia', '巴伊亚州', 'Bahia'),
      cities: [
        city('Salvador', '萨尔瓦多', '40010'),
        city('Feira de Santana', '费拉迪圣安娜', '44010'),
      ],
    },
    PR: {
      code: 'PR',
      names: text('Paraná', '巴拉那州', 'Paraná'),
      cities: [
        city('Curitiba', '库里蒂巴', '80010'),
        city('Londrina', '隆德里纳', '86010'),
      ],
    },
  },
} satisfies CountryData
