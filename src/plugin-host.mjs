/**
 * DSH Web 插件宿主半片（Host entry）。
 *
 * 将「思想圆桌」挂载到 DSH Web 服务的 /roundtable/ 前缀下：
 *  - 复用 DSH 当前登录态与模型选择器；
 *  - 默认将用户数据存放在 ~/.dsh/roundtable/（独立于 node_modules，插件升级不丢数据）。
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../server.mjs';
import { createStore } from './store.mjs';

export const name = 'dsh-council-room';
export const inject = ['webServer'];

export function apply(ctx, config = {}) {
  const prefix = String(config.mountPrefix || '/roundtable').replace(/\/+$/, '') || '/roundtable';
  const dshHome = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'));
  const dataDir = resolve(
    config.dataDir || process.env.ROUNDTABLE_DATA_DIR || process.env.COUNCIL_DATA_DIR || join(dshHome, 'roundtable'),
  );
  const store = createStore({ dataDir });
  const appPromise = createApp({ ctx, store });

  ctx.effect(() => {
    const disposeRoute = ctx.webServer.register({
      kind: 'prefix',
      path: prefix,
      handler: async (req, res) => {
        try {
          const app = await appPromise;
          await app.handleRequest(req, res, prefix);
        } catch (err) {
          if (!res.headersSent) {
            res.statusCode = Number(err?.status) || 500;
            res.setHeader('content-type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: String(err?.message || err) }));
          } else {
            try { res.end(); } catch {}
          }
        }
      },
    });
    return () => {
      try { disposeRoute?.(); } catch {}
      appPromise.then((app) => app.close()).catch(() => {});
    };
  }, 'dsh-council-room: /roundtable routes');
}
