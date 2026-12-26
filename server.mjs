#!/usr/bin/env node
/** 众议厅 HTTP / SSE 服务。默认只监听 127.0.0.1。 */
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { MODEL_POOL, DEFAULT_MODEL_IDS, PERSONA_PRESETS, discoverModels } from './src/models.mjs';
import { createStore } from './src/store.mjs';
import { createDshRunner } from './src/dsh-runner.mjs';
import { createOrchestrator, roomSummary } from './src/orchestrator.mjs';
import { normalizeCustomPreset, isBuiltinPresetId } from './src/rule-schema.mjs';
import { buildMarkdown } from './src/export.mjs';
import { TEMPLATE_VARS } from './src/presets.mjs';
import { readWorkBuddyCredits, summarizeRoomUsage } from './src/usage.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)));
const publicDir = join(projectRoot, 'public');
const MAX_BODY = 1_500_000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function errorPayload(error) {
  return { error: String(error?.message || error || '请求失败'), status: Number(error?.status || 500) };
}

async function readBody(req) {
  return new Promise((resolvePromise, rejectPromise) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        rejectPromise(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) { resolvePromise({}); return; }
      try {
        resolvePromise(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        rejectPromise(Object.assign(new Error('请求体不是有效的 JSON'), { status: 400 }));
      }
    });
    req.on('error', rejectPromise);
  });
}

async function serveStatic(req, res, pathname) {
  let path = pathname;
  if (path === '/' || path === '') path = '/index.html';
  let decoded;
  try { decoded = decodeURIComponent(path); } catch { return false; }
  const filePath = resolve(publicDir, `.${normalize(decoded)}`);
  if (filePath !== publicDir && !filePath.startsWith(publicDir + sep)) return false;
  let info;
  try { info = await stat(filePath); } catch { return false; }
  if (!info.isFile()) return false;
  const body = await readFile(filePath);
  res.writeHead(200, {
    'content-type': MIME[extname(filePath)] || 'application/octet-stream',
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}

export async function createApp(options = {}) {
  const store = options.store || createStore();
  await store.init();
  await discoverModels({ ctx: options.ctx || null }).catch(() => {});
  const runner = options.runner || createDshRunner({
    ctx: options.ctx || null,
    bin: process.env.DSH_BIN,
    profile: process.env.DSH_ROUNDTABLE_PROFILE || process.env.DSH_COUNCIL_PROFILE || '',
  });
  /** roomId -> Set<ServerResponse> */
  const subscribers = new Map();
  const broadcast = (room) => {
    const set = subscribers.get(room.id);
    if (!set || !set.size) return;
    const payload = `event: room\ndata: ${JSON.stringify(room)}\n\n`;
    for (const res of set) {
      try { res.write(payload); } catch {}
    }
  };
  const orchestrator = createOrchestrator({ runner, store, broadcast });
  if (!options.skipRecover) await store.recoverInterrupted();

  async function handleApi(req, res, url) {
    const method = req.method || 'GET';
    const parts = url.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
    if (parts[0] !== 'api') return false;

    if (method === 'GET' && parts.length === 2 && parts[1] === 'health') {
      json(res, 200, {
        ok: true,
        name: '众议厅',
        profile: runner.profile || 'council',
        defaultModels: DEFAULT_MODEL_IDS,
        templateVars: TEMPLATE_VARS,
      });
      return true;
    }

    if (method === 'GET' && parts.length === 2 && parts[1] === 'models') {
      const info = await discoverModels({ ctx: options.ctx || null }).catch(() => null);
      json(res, 200, {
        models: info?.models || MODEL_POOL,
        defaultModels: DEFAULT_MODEL_IDS,
        personas: await store.listPersonas(),
        agyAvailable: info?.agyAvailable ?? true,
        syncedAt: info?.syncedAt || Date.now(),
        source: info?.source || 'static',
      });
      return true;
    }

    if (method === 'POST' && parts.length === 3 && parts[1] === 'models' && parts[2] === 'sync') {
      const info = await discoverModels({ ctx: options.ctx || null });
      json(res, 200, { ...info, personas: await store.listPersonas() });
      return true;
    }

    if (method === 'GET' && parts.length === 2 && parts[1] === 'personas') {
      json(res, 200, { personas: await store.listPersonas() });
      return true;
    }

    if (method === 'POST' && parts.length === 2 && parts[1] === 'personas') {
      const body = await readBody(req);
      const persona = await store.savePersona(body);
      json(res, 201, { persona, personas: await store.listPersonas() });
      return true;
    }

    if (method === 'DELETE' && parts.length === 3 && parts[1] === 'personas') {
      await store.deletePersona(parts[2]);
      json(res, 200, { ok: true, personas: await store.listPersonas() });
      return true;
    }

    if (method === 'GET' && parts.length === 2 && parts[1] === 'usage') {
      const rooms = await store.listRooms();
      let totalTokens = 0;
      let inputTokens = 0;
      let outputTokens = 0;
      let totalCalls = 0;
      let measuredCount = 0;
      let estimatedCount = 0;
      const byModel = {};
      for (const r of rooms) {
        const u = summarizeRoomUsage(r);
        totalTokens += u.totalTokens;
        inputTokens += u.inputTokens;
        outputTokens += u.outputTokens;
        totalCalls += u.calls;
        measuredCount += u.measuredCount;
        estimatedCount += u.estimatedCount;
        for (const m of u.byModel) {
          if (!byModel[m.model]) byModel[m.model] = { model: m.model, calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, durationMs: 0 };
          byModel[m.model].calls += m.calls;
          byModel[m.model].inputTokens += m.inputTokens;
          byModel[m.model].outputTokens += m.outputTokens;
          byModel[m.model].totalTokens += m.totalTokens;
          byModel[m.model].durationMs += m.durationMs;
        }
      }
      const credits = await readWorkBuddyCredits().catch(() => ({ available: false, totalCredits: 0, accounts: [] }));
      json(res, 200, {
        roomCount: rooms.length,
        totalCalls,
        inputTokens,
        outputTokens,
        totalTokens,
        measuredCount,
        estimatedCount,
        byModel: Object.values(byModel).sort((a, b) => b.totalTokens - a.totalTokens),
        workbuddy: credits,
      });
      return true;
    }

    if (method === 'GET' && parts.length === 2 && parts[1] === 'presets') {
      json(res, 200, { presets: await store.listPresets(), templateVars: TEMPLATE_VARS });
      return true;
    }

    if (method === 'POST' && parts.length === 2 && parts[1] === 'presets') {
      const body = await readBody(req);
      if (isBuiltinPresetId(body?.id)) throw Object.assign(new Error('内置规则不能覆盖，可另存为新规则'), { status: 403 });
      const preset = normalizeCustomPreset(body);
      await store.saveCustomPreset(preset);
      json(res, 201, { preset });
      return true;
    }

    if (method === 'POST' && parts.length === 3 && parts[1] === 'presets' && parts[2] === 'restore') {
      const presets = await store.restoreBuiltinPresets();
      json(res, 200, { presets });
      return true;
    }

    if (parts[1] === 'presets' && parts.length === 3) {
      const id = parts[2];
      if (method === 'PUT') {
        const body = await readBody(req);
        const normalized = normalizeCustomPreset(body);
        const preset = isBuiltinPresetId(id) ? { ...normalized, id, builtin: true } : { ...normalized, id };
        await store.saveCustomPreset(preset);
        json(res, 200, { preset });
        return true;
      }
      if (method === 'DELETE') {
        await store.deleteCustomPreset(id);
        json(res, 200, { ok: true });
        return true;
      }
    }

    if (parts[1] === 'rooms') {
      // GET /api/rooms
      if (method === 'GET' && parts.length === 2) {
        const rooms = await store.listRooms();
        json(res, 200, { rooms: rooms.map(roomSummary) });
        return true;
      }
      // POST /api/rooms
      if (method === 'POST' && parts.length === 2) {
        const body = await readBody(req);
        const room = await orchestrator.createRoom(body);
        json(res, 202, room);
        return true;
      }
      const id = parts[2];
      // GET /api/rooms/:id/events (SSE)
      if (method === 'GET' && parts.length === 4 && parts[3] === 'events') {
        const room = await orchestrator.getRoom(id);
        if (!room) { json(res, 404, { error: '讨论不存在' }); return true; }
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        res.write(`retry: 1500\n`);
        res.write(`event: room\ndata: ${JSON.stringify(room)}\n\n`);
        if (!subscribers.has(id)) subscribers.set(id, new Set());
        subscribers.get(id).add(res);
        req.on('close', () => {
          subscribers.get(id)?.delete(res);
          if (subscribers.get(id)?.size === 0) subscribers.delete(id);
        });
        return true;
      }
      // GET /api/rooms/:id
      if (method === 'GET' && parts.length === 3) {
        const room = await orchestrator.getRoom(id);
        if (!room) { json(res, 404, { error: '讨论不存在' }); return true; }
        json(res, 200, room);
        return true;
      }
      // GET /api/rooms/:id/usage
      if (method === 'GET' && parts.length === 4 && parts[3] === 'usage') {
        const room = await orchestrator.getRoom(id);
        if (!room) { json(res, 404, { error: '讨论不存在' }); return true; }
        const usage = summarizeRoomUsage(room);
        const credits = await readWorkBuddyCredits().catch(() => ({ available: false, totalCredits: 0, accounts: [] }));
        json(res, 200, { usage, workbuddy: credits });
        return true;
      }
      // POST /api/rooms/:id/chat/message
      if (method === 'POST' && parts.length === 5 && parts[3] === 'chat' && parts[4] === 'message') {
        const body = await readBody(req);
        const room = await orchestrator.postChatMessage(id, body);
        json(res, 200, room);
        return true;
      }
      // POST /api/rooms/:id/chat/control
      if (method === 'POST' && parts.length === 5 && parts[3] === 'chat' && parts[4] === 'control') {
        const body = await readBody(req);
        const room = await orchestrator.controlChat(id, body);
        json(res, 202, room);
        return true;
      }
      // POST /api/rooms/:id/roster
      if (method === 'POST' && parts.length === 4 && parts[3] === 'roster') {
        const body = await readBody(req);
        const room = await orchestrator.updateRoster(id, body);
        json(res, 200, room);
        return true;
      }
      // POST /api/rooms/:id/round1/append
      if (method === 'POST' && parts.length === 5 && parts[3] === 'round1' && parts[4] === 'append') {
        const body = await readBody(req);
        const room = await orchestrator.appendRound1Model(id, body);
        json(res, 202, room);
        return true;
      }
      // POST /api/rooms/:id/resummarize
      if (method === 'POST' && parts.length === 4 && parts[3] === 'resummarize') {
        const room = await orchestrator.resummarizeRound1(id);
        json(res, 202, room);
        return true;
      }
      // POST /api/rooms/:id/archive
      if (method === 'POST' && parts.length === 4 && parts[3] === 'archive') {
        const body = await readBody(req);
        const room = await orchestrator.archiveRoom(id, body?.archived !== false);
        json(res, 200, room);
        return true;
      }
      // POST /api/rooms/:id/stop
      if (method === 'POST' && parts.length === 4 && parts[3] === 'stop') {
        const room = await orchestrator.stopRoom(id);
        json(res, 200, room);
        return true;
      }
      // POST /api/rooms/:id/pause
      if (method === 'POST' && parts.length === 4 && parts[3] === 'pause') {
        const room = await orchestrator.pauseRoom(id);
        json(res, 200, room);
        return true;
      }
      // POST /api/rooms/:id/prune
      if (method === 'POST' && parts.length === 4 && parts[3] === 'prune') {
        const body = await readBody(req);
        const room = await orchestrator.submitPrune(id, body);
        json(res, 202, room);
        return true;
      }
      // POST /api/rooms/:id/auto-advance
      if (method === 'POST' && parts.length === 4 && parts[3] === 'auto-advance') {
        const body = await readBody(req);
        const room = await orchestrator.controlAutoAdvance(id, body);
        json(res, 200, room);
        return true;
      }
      // POST /api/rooms/:id/decision
      if (method === 'POST' && parts.length === 4 && parts[3] === 'decision') {
        const body = await readBody(req);
        const room = await orchestrator.recordDecision(id, body);
        json(res, 200, room);
        return true;
      }
      // GET /api/rooms/:id/export
      if (method === 'GET' && parts.length === 4 && parts[3] === 'export') {
        const room = await orchestrator.getRoom(id);
        if (!room) { json(res, 404, { error: '讨论不存在' }); return true; }
        const markdown = buildMarkdown(room);
        try { await store.saveExport(room, markdown); } catch {}
        const body = Buffer.from(markdown, 'utf8');
        res.writeHead(200, {
          'content-type': 'text/markdown; charset=utf-8',
          'content-disposition': `attachment; filename="council-${id}.md"`,
          'content-length': body.length,
          'cache-control': 'no-store',
        });
        res.end(body);
        return true;
      }
    }

    json(res, 404, { error: '未知的 API 路径' });
    return true;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    try {
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }
      const served = await serveStatic(req, res, url.pathname);
      if (!served) {
        if (url.pathname.startsWith('/plugins/')) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        // SPA fallback for client-side routes
        try {
          const html = await readFile(join(publicDir, 'index.html'));
          res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
          res.end(html);
        } catch {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
        }
      }
    } catch (error) {
      if (res.headersSent) {
        try { res.end(); } catch {}
        return;
      }
      const status = Number(error?.status) || 500;
      if (status >= 500) console.error('[http]', error);
      json(res, status, errorPayload(error));
    }
  });

  // SSE 心跳
  const heartbeat = setInterval(() => {
    for (const set of subscribers.values()) {
      for (const res of set) {
        try { res.write(': ping\n\n'); } catch {}
      }
    }
  }, 15_000);
  heartbeat.unref?.();

  return {
    server,
    handleRequest: async (req, res, prefix = '') => {
      const rawUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname = rawUrl.pathname;
      if (prefix && pathname.startsWith(prefix)) pathname = pathname.slice(prefix.length) || '/';
      const scopedUrl = new URL(pathname + rawUrl.search, 'http://127.0.0.1');
      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, scopedUrl);
        return;
      }
      const served = await serveStatic(req, res, pathname);
      if (!served) {
        const html = await readFile(join(publicDir, 'index.html'));
        res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
        res.end(html);
      }
    },
    store,
    runner,
    orchestrator,
    subscribers,
    close: () => new Promise((resolvePromise) => {
      clearInterval(heartbeat);
      for (const set of subscribers.values()) for (const res of set) { try { res.end(); } catch {} }
      subscribers.clear();
      server.close(() => resolvePromise());
    }),
  };
}

function parseArgs(argv) {
  const args = { host: process.env.HOST || '127.0.0.1', port: Number(process.env.PORT || 3090) };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' || argv[i] === '-p') args.port = Number(argv[++i]);
    else if (argv[i] === '--host') args.host = argv[++i];
  }
  return args;
}

async function main() {
  const { host, port } = parseArgs(process.argv.slice(2));
  const app = await createApp();
  await new Promise((resolvePromise, rejectPromise) => {
    app.server.once('error', rejectPromise);
    app.server.listen(port, host, resolvePromise);
  });
  console.log(`众议厅已启动: http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`);
  console.log(`DSH profile: ${app.runner.profile || process.env.DSH_COUNCIL_PROFILE || 'council'} · DSH_BIN: ${process.env.DSH_BIN || 'auto'}`);
  const shutdown = async () => {
    await app.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
