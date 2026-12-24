const USERNAME_RE = /^[a-zA-Z0-9_\u4e00-\u9fff]{3,24}$/;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function normalizeUsername(raw) {
  return String(raw || '').trim().toLowerCase();
}

export function validateCredentials(username, password) {
  if (!USERNAME_RE.test(username)) {
    return '用户名需为 3 到 24 位，只能包含汉字、字母、数字或下划线。';
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 72) {
    return '密码长度需为 8 到 72 位。';
  }
  return '';
}

export function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx < 1) return;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!key) return;
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      // Malformed cookie values are ignored and treated as logged out.
    }
  });
  return out;
}

export function sessionCookie(id, env, maxAgeSec = Math.floor(SESSION_TTL_MS / 1000)) {
  const crossSite = env.COOKIE_CROSS_SITE === '1';
  const bits = [
    `shanhai_sid=${encodeURIComponent(id)}`,
    'Path=/',
    'HttpOnly',
    crossSite ? 'SameSite=None' : 'SameSite=Lax',
    `Max-Age=${maxAgeSec}`
  ];
  if (crossSite || env.COOKIE_SECURE === '1') bits.push('Secure');
  return bits.join('; ');
}

export function clearSessionCookie(env) {
  return sessionCookie('', env, 0);
}
