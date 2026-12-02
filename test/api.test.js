import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

let server, base;
before(async () => {
  ({ server } = createApp({ dbPath: ':memory:', secret: 'test-secret', rateLimitMax: 1000 }));
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

async function call(method, path, { body, token } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}
const login = async (email, password, role) => (await call('POST', '/api/auth/login', { body: { email, password, role } })).data.token;

test('health check', async () => {
  const r = await call('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'ok');
});

test('courses are public and searchable', async () => {
  const all = await call('GET', '/api/courses');
  assert.equal(all.data.length, 6);
  assert.ok(all.data.every((c) => c.enrolled === false));
  const fe = await call('GET', '/api/courses?category=Frontend');
  assert.equal(fe.data.length, 2);
  const s = await call('GET', '/api/courses?q=php');
  assert.equal(s.data.length, 1);
  assert.equal((await call('GET', '/api/courses?q=%25')).data.length, 0); // wildcard is escaped
  assert.equal((await call('GET', '/api/courses?category=Nope')).status, 400);
});

test('protected routes need a token', async () => {
  for (const p of ['/api/me', '/api/dashboard', '/api/tasks', '/api/books', '/api/certificates']) {
    assert.equal((await call('GET', p)).status, 401, p);
  }
  assert.equal((await call('POST', '/api/courses/1/enroll')).status, 401);
  assert.equal((await call('GET', '/api/me', { token: 'garbage.token.here' })).status, 401);
});

test('register, duplicate, validation, login', async () => {
  const bad = await call('POST', '/api/auth/register', { body: { name: 'A', email: 'x', password: '123' } });
  assert.equal(bad.status, 400);
  const ok = await call('POST', '/api/auth/register', { body: { name: 'New Person', email: 'New@Example.com', password: 'longenough1' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.user.role, 'Student');
  assert.equal(ok.data.user.email, 'new@example.com');
  assert.equal(ok.data.user.password_hash, undefined);
  const dup = await call('POST', '/api/auth/register', { body: { name: 'New Person', email: 'new@example.com', password: 'longenough1' } });
  assert.equal(dup.status, 409);
  // cannot self-register as admin
  const sneaky = await call('POST', '/api/auth/register', { body: { name: 'Evil', email: 'evil@example.com', password: 'longenough1', role: 'Admin' } });
  assert.equal(sneaky.data.user.role, 'Student');
  assert.equal((await call('POST', '/api/auth/login', { body: { email: 'new@example.com', password: 'wrongpass' } })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { body: { email: 'new@example.com', password: 'longenough1', role: 'Admin' } })).status, 403);
  assert.equal((await call('POST', '/api/auth/login', { body: { email: 'new@example.com', password: 'longenough1', role: 'Student' } })).status, 200);
});

test('demo student: dashboard, enrol, progress, certificates', async () => {
  const token = await login('student@ecms.test', 'student123', 'Student');
  let d = (await call('GET', '/api/dashboard', { token })).data;
  assert.deepEqual(d.stats, { enrolled: 4, submitted: 0, certificates: 1, averageProgress: 64 });
  assert.equal(d.continueLearning.length, 3);

  assert.equal((await call('POST', '/api/courses/3/enroll', { token })).status, 201);
  assert.equal((await call('POST', '/api/courses/3/enroll', { token })).status, 200); // idempotent
  assert.equal((await call('POST', '/api/courses/999/enroll', { token })).status, 404);

  assert.equal((await call('PATCH', '/api/courses/3/progress', { token, body: { progress: 150 } })).status, 400);
  assert.equal((await call('PATCH', '/api/courses/5/progress', { token, body: { progress: 10 } })).status, 404);
  assert.equal((await call('PATCH', '/api/courses/3/progress', { token, body: { progress: 100 } })).status, 200);

  const certs = (await call('GET', '/api/certificates', { token })).data;
  assert.deepEqual(certs.map((c) => c.courseId), [3, 6]);
  d = (await call('GET', '/api/dashboard', { token })).data;
  assert.equal(d.stats.enrolled, 5);
  assert.equal(d.stats.certificates, 2);
});

test('tasks and books', async () => {
  const token = await login('student@ecms.test', 'student123');
  let tasks = (await call('GET', '/api/tasks', { token })).data;
  assert.equal(tasks.length, 3);
  assert.ok(tasks.every((t) => t.submitted === false));
  assert.equal((await call('POST', `/api/tasks/${tasks[0].id}/submit`, { token })).status, 201);
  assert.equal((await call('POST', `/api/tasks/${tasks[0].id}/submit`, { token })).status, 200);
  tasks = (await call('GET', '/api/tasks', { token })).data;
  assert.equal(tasks.filter((t) => t.submitted).length, 1);
  assert.equal((await call('GET', '/api/books', { token })).data.length, 4);
  // submissions are per user
  const other = await login('instructor@ecms.test', 'instructor123');
  assert.equal((await call('GET', '/api/tasks', { token: other })).data.filter((t) => t.submitted).length, 0);
});

test('mentor follow toggles', async () => {
  const token = await login('student@ecms.test', 'student123');
  assert.equal((await call('POST', '/api/mentors/1/follow', { token })).data.following, true);
  assert.equal((await call('GET', '/api/mentors', { token })).data[0].following, true);
  assert.equal((await call('POST', '/api/mentors/1/follow', { token })).data.following, false);
  assert.equal((await call('GET', '/api/mentors')).data.length, 4); // public list
});

test('role-based access', async () => {
  const student = await login('student@ecms.test', 'student123');
  const instructor = await login('instructor@ecms.test', 'instructor123');
  const admin = await login('admin@ecms.test', 'admin123');
  const course = { title: 'Node.js Basics', category: 'Backend', instructor: 'Demo Instructor' };

  assert.equal((await call('POST', '/api/courses', { token: student, body: course })).status, 403);
  const made = await call('POST', '/api/courses', { token: instructor, body: course });
  assert.equal(made.status, 201);
  assert.equal((await call('POST', '/api/courses', { token: instructor, body: { ...course, category: 'Bad' } })).status, 400);

  assert.equal((await call('DELETE', `/api/courses/${made.data.id}`, { token: instructor })).status, 403);
  assert.equal((await call('DELETE', `/api/courses/${made.data.id}`, { token: admin })).status, 204);
  assert.equal((await call('DELETE', `/api/courses/${made.data.id}`, { token: admin })).status, 404);

  assert.equal((await call('GET', '/api/users', { token: student })).status, 403);
  const users = await call('GET', '/api/users', { token: admin });
  assert.equal(users.status, 200);
  assert.ok(users.data.every((u) => u.password_hash === undefined));
  const stu = users.data.find((u) => u.email === 'student@ecms.test');
  assert.equal((await call('PATCH', `/api/users/${stu.id}/role`, { token: admin, body: { role: 'Instructor' } })).status, 200);
  assert.equal((await call('PATCH', `/api/users/${stu.id}/role`, { token: admin, body: { role: 'Root' } })).status, 400);
});

test('bad input and unknown routes', async () => {
  assert.equal((await call('GET', '/api/nope')).status, 404);
  assert.equal((await call('DELETE', '/api/health')).status, 405);
  const res = await fetch(base + '/api/auth/login', { method: 'POST', body: '{bad json' });
  assert.equal(res.status, 400);
  const big = await fetch(base + '/api/auth/login', { method: 'POST', body: JSON.stringify({ email: 'a'.repeat(200 * 1024) }) }).catch(() => ({ status: 413 }));
  assert.equal(big.status, 413);
});

test('static files: served, and path traversal blocked', async () => {
  const idx = await fetch(base + '/');
  assert.equal(idx.status, 200);
  assert.match(idx.headers.get('content-type'), /text\/html/);
  const trav = await fetch(base + '/..%2fserver.js');
  assert.ok([403, 404].includes(trav.status));
  assert.equal((await fetch(base + '/%2e%2e/package.json')).status === 200, false);
});
