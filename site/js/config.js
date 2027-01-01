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

  price: '1',
  originalPrice: '9.90',
  currency: '¥',
  productTitle: '全站测试 · 永久买断',
  productSubtitle: '一次解锁全部原创心理测试与工笔图鉴，未来新增测试一并解锁，无限重测',

  apiBase: '',
  xhsShopUrl: '',
  afdianUrl: 'https://afdian.com/item/a9e8c8ec00f811f2be925254001e7c00',

  supportContact: '如需售后协助，请联系客服邮箱：support@tynriclab.cv'
};
