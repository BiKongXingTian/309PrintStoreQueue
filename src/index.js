/**
 * 309 打印小店 · 订单状态查询后端
 * 运行环境：Cloudflare Workers
 * 数据存储：Cloudflare D1（SQLite）
 * 管理员鉴权：请求头 X-Admin-Key，密钥来自环境变量 ADMIN_KEY（生产环境由 Secret 注入）
 *
 * 接口约定与原 Express 版本保持完全一致，控制台程序无需改动调用方式。
 */

const VALID_STATUSES = ['waiting', 'printing', 'pending_delivery', 'ready_pickup', 'delivered'];

// 标记异常但未提供 description 时的默认提示
const DEFAULT_ABNORMAL_MSG = '订单出现异常，请联系店主。';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Key',
  'Access-Control-Max-Age': '86400',
};

// ================= 工具函数 =================

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      // 订单列表是实时数据，禁止浏览器和 CDN 缓存
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
    },
  });
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

/** 定长逐字节比较，避免字符串比较提前返回导致的时序差异 */
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** D1 行 -> 对外的 JSON 结构（0/1 还原为布尔值） */
function toOrder(row) {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    is_urgent: row.is_urgent === 1,
    is_abnormal: row.is_abnormal === 1,
    abnormal_description: row.abnormal_description || '',
    created_at: row.created_at,
  };
}

/**
 * 管理员鉴权。返回 null 表示通过，否则返回应当直接抛出的 Response。
 * 未配置密钥时返回 500，而不是默默拒绝所有请求，方便部署时定位问题。
 */
function requireAdmin(request, env) {
  if (!env.ADMIN_KEY) {
    return json(
      {
        error: '服务端未配置 ADMIN_KEY',
        hint: '请执行 wrangler secret put ADMIN_KEY，或在 Dashboard 的变量与机密中添加',
      },
      500,
    );
  }
  const provided = request.headers.get('X-Admin-Key');
  if (!provided || !safeEqual(provided, env.ADMIN_KEY)) {
    return json({ error: 'Unauthorized: Invalid or missing admin key' }, 401);
  }
  return null;
}

// ================= 订单相关处理 =================

async function listOrders(env) {
  const { results } = await env.DB.prepare(
    'SELECT id, type, status, is_urgent, is_abnormal, abnormal_description, created_at FROM orders ORDER BY created_at, id',
  ).all();
  return json((results || []).map(toOrder));
}

async function createOrder(request, env) {
  const body = await readJson(request);
  if (!body || typeof body !== 'object') {
    return json({ error: '请求体必须是合法 JSON' }, 400);
  }

  // 兼容控制台传数字单号的情况
  const rawId = body.id;
  const id = typeof rawId === 'number' ? String(rawId) : typeof rawId === 'string' ? rawId.trim() : '';

  if (!/^\d{3,4}$/.test(id)) {
    return json({ error: '订单号必须为3至4位数字' }, 400);
  }

  const type = body.type === 'delivery' ? 'delivery' : 'pickup';
  const isUrgent = body.is_urgent ? 1 : 0;
  const createdAt = new Date().toISOString();

  try {
    await env.DB.prepare(
      `INSERT INTO orders (id, type, status, is_urgent, is_abnormal, abnormal_description, created_at)
       VALUES (?, ?, 'waiting', ?, 0, '', ?)`,
    )
      .bind(id, type, isUrgent, createdAt)
      .run();
  } catch (err) {
    // 单号是主键，重复插入会触发 UNIQUE 约束
    if (/UNIQUE|constraint/i.test(String(err && err.message))) {
      return json({ error: '该订单号已存在' }, 400);
    }
    throw err;
  }

  return json(
    {
      id,
      type,
      status: 'waiting',
      is_urgent: !!isUrgent,
      is_abnormal: false,
      abnormal_description: '',
      created_at: createdAt,
    },
    201,
  );
}

async function getOrder(env, id) {
  return env.DB.prepare(
    'SELECT id, type, status, is_urgent, is_abnormal, abnormal_description, created_at FROM orders WHERE id = ?',
  )
    .bind(id)
    .first();
}

async function updateStatus(request, env, id) {
  const denied = requireAdmin(request, env);
  if (denied) return denied;

  const body = await readJson(request);
  if (!body || typeof body !== 'object') {
    return json({ error: '请求体必须是合法 JSON' }, 400);
  }

  const status = body.status;
  if (!VALID_STATUSES.includes(status)) {
    return json({ error: '无效的状态值' }, 400);
  }

  const result = await env.DB.prepare('UPDATE orders SET status = ? WHERE id = ?').bind(status, id).run();
  if (result.meta.changes === 0) {
    return json({ error: '订单不存在' }, 404);
  }

  return json(toOrder(await getOrder(env, id)));
}

async function updateFlag(request, env, id, field) {
  const denied = requireAdmin(request, env);
  if (denied) return denied;

  const body = await readJson(request);
  if (!body || typeof body !== 'object') {
    return json({ error: '请求体必须是合法 JSON' }, 400);
  }

  let result;
  if (field === 'is_abnormal') {
    // 异常：可带 description，缺省用默认文案；取消异常时清空描述
    const value = body.is_abnormal ? 1 : 0;
    const desc =
      value === 1
        ? typeof body.description === 'string' && body.description.trim()
          ? body.description.trim()
          : DEFAULT_ABNORMAL_MSG
        : '';
    result = await env.DB
      .prepare('UPDATE orders SET is_abnormal = ?, abnormal_description = ? WHERE id = ?')
      .bind(value, desc, id)
      .run();
  } else {
    // 加急：仅布尔开关
    const value = body[field] ? 1 : 0;
    result = await env.DB.prepare(`UPDATE orders SET ${field} = ? WHERE id = ?`).bind(value, id).run();
  }

  if (result.meta.changes === 0) {
    return json({ error: '订单不存在' }, 404);
  }

  return json(toOrder(await getOrder(env, id)));
}

async function deleteOrder(request, env, id) {
  const denied = requireAdmin(request, env);
  if (denied) return denied;

  const result = await env.DB.prepare('DELETE FROM orders WHERE id = ?').bind(id).run();
  if (result.meta.changes === 0) {
    return json({ error: '订单不存在' }, 404);
  }

  return json({ message: '订单已销毁', id });
}

// ================= 店铺设置与公告 =================

async function getSettings(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings').all();
  const map = Object.fromEntries((results || []).map((row) => [row.key, row.value]));

  return json({
    is_open: map.is_open !== 'false',
    notice: map.notice || '',
  });
}

async function putSettings(request, env) {
  const denied = requireAdmin(request, env);
  if (denied) return denied;

  const body = await readJson(request);
  if (!body || typeof body !== 'object') {
    return json({ error: '请求体必须是合法 JSON' }, 400);
  }

  const upsert = env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  );
  const statements = [];

  if (typeof body.is_open === 'boolean') {
    statements.push(upsert.bind('is_open', body.is_open ? 'true' : 'false'));
  }
  if (typeof body.notice === 'string') {
    statements.push(upsert.bind('notice', body.notice));
  }

  if (statements.length > 0) {
    await env.DB.batch(statements);
  }

  return getSettings(env);
}

// ================= 路由 =================

async function handleApi(request, env) {
  const url = new URL(request.url);
  const method = request.method;
  const parts = url.pathname.split('/').filter(Boolean); // ['api', 'orders', '123', 'status']

  if (!parts[1]) {
    return json({ error: 'Not Found' }, 404);
  }

  if (parts[1] === 'health') {
    return json({ ok: true, time: new Date().toISOString() });
  }

  if (parts[1] === 'orders') {
    // /api/orders
    if (parts.length === 2) {
      if (method === 'GET') return listOrders(env);
      if (method === 'POST') {
        const denied = requireAdmin(request, env);
        if (denied) return denied;
        return createOrder(request, env);
      }
    }

    // /api/orders/:id
    if (parts.length === 3 && method === 'DELETE') {
      return deleteOrder(request, env, decodeURIComponent(parts[2]));
    }

    // /api/orders/:id/status|urgent|abnormal
    if (parts.length === 4 && method === 'PUT') {
      const id = decodeURIComponent(parts[2]);
      const action = parts[3];
      if (action === 'status') return updateStatus(request, env, id);
      if (action === 'urgent') return updateFlag(request, env, id, 'is_urgent');
      if (action === 'abnormal') return updateFlag(request, env, id, 'is_abnormal');
    }
  }

  if (parts[1] === 'settings') {
    if (method === 'GET') return getSettings(env);
    if (method === 'PUT') return putSettings(request, env);
  }

  return json({ error: 'Not Found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 浏览器跨域预检
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env);
      } catch (err) {
        console.error('API 处理失败:', err && err.stack ? err.stack : err);
        return json({ error: '服务器内部错误' }, 500);
      }
    }

    // 其余请求交给静态资源（./public 目录）
    return env.ASSETS.fetch(request);
  },
};
