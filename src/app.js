import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { openDb, transaction } from './db.js';
import { hashPassword, verifyPassword, signToken, verifyToken } from './auth.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
};
const ROLES = ['Student', 'Instructor', 'Admin'];
const CATEGORIES = ['Frontend', 'Backend', 'Database', 'AI/ML'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// ---------- validation helpers ----------
const text = (v, field, min, max) => {
  if (typeof v !== 'string') throw new HttpError(400, `${field} is required`);
  const s = v.trim();
  if (s.length < min || s.length > max) throw new HttpError(400, `${field} must be ${min}-${max} characters`);
  return s;
};
const intId = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'Invalid id');
  return n;
};

export function createApp({
  dbPath = ':memory:', secret, corsOrigin = '', seedDemo = true,
  trustProxy = false, rateLimitMax = 20,
} = {}) {
  if (!secret) throw new Error('A JWT secret is required');
  const db = openDb(dbPath, { seedDemo });
  const q = (sql) => db.prepare(sql);

  // ---------- rate limiting (login/register) ----------
  const hits = new Map();
  const WINDOW_MS = 15 * 60 * 1000;
  function rateLimit(ctx) {
    const now = Date.now();
    const arr = (hits.get(ctx.ip) || []).filter((t) => now - t < WINDOW_MS);
    arr.push(now);
    hits.set(ctx.ip, arr);
    if (arr.length > rateLimitMax) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
  }
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some((t) => now - t < WINDOW_MS)) hits.delete(k); }, WINDOW_MS).unref();

  const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role });

  const listCourses = (userId, search = '', category = '') => {
    const like = `%${search.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
    return q(`
      SELECT c.id, c.title, c.category, c.instructor, c.icon, c.gradient,
             e.user_id IS NOT NULL AS enrolled, COALESCE(e.progress, 0) AS progress
      FROM courses c LEFT JOIN enrollments e ON e.course_id = c.id AND e.user_id = ?
      WHERE (? = '' OR c.category = ?)
        AND (lower(c.title) LIKE ? ESCAPE '\\' OR lower(c.instructor) LIKE ? ESCAPE '\\')
      ORDER BY c.id`).all(userId ?? -1, category, category, like, like)
      .map((c) => ({ ...c, enrolled: c.enrolled === 1 }));
  };

  // ---------- routes ----------
  const routes = [];
  const route = (method, pattern, handler, { auth = false, roles = null, limited = false } = {}) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
    routes.push({ method, re, keys, handler, auth, roles, limited });
  };

  route('GET', '/api/health', () => ({ status: 'ok', time: new Date().toISOString() }));

  route('POST', '/api/auth/register', (ctx) => {
    const name = text(ctx.body.name, 'Name', 2, 80);
    const email = text(ctx.body.email, 'Email', 5, 120).toLowerCase();
    const password = text(ctx.body.password, 'Password', 8, 128);
    if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address');
    if (q('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(409, 'An account with this email already exists');
    // Self-signup always creates a Student. Instructors/admins are promoted by an admin (see PATCH /api/users/:id/role).
    const r = q('INSERT INTO users (name, email, password_hash, role) VALUES (?,?,?,?)')
      .run(name, email, hashPassword(password), 'Student');
    const user = q('SELECT * FROM users WHERE id = ?').get(Number(r.lastInsertRowid));
    return [201, { token: signToken({ sub: user.id }, secret), user: publicUser(user) }];
  }, { limited: true });

  route('POST', '/api/auth/login', (ctx) => {
    const email = text(ctx.body.email, 'Email', 3, 120).toLowerCase();
    const password = text(ctx.body.password, 'Password', 1, 128);
    const role = ctx.body.role;
    const user = q('SELECT * FROM users WHERE email = ?').get(email);
    // Always run a hash comparison so timing doesn't reveal which emails exist
    const ok = verifyPassword(password, user ? user.password_hash : hashPassword('x'));
    if (!user || !ok) throw new HttpError(401, 'Invalid email or password');
    if (role && ROLES.includes(role) && role !== user.role) throw new HttpError(403, `This account is not registered as ${role}`);
    return { token: signToken({ sub: user.id }, secret), user: publicUser(user) };
  }, { limited: true });

  route('GET', '/api/me', (ctx) => ({ user: publicUser(ctx.user) }), { auth: true });

  route('GET', '/api/courses', (ctx) => {
    const category = ctx.query.get('category') || '';
    if (category && !CATEGORIES.includes(category)) throw new HttpError(400, 'Unknown category');
    return listCourses(ctx.user?.id, (ctx.query.get('q') || '').slice(0, 100), category);
  });

  route('POST', '/api/courses', (ctx) => {
    const title = text(ctx.body.title, 'Title', 3, 150);
    const category = ctx.body.category;
    if (!CATEGORIES.includes(category)) throw new HttpError(400, `Category must be one of: ${CATEGORIES.join(', ')}`);
    const instructor = text(ctx.body.instructor ?? ctx.user.name, 'Instructor', 2, 80);
    const icon = text(ctx.body.icon ?? title.slice(0, 2).toUpperCase(), 'Icon', 1, 4);
    const r = q('INSERT INTO courses (title, category, instructor, icon) VALUES (?,?,?,?)').run(title, category, instructor, icon);
    return [201, listCourses(ctx.user.id).find((c) => c.id === Number(r.lastInsertRowid))];
  }, { auth: true, roles: ['Instructor', 'Admin'] });

  route('DELETE', '/api/courses/:id', (ctx) => {
    const r = q('DELETE FROM courses WHERE id = ?').run(intId(ctx.params.id));
    if (!r.changes) throw new HttpError(404, 'Course not found');
    return [204, null];
  }, { auth: true, roles: ['Admin'] });

  route('POST', '/api/courses/:id/enroll', (ctx) => {
    const id = intId(ctx.params.id);
    if (!q('SELECT 1 FROM courses WHERE id = ?').get(id)) throw new HttpError(404, 'Course not found');
    const r = q('INSERT OR IGNORE INTO enrollments (user_id, course_id, progress) VALUES (?,?,0)').run(ctx.user.id, id);
    return [r.changes ? 201 : 200, { enrolled: true, alreadyEnrolled: !r.changes }];
  }, { auth: true });

  route('PATCH', '/api/courses/:id/progress', (ctx) => {
    const id = intId(ctx.params.id);
    const p = ctx.body.progress;
    if (!Number.isInteger(p) || p < 0 || p > 100) throw new HttpError(400, 'progress must be an integer from 0 to 100');
    const r = q('UPDATE enrollments SET progress = ? WHERE user_id = ? AND course_id = ?').run(p, ctx.user.id, id);
    if (!r.changes) throw new HttpError(404, 'You are not enrolled in this course');
    return { courseId: id, progress: p };
  }, { auth: true });

  route('GET', '/api/dashboard', (ctx) => {
    const uid = ctx.user.id;
    const one = (sql) => q(sql).get(uid);
    const enrolled = one('SELECT COUNT(*) AS n FROM enrollments WHERE user_id = ?').n;
    const submitted = one('SELECT COUNT(*) AS n FROM submissions WHERE user_id = ?').n;
    const certificates = one('SELECT COUNT(*) AS n FROM enrollments WHERE user_id = ? AND progress = 100').n;
    const avg = one('SELECT AVG(progress) AS a FROM enrollments WHERE user_id = ?').a;
    return {
      stats: { enrolled, submitted, certificates, averageProgress: avg == null ? 0 : Math.round(avg) },
      continueLearning: listCourses(uid).filter((c) => c.enrolled && c.progress < 100).slice(0, 3),
    };
  }, { auth: true });

  route('GET', '/api/tasks', (ctx) => q(`
    SELECT t.id, t.title, t.category, t.detail, t.type, t.due, s.user_id IS NOT NULL AS submitted
    FROM tasks t LEFT JOIN submissions s ON s.task_id = t.id AND s.user_id = ?
    ORDER BY t.due, t.id`).all(ctx.user.id).map((t) => ({ ...t, submitted: t.submitted === 1 })), { auth: true });

  route('POST', '/api/tasks/:id/submit', (ctx) => {
    const id = intId(ctx.params.id);
    if (!q('SELECT 1 FROM tasks WHERE id = ?').get(id)) throw new HttpError(404, 'Task not found');
    const r = q('INSERT OR IGNORE INTO submissions (user_id, task_id) VALUES (?,?)').run(ctx.user.id, id);
    return [r.changes ? 201 : 200, { submitted: true, alreadySubmitted: !r.changes }];
  }, { auth: true });

  route('GET', '/api/books', (ctx) => q('SELECT id, title FROM books ORDER BY id').all(), { auth: true });

  route('GET', '/api/certificates', (ctx) => q(`
    SELECT c.id AS courseId, c.title, 'RV University' AS issuedBy
    FROM enrollments e JOIN courses c ON c.id = e.course_id
    WHERE e.user_id = ? AND e.progress = 100 ORDER BY c.id`).all(ctx.user.id), { auth: true });

  route('GET', '/api/mentors', (ctx) => q(`
    SELECT m.id, m.name, m.title, f.user_id IS NOT NULL AS following
    FROM mentors m LEFT JOIN follows f ON f.mentor_id = m.id AND f.user_id = ?
    ORDER BY m.id`).all(ctx.user?.id ?? -1).map((m) => ({ ...m, following: m.following === 1 })));

  route('POST', '/api/mentors/:id/follow', (ctx) => {
    const id = intId(ctx.params.id);
    if (!q('SELECT 1 FROM mentors WHERE id = ?').get(id)) throw new HttpError(404, 'Mentor not found');
    return transaction(db, () => {
      const del = q('DELETE FROM follows WHERE user_id = ? AND mentor_id = ?').run(ctx.user.id, id);
      if (!del.changes) q('INSERT INTO follows (user_id, mentor_id) VALUES (?,?)').run(ctx.user.id, id);
      return { following: !del.changes };
    });
  }, { auth: true });

  route('GET', '/api/users', () => q('SELECT id, name, email, role, created_at FROM users ORDER BY id').all(),
    { auth: true, roles: ['Admin'] });

  route('PATCH', '/api/users/:id/role', (ctx) => {
    const id = intId(ctx.params.id);
    if (!ROLES.includes(ctx.body.role)) throw new HttpError(400, `role must be one of: ${ROLES.join(', ')}`);
    if (id === ctx.user.id) throw new HttpError(400, 'You cannot change your own role');
    const r = q('UPDATE users SET role = ? WHERE id = ?').run(ctx.body.role, id);
    if (!r.changes) throw new HttpError(404, 'User not found');
    return { id, role: ctx.body.role };
  }, { auth: true, roles: ['Admin'] });

  // ---------- http plumbing ----------
  function readBody(req, limit = 100 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = []; let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) { reject(new HttpError(413, 'Request body too large')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        if (!size) return resolve({});
        try {
          const b = JSON.parse(Buffer.concat(chunks).toString());
          if (b === null || typeof b !== 'object' || Array.isArray(b)) throw 0;
          resolve(b);
        } catch { reject(new HttpError(400, 'Body must be a JSON object')); }
      });
      req.on('error', reject);
    });
  }

  function send(res, status, data, extra = {}) {
    const body = data === null || data === undefined ? '' : JSON.stringify(data);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), ...extra });
    res.end(body);
  }

  function serveStatic(req, res, pathname) {
    let rel = decodeURIComponent(pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, { error: 'Forbidden' });
    fs.readFile(file, (err, buf) => {
      if (err) return send(res, 404, { error: 'Not found' });
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': file.endsWith('.html') ? 'no-cache' : 'public, max-age=3600',
      });
      res.end(buf);
    });
  }

  const server = http.createServer(async (req, res) => {
    const headers = {
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
    };
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    if (corsOrigin) {
      res.setHeader('Access-Control-Allow-Origin', corsOrigin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader('Vary', 'Origin');
    }
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
        return serveStatic(req, res, url.pathname);
      }

      let matched = null, pathMatched = false;
      for (const r of routes) {
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        pathMatched = true;
        if (r.method !== req.method) continue;
        matched = { r, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) };
        break;
      }
      if (!matched) throw new HttpError(pathMatched ? 405 : 404, pathMatched ? 'Method not allowed' : 'Endpoint not found');

      const ip = trustProxy
        ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress
        : req.socket.remoteAddress;
      const ctx = { ip, params: matched.params, query: url.searchParams, body: {}, user: null };

      const header = req.headers.authorization || '';
      if (header.startsWith('Bearer ')) {
        const payload = verifyToken(header.slice(7), secret);
        if (payload) ctx.user = q('SELECT * FROM users WHERE id = ?').get(payload.sub) || null;
      }
      if (matched.r.auth && !ctx.user) throw new HttpError(401, 'Please sign in');
      if (matched.r.roles && !matched.r.roles.includes(ctx.user.role)) throw new HttpError(403, 'You do not have permission to do this');
      if (matched.r.limited) rateLimit(ctx);
      if (req.method === 'POST' || req.method === 'PATCH') ctx.body = await readBody(req);

      const out = await matched.r.handler(ctx);
      if (Array.isArray(out) && typeof out[0] === 'number') send(res, out[0], out[1]);
      else send(res, 200, out);
    } catch (err) {
      if (err instanceof HttpError) return send(res, err.status, { error: err.message });
      console.error(err);
      send(res, 500, { error: 'Internal server error' });
    }
  });

  server.on('close', () => db.close());
  return { server, db };
}

export const randomSecret = () => crypto.randomBytes(48).toString('hex');
