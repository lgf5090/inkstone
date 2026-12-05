/** Generated from public administrative-division names; pinyin romanization is deterministic. */
import type { CountryData } from './types'
import { city, district, text } from './helpers'

export const CN_COUNTRY = {
  code: 'cn',
  names: text('China', '中国', '中国'),
  iso2: 'CN',
  postalRule: 'cn-postal6',
  phoneRule: 'cn',
  identityRule: 'cnid',
  passportRule: 'cn',
  addressFormat: 'cn',
  streets: [
    '中山路',
    '人民路',
    '建设路',
    '解放路',
    '长江路',
    '和平路',
    '文化路',
    '新华路',
    '幸福街',
    '光明路',
  ],
  firstNames: [
    '伟',
    '芳',
    '娜',
    '敏',
    '静',
    '丽',
    '强',
    '磊',
    '军',
    '洋',
    '勇',
    '艳',
    '杰',
    '娟',
    '涛',
    '明',
    '超',
    '秀英',
    '霞',
    '平',
  ],
  lastNames: [
    '王',
    '李',
    '张',
    '刘',
    '陈',
    '杨',
    '黄',
    '赵',
    '周',
    '吴',
    '徐',
    '孙',
    '马',
    '胡',
    '朱',
    '高',
    '林',
    '何',
    '郭',
    '罗',
  ],
  phoneAreaCodes: ['138', '139', '136', '137', '158', '159', '186', '188', '135', '189'],
  regions: {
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
    },
    HA: {
      code: 'HA',
      names: text('Henan', '河南省'),
      cities: [
        city('Zhengzhou', '郑州市', '450', {
          districts: [
            district('CN-HA-1-1', 'Jinshui District', '金水区'),
          ],
        }),
        city('Luoyang', '洛阳市', '471', {
          districts: [
            district('CN-HA-2-1', 'Jianxi District', '涧西区'),
          ],
        }),
        city('Kaifeng', '开封市', '475', {
          districts: [
            district('CN-HA-3-1', 'Longting District', '龙亭区'),
          ],
        }),
        city('Nanyang', '南阳市', '473', {
          districts: [
            district('CN-HA-4-1', 'Wancheng District', '宛城区'),
          ],
        }),
        city('Xinxiang', '新乡市', '453', {
          districts: [
            district('CN-HA-5-1', 'Hongqi District', '红旗区'),
          ],
        }),
      ],
    },
    HB: {
      code: 'HB',
      names: text('Hubei', '湖北省'),
      cities: [
        city('Wuhan', '武汉市', '430', {
          districts: [
            district('CN-HB-1-1', 'Jiangan District', '江岸区'),
          ],
        }),
        city('Yichang', '宜昌市', '443', {
          districts: [
            district('CN-HB-2-1', 'Xiling District', '西陵区'),
          ],
        }),
        city('Xiangyang', '襄阳市', '441', {
          districts: [
            district('CN-HB-3-1', 'Xiangcheng District', '襄城区'),
          ],
        }),
        city('Jingzhou', '荆州市', '434', {
          districts: [
            district('CN-HB-4-1', 'Shashi District', '沙市区'),
          ],
        }),
        city('Huangshi', '黄石市', '435', {
          districts: [
            district('CN-HB-5-1', 'Huangshigang District', '黄石港区'),
          ],
        }),
      ],
    },
    HN: {
      code: 'HN',
      names: text('Hunan', '湖南省'),
      cities: [
        city('Changsha', '长沙市', '410', {
          districts: [
            district('CN-HN-1-1', 'Yuelu District', '岳麓区'),
          ],
        }),
        city('Zhuzhou', '株洲市', '412', {
          districts: [
            district('CN-HN-2-1', 'Tianyuan District', '天元区'),
          ],
        }),
        city('Xiangtan', '湘潭市', '411', {
          districts: [
            district('CN-HN-3-1', 'Yuhu District', '雨湖区'),
          ],
        }),
        city('Hengyang', '衡阳市', '421', {
          districts: [
            district('CN-HN-4-1', 'Yanfeng District', '雁峰区'),
          ],
        }),
        city('Yueyang', '岳阳市', '414', {
          districts: [
            district('CN-HN-5-1', 'Yueyanglou District', '岳阳楼区'),
          ],
        }),
      ],
    },
    GD: {
      code: 'GD',
      names: text('Guangdong', '广东省'),
      cities: [
        city('Guangzhou', '广州市', '510', {
          districts: [
            district('CN-GD-1-1', 'Tianhe District', '天河区'),
          ],
        }),
        city('Shenzhen', '深圳市', '518', {
          districts: [
            district('CN-GD-2-1', 'Futian District', '福田区'),
          ],
        }),
        city('Dongguan', '东莞市', '523', {
          districts: [
            district('CN-GD-3-1', 'Nancheng Subdistrict', '南城街道'),
          ],
        }),
        city('Foshan', '佛山市', '528', {
          districts: [
            district('CN-GD-4-1', 'Chancheng District', '禅城区'),
          ],
        }),
        city('Zhuhai', '珠海市', '519', {
          districts: [
            district('CN-GD-5-1', 'Xiangzhou District', '香洲区'),
          ],
        }),
      ],
    },
    GX: {
      code: 'GX',
      names: text('Guangxi', '广西壮族自治区'),
      cities: [
        city('Nanning', '南宁市', '530', {
          districts: [
            district('CN-GX-1-1', 'Qingxiu District', '青秀区'),
          ],
        }),
        city('Liuzhou', '柳州市', '545', {
          districts: [
            district('CN-GX-2-1', 'Chengzhong District', '城中区'),
          ],
        }),
        city('Guilin', '桂林市', '541', {
          districts: [
            district('CN-GX-3-1', 'Xiufeng District', '秀峰区'),
          ],
        }),
        city('Beihai', '北海市', '536', {
          districts: [
            district('CN-GX-4-1', 'Haicheng District', '海城区'),
          ],
        }),
        city('Yulin', '玉林市', '537', {
          districts: [
            district('CN-GX-5-1', 'Yuzhou District', '玉州区'),
          ],
        }),
      ],
    },
    HI: {
      code: 'HI',
      names: text('Hainan', '海南省'),
      cities: [
        city('Haikou', '海口市', '570', {
          districts: [
            district('CN-HI-1-1', 'Longhua District', '龙华区'),
          ],
        }),
        city('Sanya', '三亚市', '572', {
          districts: [
            district('CN-HI-2-1', 'Jiyang District', '吉阳区'),
          ],
        }),
        city('Danzhou', '儋州市', '571', {
          districts: [
            district('CN-HI-3-1', 'Nada Town', '那大镇'),
          ],
        }),
        city('Qionghai', '琼海市', '571', {
          districts: [
            district('CN-HI-4-1', 'Jiaji Town', '嘉积镇'),
          ],
        }),
        city('Wenchang', '文昌市', '571', {
          districts: [
            district('CN-HI-5-1', 'Wencheng Town', '文城镇'),
          ],
        }),
      ],
    },
    CQ: {
      code: 'CQ',
      names: text('Chongqing', '重庆市'),
      cities: [
        city('Chongqing', '重庆市', '400', {
          districts: [
            district('CN-CQ-1-1', 'Yuzhong District', '渝中区'),
            district('CN-CQ-1-2', 'Jiangbei District', '江北区'),
            district('CN-CQ-1-3', 'Shapingba District', '沙坪坝区'),
            district('CN-CQ-1-4', 'Nanan District', '南岸区'),
            district('CN-CQ-1-5', 'Jiulongpo District', '九龙坡区'),
          ],
        }),
      ],
    },
    SC: {
      code: 'SC',
      names: text('Sichuan', '四川省'),
      cities: [
        city('Chengdu', '成都市', '610', {
          districts: [
            district('CN-SC-1-1', 'Jinjiang District', '锦江区'),
          ],
        }),
        city('Mianyang', '绵阳市', '621', {
          districts: [
            district('CN-SC-2-1', 'Fucheng District', '涪城区'),
          ],
        }),
        city('Deyang', '德阳市', '618', {
          districts: [
            district('CN-SC-3-1', 'Jingyang District', '旌阳区'),
          ],
        }),
        city('Yibin', '宜宾市', '644', {
          districts: [
            district('CN-SC-4-1', 'Cuiping District', '翠屏区'),
          ],
        }),
        city('Nanchong', '南充市', '637', {
          districts: [
            district('CN-SC-5-1', 'Shunqing District', '顺庆区'),
          ],
        }),
      ],
    },
    GZ: {
      code: 'GZ',
      names: text('Guizhou', '贵州省'),
      cities: [
        city('Guiyang', '贵阳市', '550', {
          districts: [
            district('CN-GZ-1-1', 'Nanming District', '南明区'),
          ],
        }),
        city('Zunyi', '遵义市', '563', {
          districts: [
            district('CN-GZ-2-1', 'Honghuagang District', '红花岗区'),
          ],
        }),
        city('Liupanshui', '六盘水市', '553', {
          districts: [
            district('CN-GZ-3-1', 'Zhongshan District', '钟山区'),
          ],
        }),
        city('Anshun', '安顺市', '561', {
          districts: [
            district('CN-GZ-4-1', 'Xixiu District', '西秀区'),
          ],
        }),
        city('Bijie', '毕节市', '551', {
          districts: [
            district('CN-GZ-5-1', 'Qixingguan District', '七星关区'),
          ],
        }),
      ],
    },
    YN: {
      code: 'YN',
      names: text('Yunnan', '云南省'),
      cities: [
        city('Kunming', '昆明市', '650', {
          districts: [
            district('CN-YN-1-1', 'Wuhua District', '五华区'),
          ],
        }),
        city('Qujing', '曲靖市', '655', {
          districts: [
            district('CN-YN-2-1', 'Qilin District', '麒麟区'),
          ],
        }),
        city('Dali', '大理市', '671', {
          districts: [
            district('CN-YN-3-1', 'Xiaguan Subdistrict', '下关街道'),
          ],
        }),
        city('Yuxi', '玉溪市', '653', {
          districts: [
            district('CN-YN-4-1', 'Hongta District', '红塔区'),
          ],
        }),
        city('Lijiang', '丽江市', '674', {
          districts: [
            district('CN-YN-5-1', 'Gucheng District', '古城区'),
          ],
        }),
      ],
    },
    XZ: {
      code: 'XZ',
      names: text('Tibet', '西藏自治区'),
      cities: [
        city('Lasa', '拉萨市', '850', {
          districts: [
            district('CN-XZ-1-1', 'Chengguan District', '城关区'),
          ],
        }),
        city('Rikaze', '日喀则市', '857', {
          districts: [
            district('CN-XZ-2-1', 'Sangzhuzi District', '桑珠孜区'),
          ],
        }),
        city('Linzhi', '林芝市', '860', {
          districts: [
            district('CN-XZ-3-1', 'Bayi District', '巴宜区'),
          ],
        }),
        city('Changdou', '昌都市', '854', {
          districts: [
            district('CN-XZ-4-1', 'Karuo District', '卡若区'),
          ],
        }),
        city('Shannan', '山南市', '856', {
          districts: [
            district('CN-XZ-5-1', 'Naidong District', '乃东区'),
          ],
        }),
      ],
    },
    SN: {
      code: 'SN',
      names: text('Shaanxi', '陕西省'),
      cities: [
        city('Xian', '西安市', '710', {
          districts: [
            district('CN-SN-1-1', 'Yanta District', '雁塔区'),
          ],
        }),
        city('Xianyang', '咸阳市', '712', {
          districts: [
            district('CN-SN-2-1', 'Qindou District', '秦都区'),
          ],
        }),
        city('Baoji', '宝鸡市', '721', {
          districts: [
            district('CN-SN-3-1', 'Weibin District', '渭滨区'),
          ],
        }),
        city('Weinan', '渭南市', '714', {
          districts: [
            district('CN-SN-4-1', 'Linwei District', '临渭区'),
          ],
        }),
        city('Hanzhong', '汉中市', '723', {
          districts: [
            district('CN-SN-5-1', 'Hantai District', '汉台区'),
          ],
        }),
      ],
    },
    GS: {
      code: 'GS',
      names: text('Gansu', '甘肃省'),
      cities: [
        city('Lanzhou', '兰州市', '730', {
          districts: [
            district('CN-GS-1-1', 'Chengguan District', '城关区'),
          ],
        }),
        city('Tianshui', '天水市', '741', {
          districts: [
            district('CN-GS-2-1', 'Qinzhou District', '秦州区'),
          ],
        }),
        city('Jiuquan', '酒泉市', '735', {
          districts: [
            district('CN-GS-3-1', 'Suzhou District', '肃州区'),
          ],
        }),
        city('Zhangye', '张掖市', '734', {
          districts: [
            district('CN-GS-4-1', 'Ganzhou District', '甘州区'),
          ],
        }),
        city('Baiyin', '白银市', '730', {
          districts: [
            district('CN-GS-5-1', 'Baiyin District', '白银区'),
          ],
        }),
      ],
    },
    QH: {
      code: 'QH',
      names: text('Qinghai', '青海省'),
      cities: [
        city('Xining', '西宁市', '810', {
          districts: [
            district('CN-QH-1-1', 'Chengzhong District', '城中区'),
          ],
        }),
        city('Haidong', '海东市', '810', {
          districts: [
            district('CN-QH-2-1', 'Ledou District', '乐都区'),
          ],
        }),
        city('Geermu', '格尔木市', '816', {
          districts: [
            district('CN-QH-3-1', 'Kunlunlu Subdistrict', '昆仑路街道'),
          ],
        }),
        city('Delingha', '德令哈市', '817', {
          districts: [
            district('CN-QH-4-1', 'Hexi Subdistrict', '河西街道'),
          ],
        }),
        city('Yushu', '玉树市', '815', {
          districts: [
            district('CN-QH-5-1', 'Jiegu Subdistrict', '结古街道'),
          ],
        }),
      ],
    },
    NX: {
      code: 'NX',
      names: text('Ningxia', '宁夏回族自治区'),
      cities: [
        city('Yinchuan', '银川市', '750', {
          districts: [
            district('CN-NX-1-1', 'Xingqing District', '兴庆区'),
          ],
        }),
        city('Shizuishan', '石嘴山市', '753', {
          districts: [
            district('CN-NX-2-1', 'Dawukou District', '大武口区'),
          ],
        }),
        city('Wuzhong', '吴忠市', '751', {
          districts: [
            district('CN-NX-3-1', 'Litong District', '利通区'),
          ],
        }),
        city('Zhongwei', '中卫市', '755', {
          districts: [
            district('CN-NX-4-1', 'Shapotou District', '沙坡头区'),
          ],
        }),
        city('Guyuan', '固原市', '756', {
          districts: [
            district('CN-NX-5-1', 'Yuanzhou District', '原州区'),
          ],
        }),
      ],
    },
    XJ: {
      code: 'XJ',
      names: text('Xinjiang', '新疆维吾尔自治区'),
      cities: [
        city('Wulumuqi', '乌鲁木齐市', '830', {
          districts: [
            district('CN-XJ-1-1', 'Tianshan District', '天山区'),
          ],
        }),
        city('Kashi', '喀什市', '844', {
          districts: [
            district('CN-XJ-2-1', 'Qiasa Subdistrict', '恰萨街道'),
          ],
        }),
        city('Kelamayi', '克拉玛依市', '834', {
          districts: [
            district('CN-XJ-3-1', 'Dushanzi District', '独山子区'),
          ],
        }),
        city('Yining', '伊宁市', '835', {
          districts: [
            district('CN-XJ-4-1', 'Doulaitibage Subdistrict', '都来提巴格街道'),
          ],
        }),
        city('Changji', '昌吉市', '831', {
          districts: [
            district('CN-XJ-5-1', 'Yananbeilu Subdistrict', '延安北路街道'),
          ],
        }),
      ],
    },
  },
} satisfies CountryData

