/**
 * 观己图鉴（GUANJI ATLAS）· 商业化配置
 *
 * 网站直接购买走面包多 Pay，由服务端环境变量提供 app_id / app_key。
 * 小红书店铺链接填在 xhsShopUrl；买家付款后拿到兑换码，登录本站后输入绑定。
 * apiBase 留空表示与页面同域。若前端和 Worker 不同域，填 Worker 根地址。
 */
window.SHANHAI_CONFIG = {
  brandName: '观己图鉴',
  brandSubtitle: '观山海，亦观己',
  siteUrl: 'https://test.tynriclab.cv/',
  version: 'v2.0',

  price: '0.99',
  originalPrice: '9.90',
  currency: '¥',
  productTitle: '全站 34 套测试 · 永久买断',
  productSubtitle: '一次解锁全部 34 套原创心理测试 + 288 幅工笔图鉴 + 无限重测与双人对比',

  apiBase: '',
  xhsShopUrl: '',

  supportContact: '如需售后协助，请联系客服邮箱：support@tynriclab.cv'
};
