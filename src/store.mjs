/** 本地文件持久化：规则预设、房间状态、Markdown 导出。全部落在项目 data/ 下。 */
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtinPresets } from './presets.mjs';
import { PERSONA_PRESETS } from './models.mjs';
import { normalizeCustomPreset, isBuiltinPresetId } from './rule-schema.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function atomicWrite(file, content) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  return writeFile(tmp, content, 'utf8').then(() => rename(tmp, file));
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function createStore({ dataDir } = {}) {
  const root = resolve(dataDir || process.env.ROUNDTABLE_DATA_DIR || process.env.COUNCIL_DATA_DIR || join(projectRoot, 'data'));
  const roomsDir = join(root, 'rooms');
  const exportsDir = join(root, 'exports');
  const presetsFile = join(root, 'presets.json');
  const personasFile = join(root, 'personas.json');
  let readyPromise = null;
  let customPresets = [];
  let hiddenBuiltins = [];
  let builtinOverrides = {};
  let customPersonas = [];
  let hiddenPersonas = [];

  async function init() {
    if (!readyPromise) {
      readyPromise = (async () => {
        await mkdir(roomsDir, { recursive: true });
        await mkdir(exportsDir, { recursive: true });
        const saved = await readJson(presetsFile, { presets: [], hiddenBuiltins: [], builtinOverrides: {} });
        customPresets = [];
        hiddenBuiltins = Array.isArray(saved?.hiddenBuiltins) ? saved.hiddenBuiltins.filter((x) => typeof x === 'string') : [];
        builtinOverrides = saved?.builtinOverrides && typeof saved.builtinOverrides === 'object' ? saved.builtinOverrides : {};
        for (const raw of Array.isArray(saved?.presets) ? saved.presets : []) {
          try {
            const normalized = normalizeCustomPreset(raw, { id: raw.id });
            if (!isBuiltinPresetId(normalized.id)) customPresets.push(normalized);
          } catch {}
        }
        if (!saved || !Array.isArray(saved.presets)) {
          await atomicWrite(presetsFile, JSON.stringify({ presets: [], hiddenBuiltins: [], builtinOverrides: {} }, null, 2));
        }
        const pSaved = await readJson(personasFile, { personas: [], hiddenPersonas: [] });
        customPersonas = Array.isArray(pSaved?.personas) ? pSaved.personas.filter((p) => p?.id && p?.name) : [];
        hiddenPersonas = Array.isArray(pSaved?.hiddenPersonas) ? pSaved.hiddenPersonas.filter((x) => typeof x === 'string') : [];
      })();
    }
    return readyPromise;
  }

  async function persistPresets() {
    await atomicWrite(presetsFile, JSON.stringify({ presets: customPresets, hiddenBuiltins, builtinOverrides }, null, 2));
  }

  async function persistPersonas() {
    await atomicWrite(personasFile, JSON.stringify({ personas: customPersonas, hiddenPersonas }, null, 2));
  }

  async function listPersonas() {
    await init();
    const hidden = new Set(hiddenPersonas);
    const defaults = PERSONA_PRESETS.filter((p) => !hidden.has(p.id)).map((p) => ({ ...p, builtin: true }));
    return [...defaults, ...structuredClone(customPersonas)];
  }

  async function savePersona(input) {
    await init();
    const name = String(input?.name || '').trim().slice(0, 32);
    const trait = String(input?.trait || '').trim().slice(0, 400);
    const badge = String(input?.badge || name.slice(0, 4) || '角色').trim().slice(0, 12);
    if (!name) throw Object.assign(new Error('请填写角色名称'), { status: 400 });
    if (!trait) throw Object.assign(new Error('请填写角色的性格或视角描述'), { status: 400 });
    const id = String(input?.id || '').trim() || `persona-${Date.now().toString(36)}`;
    const entry = { id, name, badge, trait, builtin: false };
    const idx = customPersonas.findIndex((p) => p.id === id);
    if (idx >= 0) customPersonas[idx] = entry;
    else customPersonas.push(entry);
    await persistPersonas();
    return entry;
  }

  async function deletePersona(id) {
    await init();
    if (PERSONA_PRESETS.some((p) => p.id === id)) {
      if (!hiddenPersonas.includes(id)) hiddenPersonas.push(id);
      await persistPersonas();
      return { ok: true };
    }
    const before = customPersonas.length;
    customPersonas = customPersonas.filter((p) => p.id !== id);
    if (customPersonas.length === before) throw Object.assign(new Error('角色不存在'), { status: 404 });
    await persistPersonas();
    return { ok: true };
  }

  async function listPresets() {
    await init();
    const hidden = new Set(hiddenBuiltins);
    const builtins = builtinPresets()
      .filter((p) => !hidden.has(p.id))
      .map((p) => (builtinOverrides[p.id] ? { ...p, ...builtinOverrides[p.id], id: p.id, builtin: true } : p));
    return [...builtins, ...structuredClone(customPresets)];
  }

  async function getPreset(id) {
    await init();
    const visible = await listPresets();
    const found = visible.find((p) => p.id === id);
    if (found) return found;
    const raw = builtinPresets().find((p) => p.id === id);
    if (!raw) return null;
    return builtinOverrides[id] ? { ...raw, ...builtinOverrides[id], id: raw.id, builtin: true } : raw;
  }

  async function saveCustomPreset(preset) {
    await init();
    if (isBuiltinPresetId(preset.id)) {
      builtinOverrides[preset.id] = { ...preset, builtin: true };
      await persistPresets();
      return { ...preset, builtin: true };
    }
    const existing = customPresets.findIndex((p) => p.id === preset.id);
    if (existing >= 0) customPresets[existing] = preset;
    else customPresets.push(preset);
    await persistPresets();
    return preset;
  }

  async function deleteCustomPreset(id) {
    await init();
    const current = (await listPresets()).filter((p) => !p.hidden);
    if (current.length <= 1) {
      const error = new Error('至少保留一个可用模式');
      error.status = 400;
      throw error;
    }
    if (isBuiltinPresetId(id)) {
      if (!hiddenBuiltins.includes(id)) hiddenBuiltins.push(id);
      delete builtinOverrides[id];
      await persistPresets();
      return { ok: true, hiddenBuiltin: true };
    }
    const before = customPresets.length;
    customPresets = customPresets.filter((p) => p.id !== id);
    if (customPresets.length === before) {
      const error = new Error('规则不存在');
      error.status = 404;
      throw error;
    }
    await persistPresets();
    return { ok: true };
  }

  async function restoreBuiltinPresets() {
    await init();
    hiddenBuiltins = [];
    builtinOverrides = {};
    await persistPresets();
    return listPresets();
  }

  const roomFile = (id) => join(roomsDir, `${id}.json`);

  async function saveRoom(room) {
    await init();
    if (!room?.id || !/^[a-zA-Z0-9_-]+$/.test(room.id)) throw new Error('无效的房间 id');
    await atomicWrite(roomFile(room.id), JSON.stringify(room, null, 2));
    return room;
  }

  async function loadRoom(id) {
    await init();
    if (!/^[a-zA-Z0-9_-]+$/.test(String(id))) return null;
    const room = await readJson(roomFile(id), null);
    return room && typeof room === 'object' ? room : null;
  }

  async function listRooms() {
    await init();
    let names = [];
    try { names = await readdir(roomsDir); } catch {}
    const rooms = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const room = await readJson(join(roomsDir, name), null);
      if (room?.id) rooms.push(room);
    }
    rooms.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return rooms;
  }

  async function saveExport(room, markdown) {
    await init();
    const file = join(exportsDir, `${room.id}.md`);
    await atomicWrite(file, markdown);
    return file;
  }

  /**
   * 服务启动时收尾上一次进程遗留的进行中房间。DSH 子进程不会被恢复，
   * 因此把“运行中”明确标成 interrupted，避免界面永远转圈。
   */
  async function recoverInterrupted() {
    await init();
    const active = new Set([
      'neutralizing', 'round1_running', 'summarizing', 'assigning',
      'round2_running', 'reviewing',
    ]);
    const rooms = await listRooms();
    let changed = 0;
    for (const room of rooms) {
      if (!active.has(room.status)) continue;
      room.status = 'interrupted';
      room.interruptedAt = Date.now();
      room.warnings = [...(room.warnings || []), '服务在讨论进行中重启，未完成的模型调用已中断；已完成的结果仍然保留。'];
      for (const key of ['round1', 'round2']) {
        const stage = room[key];
        if (!stage) continue;
        if (['running', 'assigning'].includes(stage.status)) stage.status = 'interrupted';
        for (const node of Object.values(stage.nodes || {})) {
          if (node.status === 'queued' || node.status === 'running') {
            node.status = 'error';
            node.error = node.error || '服务重启，调用中断';
            node.endedAt = node.endedAt || Date.now();
            if (node.startedAt) node.durationMs = node.endedAt - node.startedAt;
          }
        }
      }
      for (const key of ['summary', 'review']) {
        const obj = key === 'summary' ? room.round1?.summary : room.review;
        if (obj?.status === 'running') obj.status = 'interrupted';
      }
      await saveRoom(room);
      changed++;
    }
    return changed;
  }

  return {
    root,
    roomsDir,
    exportsDir,
    init,
    listPresets,
    getPreset,
    saveCustomPreset,
    deleteCustomPreset,
    restoreBuiltinPresets,
    listPersonas,
    savePersona,
    deletePersona,
    saveRoom,
    loadRoom,
    listRooms,
    saveExport,
    recoverInterrupted,
  };
}
