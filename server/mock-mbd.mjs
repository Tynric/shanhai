import { signMbd } from '../worker/src/crypto.mjs';

export function createMockMbd(appId, appKey) {
  const orders = new Map();

  function checkSign(body) {
    const copy = { ...body };
    const sign = copy.sign;
    delete copy.sign;
    return sign && sign === signMbd(copy, appKey) && copy.app_id === appId;
  }

  async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/mock-mbd/, '') || '/';
    const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};

    if (path === '/seed' && request.method === 'POST') {
      const out = String(body.out_trade_no || '');
      if (!out) return json({ error: 'missing out_trade_no' }, 400);
      const prev = orders.get(out) || { out_trade_no: out };
      orders.set(out, {
        ...prev,
        amount: body.amount != null ? Number(body.amount) : (prev.amount || 99),
        state: body.state != null ? Number(body.state) : 1,
        refund_state: body.refund_state != null ? Number(body.refund_state) : 0,
        payway: body.payway || prev.payway || 2
      });
      return json({ ok: true, order: orders.get(out) });
    }

    if (!checkSign(body)) return json({ error: 'error sign' }, 400);

    if (path === '/release/alipay/pay' || path === '/release/wx/prepay') {
      const out = String(body.out_trade_no || '');
      if (!out) return json({ error: 'missing out_trade_no' }, 400);
      orders.set(out, {
        out_trade_no: out,
        amount: Number(body.amount_total || 0),
        state: 0,
        refund_state: 0,
        payway: path.includes('wx') ? 1 : 2
      });
      if (path.includes('wx')) {
        return json({ h5_url: `https://example.invalid/mock-wechat?out_trade_no=${encodeURIComponent(out)}` });
      }
      return json({ body: `<html><body>mock alipay ${out}</body></html>` });
    }

    if (path === '/release/main/search_order') {
      const out = String(body.out_trade_no || '');
      const order = orders.get(out);
      if (!order) return json({ error: '找不到该订单' });
      return json({
        order_id: out,
        charge_id: `mock-${out}`,
        description: '观己图鉴全站解锁',
        amount: String(order.amount),
        state: String(order.state),
        payway: String(order.payway),
        refund_state: String(order.refund_state),
        refund_amount: '0'
      });
    }

    return json({ error: 'not found' }, 404);
  }

  return { handle, orders };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}
