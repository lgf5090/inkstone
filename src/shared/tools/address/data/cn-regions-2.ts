import { city, district, text } from './helpers'

export const CN_REGIONS_2 = {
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
    }
} satisfies Record<string, unknown>
