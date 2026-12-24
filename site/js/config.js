/**
 * 山海图鉴 · 商业化配置（购买渠道、价格、客服、验码参数）
 *
 * 上线收款只需修改下方的 channels 链接：
 * 1. 在 爱发电 / 面包多 / 发卡平台 创建一个「山海图鉴全站永久解锁码」商品（定价 ¥0.99），开启「自动发货/卡密库存」。
 * 2. 在本地运行 `node tools/generate_codes.mjs --count 1000` 生成卡密文件（位于 private_codes/，不会被上传到公开仓库）。
 * 3. 将生成的卡密导入商品的自动发货库存，再把商品购买链接填入下方 `url` 字段并推送部署即可开始收款。
 */
window.SHANHAI_CONFIG = {
  brandName: '山海图鉴',
  siteUrl: 'https://test.tynriclab.cv/',
  version: 'v2.0',

  // 定价展示
  price: '0.99',
  originalPrice: '9.90',
  currency: '¥',
  productTitle: '全站 33 套测试 · 永久买断',
  productSubtitle: '一次解锁全部 33 套专业趣味测试 + 280 幅完整图鉴 + 无限重测与双人对比',

  // 解锁码校验盐值（与 tools/generate_codes.mjs 保持一致）
  codeSalt: 'shanhai-atlas-v2-2026',
  // 兼容旧版单码哈希（保障早期用户旧码依然可用）
  legacyCodeHash: 509333456,

  // 可选：如后续接入 Cloudflare Worker / Vercel 在线验单接口，填入 URL 即可自动启用服务端核销
  // 请求格式：POST { code } -> 返回 { valid: true, message?: string }
  verifyEndpoint: '',

  // 购买渠道列表（填入你真实的商品链接后，页面会自动激活「立即前往购买」按钮）
  channels: [
    {
      id: 'afdian',
      name: '爱发电 · 微信 / 支付宝',
      badge: '推荐 · 自动发码',
      desc: '支付 ¥0.99 后站内私信秒发解锁码，免注册即可使用',
      url: '', // 例如: 'https://afdian.com/item/xxxxxxxx'
      primary: true
    },
    {
      id: 'mianbaoduo',
      name: '面包多 · 微信 / 支付宝',
      badge: '自动发货',
      desc: '支持微信直接支付，支付成功后页面直接展示解锁码',
      url: '', // 例如: 'https://mbd.pub/o/bread/xxxxxxxx'
      primary: false
    },
    {
      id: 'faka',
      name: '发卡商城 · 极速卡密',
      badge: '备用通道',
      desc: '支付宝 / 微信扫码下单，自动弹出专属解锁码',
      url: '', // 例如: 'https://your-shop.example.com/buy/shanhai'
      primary: false
    }
  ],

  // 售后与客服提示（可填微信号/邮箱）
  supportContact: '如需人工协助或找回解锁码，请联系客服邮箱：support@tynriclab.cv'
};
