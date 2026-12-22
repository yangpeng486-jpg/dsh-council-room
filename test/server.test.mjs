import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createStore } from '../src/store.mjs';
import { createApp } from '../server.mjs';
import { createMockRunner, waitForStatus } from './helpers.mjs';

test('HTTP API / 静态页面 / SSE / 导出 冒烟测试', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'council-room-http-'));
  const store = createStore({ dataDir: dir });
  await store.init();
  const runner = createMockRunner({ delayMs: 20 });
  const app = await createApp({ store, runner, skipRecover: true });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const port = app.server.address().port;
  const base = `http://127.0.0.1:${port}`;

  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.profile, 'council');
  assert.ok(Array.isArray(health.defaultModels) && health.defaultModels.includes('gemini-4-hydrogen'));

  const models = await (await fetch(`${base}/api/models`)).json();
  assert.ok(models.models.some((m) => m.id === 'hy4std'));
  assert.ok(!models.models.some((m) => m.id === 'deepseek-v4-pro'), '禁用模型不应出现在模型池');

  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /text\/html/);
  const homeText = await home.text();
  assert.match(homeText, /思想圆桌/);
  assert.match(homeText, /app\.js/);

  const js = await fetch(`${base}/app.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  assert.match(await js.text(), /renderHome/);

  // 预设 API：支持更新内置模板名称并恢复
  const updatedBuiltin = await fetch(`${base}/api/presets/scheme-b`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '我的深度碰撞', models: ['gemini-4-hydrogen', 'deepseek-v4.1-flash'] }),
  });
  assert.equal(updatedBuiltin.status, 200);
  await fetch(`${base}/api/presets/restore`, { method: 'POST' });

  const createdPreset = await fetch(`${base}/api/presets`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'HTTP 自定义规则',
      models: ['gemini-4-hydrogen', 'kimi-k3-1', 'glm-5.4'],
      round1: { pauseAfter: true, order: 'parallel' },
      round2: { enabled: true, assignmentCount: 3 },
    }),
  });
  assert.equal(createdPreset.status, 201);
  const custom = (await createdPreset.json()).preset;
  assert.match(custom.id, /^custom-/);
  const put = await fetch(`${base}/api/presets/${custom.id}`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...custom, name: '更新后的名字' }),
  });
  assert.equal(put.status, 200);
  assert.equal((await put.json()).preset.name, '更新后的名字');
  const del = await fetch(`${base}/api/presets/${custom.id}`, { method: 'DELETE' });
  assert.equal(del.status, 200);

  // 创建房间
  const createRes = await fetch(`${base}/api/rooms`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ idea: 'HTTP 测试：小团队应该先做哪条产品线？', presetId: 'lite' }),
  });
  assert.equal(createRes.status, 202);
  const room = await createRes.json();
  assert.match(room.id, /^r-/);

  const paused = await waitForStatus(store, room.id, 'awaiting_prune');

  const fetched = await (await fetch(`${base}/api/rooms/${room.id}`)).json();
  assert.equal(fetched.id, room.id);
  assert.equal(fetched.status, 'awaiting_prune');
  assert.equal(fetched.round1.summary.cards.length, 3);

  const list = await (await fetch(`${base}/api/rooms`)).json();
  assert.ok(list.rooms.some((r) => r.id === room.id && r.status === 'awaiting_prune' && r.cardCount === 3));

  // SSE 首包
  const controller = new AbortController();
  const sse = await fetch(`${base}/api/rooms/${room.id}/events`, { signal: controller.signal });
  assert.equal(sse.status, 200);
  assert.match(sse.headers.get('content-type'), /text\/event-stream/);
  const reader = sse.body.getReader();
  let sseText = '';
  for (let i = 0; i < 6 && !sseText.includes('event: room'); i++) {
    const { value, done } = await reader.read();
    if (done) break;
    sseText += new TextDecoder().decode(value);
  }
  assert.match(sseText, /event: room/);
  assert.match(sseText, new RegExp(room.id));
  controller.abort();

  // 剪枝并进入交叉变异
  const decisions = Object.fromEntries(paused.round1.summary.cards.map((card, i) => [card.id, { status: i === 0 ? 'keep' : 'drop' }]));
  const pruneRes = await fetch(`${base}/api/rooms/${room.id}/prune`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ decisions, constraints: '两周内验证', action: 'mutate' }),
  });
  assert.equal(pruneRes.status, 202);
  const decided = await waitForStatus(store, room.id, 'awaiting_decision');
  assert.ok(decided.review.status === 'complete' || decided.review.status === 'raw_only');

  const decisionRes = await fetch(`${base}/api/rooms/${room.id}/decision`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ decision: '先做两周 MVP', note: 'HTTP 测试记录' }),
  });
  assert.equal(decisionRes.status, 200);
  assert.equal((await decisionRes.json()).status, 'done');

  const exported = await fetch(`${base}/api/rooms/${room.id}/export`);
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-type'), /text\/markdown/);
  assert.match(exported.headers.get('content-disposition'), /council-/);
  const markdown = await exported.text();
  assert.match(markdown, /## 人工最终拍板/);
  assert.match(markdown, /先做两周 MVP/);

  const notFound = await fetch(`${base}/api/rooms/does-not-exist`);
  assert.equal(notFound.status, 404);
});
