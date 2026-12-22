import { city, district, text } from './helpers'

export const CN_REGIONS_1 = {
BJ: {
      code: 'BJ',
      names: text('Beijing', '北京市'),
      cities: [
        city('Beijing', '北京市', '100', {
          districts: [
            district('CN-BJ-1-1', 'Dongcheng District', '东城区'),
            district('CN-BJ-1-2', 'Xicheng District', '西城区'),
            district('CN-BJ-1-3', 'Chaoyang District', '朝阳区'),
            district('CN-BJ-1-4', 'Haidian District', '海淀区'),
            district('CN-BJ-1-5', 'Fengtai District', '丰台区'),
          ],
        }),
      ],
    },
    TJ: {
      code: 'TJ',
      names: text('Tianjin', '天津市'),
      cities: [
        city('Tianjin', '天津市', '300', {
          districts: [
            district('CN-TJ-1-1', 'Heping District', '和平区'),
            district('CN-TJ-1-2', 'Hexi District', '河西区'),
            district('CN-TJ-1-3', 'Nankai District', '南开区'),
            district('CN-TJ-1-4', 'Hedong District', '河东区'),
            district('CN-TJ-1-5', 'Hongqiao District', '红桥区'),
          ],
        }),
      ],
    },
    HE: {
      code: 'HE',
      names: text('Hebei', '河北省'),
      cities: [
        city('Shijiazhuang', '石家庄市', '050', {
          districts: [
            district('CN-HE-1-1', 'Changan District', '长安区'),
          ],
        }),
        city('Tangshan', '唐山市', '063', {
          districts: [
            district('CN-HE-2-1', 'Lunan District', '路南区'),
          ],
        }),
        city('Baoding', '保定市', '071', {
          districts: [
            district('CN-HE-3-1', 'Jingxiu District', '竞秀区'),
          ],
        }),
        city('Handan', '邯郸市', '056', {
          districts: [
            district('CN-HE-4-1', 'Hanshan District', '邯山区'),
          ],
        }),
        city('Langfang', '廊坊市', '065', {
          districts: [
            district('CN-HE-5-1', 'Guangyang District', '广阳区'),
          ],
        }),
      ],
    },
    SX: {
      code: 'SX',
      names: text('Shanxi', '山西省'),
      cities: [
        city('Taiyuan', '太原市', '030', {
          districts: [
            district('CN-SX-1-1', 'Xinghualing District', '杏花岭区'),
          ],
        }),
        city('Datong', '大同市', '037', {
          districts: [
            district('CN-SX-2-1', 'Pingcheng District', '平城区'),
          ],
        }),
        city('Changzhi', '长治市', '046', {
          districts: [
            district('CN-SX-3-1', 'Luzhou District', '潞州区'),
          ],
        }),
        city('Linfen', '临汾市', '041', {
          districts: [
            district('CN-SX-4-1', 'Yaodou District', '尧都区'),
          ],
        }),
        city('Yuncheng', '运城市', '044', {
          districts: [
            district('CN-SX-5-1', 'Yanhu District', '盐湖区'),
          ],
        }),
      ],
    },
    NM: {
      code: 'NM',
      names: text('Inner Mongolia', '内蒙古自治区'),
      cities: [
        city('Huhehaote', '呼和浩特市', '010', {
          districts: [
            district('CN-NM-1-1', 'Xincheng District', '新城区'),
          ],
        }),
        city('Baotou', '包头市', '014', {
          districts: [
            district('CN-NM-2-1', 'Kundoulun District', '昆都仑区'),
          ],
        }),
        city('Eerduosi', '鄂尔多斯市', '017', {
          districts: [
            district('CN-NM-3-1', 'Dongsheng District', '东胜区'),
          ],
        }),
        city('Chifeng', '赤峰市', '024', {
          districts: [
            district('CN-NM-4-1', 'Hongshan District', '红山区'),
          ],
        }),
        city('Tongliao', '通辽市', '028', {
          districts: [
            district('CN-NM-5-1', 'Keerqin District', '科尔沁区'),
          ],
        }),
      ],
    },
    LN: {
      code: 'LN',
      names: text('Liaoning', '辽宁省'),
      cities: [
        city('Shenyang', '沈阳市', '110', {
          districts: [
            district('CN-LN-1-1', 'Heping District', '和平区'),
          ],
        }),
        city('Dalian', '大连市', '116', {
          districts: [
            district('CN-LN-2-1', 'Zhongshan District', '中山区'),
          ],
        }),
        city('Anshan', '鞍山市', '114', {
          districts: [
            district('CN-LN-3-1', 'Tiedong District', '铁东区'),
          ],
        }),
        city('Fushun', '抚顺市', '113', {
          districts: [
            district('CN-LN-4-1', 'Xinfu District', '新抚区'),
          ],
        }),
        city('Jinzhou', '锦州市', '121', {
          districts: [
            district('CN-LN-5-1', 'Guta District', '古塔区'),
          ],
        }),
      ],
    },
    JL: {
      code: 'JL',
      names: text('Jilin', '吉林省'),
      cities: [
        city('Changchun', '长春市', '130', {
          districts: [
            district('CN-JL-1-1', 'Nanguan District', '南关区'),
          ],
        }),
        city('Jilin', '吉林市', '132', {
          districts: [
            district('CN-JL-2-1', 'Changyi District', '昌邑区'),
          ],
        }),
        city('Siping', '四平市', '136', {
          districts: [
            district('CN-JL-3-1', 'Tiexi District', '铁西区'),
          ],
        }),
        city('Yanji', '延吉市', '133', {
          districts: [
            district('CN-JL-4-1', 'Xinxing Subdistrict', '新兴街道'),
          ],
        }),
        city('Songyuan', '松原市', '138', {
          districts: [
            district('CN-JL-5-1', 'Ningjiang District', '宁江区'),
          ],
        }),
      ],
    },
    HL: {
      code: 'HL',
      names: text('Heilongjiang', '黑龙江省'),
      cities: [
        city('Haerbin', '哈尔滨市', '150', {
          districts: [
            district('CN-HL-1-1', 'Nangang District', '南岗区'),
          ],
        }),
        city('Qiqihaer', '齐齐哈尔市', '161', {
          districts: [
            district('CN-HL-2-1', 'Longsha District', '龙沙区'),
          ],
        }),
        city('Daqing', '大庆市', '163', {
          districts: [
            district('CN-HL-3-1', 'Saertu District', '萨尔图区'),
          ],
        }),
        city('Mudanjiang', '牡丹江市', '157', {
          districts: [
            district('CN-HL-4-1', 'Dongan District', '东安区'),
          ],
        }),
        city('Jiamusi', '佳木斯市', '154', {
          districts: [
            district('CN-HL-5-1', 'Xiangyang District', '向阳区'),
          ],
        }),
      ],
    },
    SH: {
      code: 'SH',
      names: text('Shanghai', '上海市'),
      cities: [
        city('Shanghai', '上海市', '200', {
          districts: [
            district('CN-SH-1-1', 'Pudong New Area', '浦东新区'),
            district('CN-SH-1-2', 'Xuhui District', '徐汇区'),
            district('CN-SH-1-3', 'Jingan District', '静安区'),
            district('CN-SH-1-4', 'Huangpu District', '黄浦区'),
            district('CN-SH-1-5', 'Changning District', '长宁区'),
          ],
        }),
      ],
    },
    JS: {
      code: 'JS',
      names: text('Jiangsu', '江苏省'),
      cities: [
        city('Nanjing', '南京市', '210', {
          districts: [
            district('CN-JS-1-1', 'Xuanwu District', '玄武区'),
          ],
        }),
        city('Suzhou', '苏州市', '215', {
          districts: [
            district('CN-JS-2-1', 'Gusu District', '姑苏区'),
          ],
        }),
        city('Wuxi', '无锡市', '214', {
          districts: [
            district('CN-JS-3-1', 'Liangxi District', '梁溪区'),
          ],
        }),
        city('Changzhou', '常州市', '213', {
          districts: [
            district('CN-JS-4-1', 'Tianning District', '天宁区'),
          ],
        }),
        city('Nantong', '南通市', '226', {
          districts: [
            district('CN-JS-5-1', 'Chongchuan District', '崇川区'),
          ],
        }),
      ],
    },
    ZJ: {
      code: 'ZJ',
      names: text('Zhejiang', '浙江省'),
      cities: [
        city('Hangzhou', '杭州市', '310', {
          districts: [
            district('CN-ZJ-1-1', 'Shangcheng District', '上城区'),
          ],
        }),
        city('Ningbo', '宁波市', '315', {
          districts: [
            district('CN-ZJ-2-1', 'Haishu District', '海曙区'),
          ],
        }),
        city('Wenzhou', '温州市', '325', {
          districts: [
            district('CN-ZJ-3-1', 'Lucheng District', '鹿城区'),
          ],
        }),
        city('Jiaxing', '嘉兴市', '314', {
          districts: [
            district('CN-ZJ-4-1', 'Nanhu District', '南湖区'),
          ],
        }),
        city('Shaoxing', '绍兴市', '312', {
          districts: [
            district('CN-ZJ-5-1', 'Yuecheng District', '越城区'),
          ],
        }),
      ],
    },
    AH: {
      code: 'AH',
      names: text('Anhui', '安徽省'),
      cities: [
        city('Hefei', '合肥市', '230', {
          districts: [
            district('CN-AH-1-1', 'Luyang District', '庐阳区'),
          ],
        }),
        city('Wuhu', '芜湖市', '241', {
          districts: [
            district('CN-AH-2-1', 'Jinghu District', '镜湖区'),
          ],
        }),
        city('Bengbu', '蚌埠市', '233', {
          districts: [
            district('CN-AH-3-1', 'Longzihu District', '龙子湖区'),
          ],
        }),
        city('Anqing', '安庆市', '246', {
          districts: [
            district('CN-AH-4-1', 'Yingjiang District', '迎江区'),
          ],
        }),
        city('Fuyang', '阜阳市', '236', {
          districts: [
            district('CN-AH-5-1', 'Yingzhou District', '颍州区'),
          ],
        }),
      ],
    },
    FJ: {
      code: 'FJ',
      names: text('Fujian', '福建省'),
      cities: [
        city('Fuzhou', '福州市', '350', {
          districts: [
            district('CN-FJ-1-1', 'Gulou District', '鼓楼区'),
          ],
        }),
        city('Xiamen', '厦门市', '361', {
          districts: [
            district('CN-FJ-2-1', 'Siming District', '思明区'),
          ],
        }),
        city('Quanzhou', '泉州市', '362', {
          districts: [
            district('CN-FJ-3-1', 'Licheng District', '鲤城区'),
          ],
        }),
        city('Zhangzhou', '漳州市', '363', {
          districts: [
            district('CN-FJ-4-1', 'Xiangcheng District', '芗城区'),
          ],
        }),
        city('Putian', '莆田市', '351', {
          districts: [
            district('CN-FJ-5-1', 'Chengxiang District', '城厢区'),
          ],
        }),
      ],
    },
    JX: {
      code: 'JX',
      names: text('Jiangxi', '江西省'),
      cities: [
        city('Nanchang', '南昌市', '330', {
          districts: [
            district('CN-JX-1-1', 'Donghu District', '东湖区'),
          ],
        }),
        city('Ganzhou', '赣州市', '341', {
          districts: [
            district('CN-JX-2-1', 'Zhanggong District', '章贡区'),
          ],
        }),
        city('Jiujiang', '九江市', '332', {
          districts: [
            district('CN-JX-3-1', 'Xunyang District', '浔阳区'),
          ],
        }),
        city('Shangrao', '上饶市', '334', {
          districts: [
            district('CN-JX-4-1', 'Xinzhou District', '信州区'),
          ],
        }),
        city('Yichun', '宜春市', '336', {
          districts: [
            district('CN-JX-5-1', 'Yuanzhou District', '袁州区'),
          ],
        }),
      ],
    },
    SD: {
      code: 'SD',
      names: text('Shandong', '山东省'),
      cities: [
        city('Jinan', '济南市', '250', {
          districts: [
            district('CN-SD-1-1', 'Lixia District', '历下区'),
          ],
        }),
        city('Qingdao', '青岛市', '266', {
          districts: [
            district('CN-SD-2-1', 'Shinan District', '市南区'),
          ],
        }),
        city('Yantai', '烟台市', '264', {
          districts: [
            district('CN-SD-3-1', 'Zhifu District', '芝罘区'),
          ],
        }),
        city('Weifang', '潍坊市', '261', {
          districts: [
            district('CN-SD-4-1', 'Weicheng District', '潍城区'),
          ],
        }),
        city('Linyi', '临沂市', '276', {
          districts: [
            district('CN-SD-5-1', 'Lanshan District', '兰山区'),
          ],
        }),
      ],
    }
} satisfies Record<string, unknown>
