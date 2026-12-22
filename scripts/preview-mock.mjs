/**
 * 仅用于本地界面验收的 mock 预览服务器。
 * 不调用任何真实模型：启动后自动创建两个示例讨论（一个停在剪枝、一个走到待拍板）。
 *   node scripts/preview-mock.mjs
 * 默认 http://127.0.0.1:3091
 */
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../server.mjs';
import { createStore } from '../src/store.mjs';
import { createMockRunner, waitForStatus } from '../test/helpers.mjs';
import { normalizeCustomPreset } from '../src/rule-schema.mjs';

const port = Number(process.env.PORT || 3091);
const dir = await mkdtemp(join(tmpdir(), 'council-room-preview-'));
const store = createStore({ dataDir: dir });
await store.init();
const runner = createMockRunner({ delayMs: 180 });
const app = await createApp({ store, runner, skipRecover: true });
await new Promise((resolve, reject) => {
  app.server.once('error', reject);
  app.server.listen(port, '127.0.0.1', resolve);
});

const idea = '我们想做一个面向非技术用户的 AI 知识库，预算有限，团队只有 3 个人，应该先做哪条产品线？是先做个人版、团队版，还是先做某个垂直行业？';
const paused = await app.orchestrator.createRoom({ idea, presetId: 'scheme-b' });
await waitForStatus(store, paused.id, 'awaiting_prune', 15_000);

const autoPreset = normalizeCustomPreset({
  name: '自动连续 · 示例',
  description: '无人工暂停，首轮后自动进入交叉变异并生成审阅包。',
  models: ['gemini-4-hydrogen', 'deepseek-v4.1-flash', 'kimi-k3-1', 'glm-5.4'],
  hostModel: 'deepseek-v4.1-flash',
  round1: { pauseAfter: false, order: 'parallel', visibility: 'isolated' },
  round2: { enabled: true, order: 'parallel', assignmentCount: 3, useRoles: true },
});
await store.saveCustomPreset(autoPreset);
const decided = await app.orchestrator.createRoom({ idea: '自动连续示例：一个 3 人小团队要不要做开源社区产品？', presetId: autoPreset.id });
await waitForStatus(store, decided.id, 'awaiting_decision', 15_000);

console.log(JSON.stringify({
  port,
  dataDir: dir,
  pausedRoom: `http://127.0.0.1:${port}/#/room/${paused.id}`,
  decidedRoom: `http://127.0.0.1:${port}/#/room/${decided.id}`,
  home: `http://127.0.0.1:${port}/`,
}, null, 2));
