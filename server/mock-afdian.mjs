import { signAfdian } from '../worker/src/crypto.mjs';

export function createMockAfdian(userId, token, planId) {
  const orders = new Map();

  function checkSign(body) {
    const params = typeof body.params === 'string' ? body.params : '';
    const ts = body.ts;
    const sign = body.sign;
    return Boolean(
      sign
      && params
      && ts
      && body.user_id === userId
      && sign === signAfdian(token, userId, params, ts)
    );
  }

  function publicOrder(order) {
    const copy = { ...order };
    if (copy.omit_custom_order_id) {
      delete copy.custom_order_id;
    }
    delete copy.omit_custom_order_id;
    return copy;
  }

  async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/mock-afdian/, '') || '/';

    if (path === '/checkout' && request.method === 'GET') {
      const custom = url.searchParams.get('custom_order_id') || '';
      return new Response(
        `<!doctype html><meta charset="utf-8"><title>mock afdian</title><p>mock checkout ${custom}</p>`,
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    }

    const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};

    if (path === '/seed' && request.method === 'POST') {
      const out = String(body.out_trade_no || '');
      if (!out) return json({ error: 'missing out_trade_no' }, 400);
      const prev = orders.get(out) || { out_trade_no: out };
      const next = {
        ...prev,
        out_trade_no: out,
        custom_order_id: body.custom_order_id != null ? String(body.custom_order_id) : (prev.custom_order_id || ''),
        user_id: body.user_id || prev.user_id || 'buyer-mock',
        plan_id: body.plan_id != null ? String(body.plan_id) : (prev.plan_id || planId),
        month: 1,
        total_amount: body.total_amount != null ? String(body.total_amount) : (prev.total_amount || '0.99'),
        show_amount: body.show_amount != null ? String(body.show_amount) : (prev.show_amount || '0.99'),
        status: body.status != null ? Number(body.status) : (prev.status != null ? prev.status : 2),
        remark: '',
        redeem_id: '',
        product_type: body.product_type != null ? Number(body.product_type) : 1,
        discount: '0.00',
        sku_detail: prev.sku_detail || [],
        omit_custom_order_id: body.omit_custom_order_id === true || body.custom_order_id === null
      };
      if (body.omit_custom_order_id === true || body.custom_order_id === null) {
        next.custom_order_id = '';
        next.omit_custom_order_id = true;
      }
      orders.set(out, next);
      return json({ ok: true, order: publicOrder(next) });
    }

    if (path === '/api/open/query-order' && request.method === 'POST') {
      if (!checkSign(body)) {
        return json({ ec: 400005, em: 'sign validation failed', data: {} });
      }
      let params = {};
      try {
        params = JSON.parse(body.params);
      } catch {
        return json({ ec: 400003, em: 'params was not valid json string', data: {} });
      }

      let list = [...orders.values()].map(publicOrder);
      if (params.out_trade_no) {
        const wanted = String(params.out_trade_no).split(',').map(s => s.trim()).filter(Boolean);
        list = wanted.map(id => orders.get(id)).filter(Boolean).map(publicOrder);
      } else {
        const page = Math.max(1, Number(params.page) || 1);
        const perPage = Math.min(100, Math.max(1, Number(params.per_page) || 50));
        list = [...orders.values()].reverse().map(publicOrder);
        const start = (page - 1) * perPage;
        const sliced = list.slice(start, start + perPage);
        return json({
          ec: 200,
          em: '',
          data: {
            list: sliced,
            total_count: list.length,
            total_page: Math.max(1, Math.ceil(list.length / perPage))
          }
        });
      }

      return json({
        ec: 200,
        em: '',
        data: {
          list,
          total_count: list.length,
          total_page: 1
        }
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
