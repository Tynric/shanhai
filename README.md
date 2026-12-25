# 观己图鉴（GUANJI ATLAS）· 东方美学自我探索心理测试合集

在线访问：[https://test.tynriclab.cv](https://test.tynriclab.cv)

34 套原创趣味心理测试 + 288 幅工笔插画图鉴（含 2 套纯视觉图选测试），正规三栏 App 交互架构，首屏极速懒加载，支持六维雷达图解析、高清结果卡海报（带真二维码）、双人契合对比、小红书一键晒图配文以及多渠道内购与 SHA-256 验码解锁体系。

## 目录结构

```text
site/                     # GitHub Pages 自动部署根目录
├── index.html            # 主页面骨架
├── css/style.css         # 统一新中式图鉴设计系统（响应式全端适配）
├── js/
│   ├── config.js         # 商业化配置（购买链接、价格、客服、验码配置）
│   ├── qr.js             # 零依赖纯前端二维码矩阵绘制模块
│   └── app.js            # 核心前端引擎（路由、答题、计分、海报、验码）
├── data/
│   ├── catalog.json      # 33 套测试目录与精选封面
│   ├── atlas.json        # 280 幅图鉴墙轻量索引
│   └── tests/*.json      # 33 套独立题库（点击后按需懒加载）
└── assets/img/           # 全部 328 幅统一规格 WebP 工笔与审美插画
tools/
└── generate_codes.mjs    # 批量生成卡密与更新 SHA-256 哈希白名单工具
private_codes/            # 本地明文卡密目录（已在 .gitignore 中排除，不会上传）
```

## 账户解锁（本分支）

网站直接购买走爱发电。买家注册登录后付款，服务端生成订单号并绑定账户，再跳到爱发电下单页，链接末尾带 `custom_order_id`。收到爱发电 webhook 后，必须再调用查订单接口，确认已支付、金额为 ¥0.99、方案匹配，并且查单结果带回本站 `custom_order_id`，才开通该账户。查单结果没有 `custom_order_id` 时不能解锁。

小红书渠道保留。小红书买家拿到兑换码后，登录本站输入；兑换码第一次使用时绑定当前账户。

本地开发：

```bash
node tools/import_code_hashes.mjs
AFDIAN_MOCK=1 node server/local.mjs
```

密钥只放环境变量，参见 `.env.example` 与 `.dev.vars.example`。明文兑换码只放在 `private_codes/`，哈希白名单在 `private/code_hashes.json`，都不要放进 `site/`。

`vercel.json` 已把 `/api` 代理到现有 Worker，会话 Cookie 与网站同域。同时在 Vercel 和 Worker 配置同一个 `ORIGIN_SECRET`。Vercel 回源时会覆盖写入 `x-origin-secret`，Worker 只有核对通过后才采用 Vercel 提供的访客 IP（`x-real-ip` / `x-forwarded-for`）。没有可信 IP 时只按账户限流。注册不收集邮箱，因此没有邮箱找回密码。

## 开通正式收款与自动发码（3 步上手）

本项目适配个人免营业执照多渠道并行收款（支持 **小红书官方个人店 + 面包多 / 爱发电 / 发卡平台**，全平台卡密通兑）：

1. **批量生成卡密**
   ```bash
   # 生成 1000 个全新解锁码（或加 --append 追加批次）
   node tools/generate_codes.mjs --count 1000 --prefix SH26
   ```
   运行后会生成：
   - `private_codes/codes_*.txt`：纯明文卡密列表（已被 `.gitignore` 保护，绝不泄露到公开仓库），可分批导入小红书自动发货工具（如阿奇索）及面包多 / 爱发电商品的「自动发货卡密库存」；
   - `private_codes/codes_*.csv`：附带一键解锁链接 `https://test.tynriclab.cv/?code=SH26-XXXX-XXXX`，微信/站外渠道买家点击即可自动解锁；
   - `site/data/code_hashes.json`：仅保存不可逆的 SHA-256 摘要，安全提交到仓库即可。

2. **填写你的商品购买链接**
   编辑 [`site/js/config.js`](site/js/config.js)，将你在小红书店铺 / 面包多 / 爱发电创建好的 ¥0.99 商品链接填入 `channels[].url`，并更新 `supportContact` 客服联系方式。

3. **推送自动上线**
   提交 `site/js/config.js` 与 `site/data/code_hashes.json` 到 `main` 分支，GitHub Actions 会自动将 `site/` 部署到 `https://test.tynriclab.cv`。

> 进阶：如后续自建了 Cloudflare Worker / Vercel 在线验单接口，只需将接口地址填入 `site/js/config.js` 的 `verifyEndpoint`，即可无缝切换为服务端核销（并保留本地白名单降级）。
