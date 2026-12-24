/**
 * 观己图鉴（GUANJI ATLAS）· 商业化配置（购买渠道、价格、客服、验码参数）
 *
 * 上线收款只需修改下方的 channels 链接（支持小红书官方店铺 + 微信/支付宝渠道并行售卖）：
 * 1. 在 小红书个人店 / 爱发电 / 面包多 / 发卡平台 创建「观己图鉴全站永久解锁码」商品（定价 ¥0.99），开启「自动发货/卡密库存」。
 * 2. 在本地运行 `node tools/generate_codes.mjs --count 1000` 生成卡密文件（位于 private_codes/，不会被上传到公开仓库）。
 * 3. 将生成的卡密分批导入各平台自动发货库存（避免跨平台重复发放），再把商品链接填入下方 `url` 字段并推送部署即可开始收款。
 */
window.SHANHAI_CONFIG = {
  brandName: '观己图鉴',
  brandSubtitle: '观山海，亦观己',
  siteUrl: 'https://test.tynriclab.cv/',
  version: 'v2.0',

  // 定价展示
  price: '0.99',
  originalPrice: '9.90',
  currency: '¥',
  productTitle: '全站 34 套测试 · 永久买断',
  productSubtitle: '一次解锁全部 34 套原创心理测试 + 288 幅工笔图鉴 + 无限重测与双人对比',

  // 解锁码校验盐值（与 tools/generate_codes.mjs 保持一致，勿随意更改以免已发卡密失效）
  codeSalt: 'shanhai-atlas-v2-2026',
  // 兼容旧版单码哈希（保障早期用户旧码依然可用）
  legacyCodeHash: 509333456,

  // 可选：如后续接入 Cloudflare Worker / Vercel 在线验单接口，填入 URL 即可自动启用服务端核销
  verifyEndpoint: '',

  // 购买渠道列表（填入你真实的商品链接后，页面会自动激活跳转；小红书与微信渠道可同时并存）
  channels: [
    {
      id: 'xhs',
      name: '小红书官方店铺 · 平台担保',
      badge: '推荐 · 自动发码',
      desc: '支持小红书内微信/支付宝直接下单，付款后客服自动发送解锁码',
      url: '', // 例如: 'https://www.xiaohongshu.com/goods-detail/xxxxxxxx'
      primary: true
    },
    {
      id: 'mianbaoduo',
      name: '面包多 · 微信 / 支付宝直付',
      badge: '微信免注册',
      desc: '微信内打开可直接付款，支付成功后页面立即展示解锁码',
      url: '', // 例如: 'https://mbd.pub/o/bread/xxxxxxxx'
      primary: false
    },
    {
      id: 'afdian',
      name: '爱发电 · 微信 / 支付宝',
      badge: '备用通道',
      desc: '支付 ¥0.99 后站内私信自动发货，同样支持全站永久解锁',
      url: '', // 例如: 'https://afdian.com/item/xxxxxxxx'
      primary: false
    }
  ],

  // 售后与客服提示（可填邮箱或店铺客服引导）
  supportContact: '如需售后协助或找回解锁码，请联系客服邮箱：support@tynriclab.cv'
};
