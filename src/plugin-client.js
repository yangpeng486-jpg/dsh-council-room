/**
 * DSH Web 插件浏览器半片（Client entry）。
 *
 * 在 DSH 侧边栏（sidebar.panellist）注册「思想圆桌」入口，并在主栏（main）打开
 * /roundtable/ 界面。遵循 DSH ModuleLoader 与 slot 契约，零构建依赖。
 */
window.__ModuleLoader__.load({
  id: 'dsh-council-room',
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    let React = null;
    try { React = require('react'); } catch {}

    const PANEL_ID = 'dsh-council-room';
    const NS = 'dsh-council-room';

    exports.inject = ['slots', 'locale', 'layout'];
    exports.apply = function apply(ctx) {
      if (!React || !ctx?.slots || !ctx?.locale || typeof ctx.effect !== 'function') {
        return;
      }
      const h = React.createElement;
      ctx.effect(
        () => ctx.locale.register(NS, {
          zh: { panel: '思想圆桌' },
          en: { panel: 'Roundtable' },
        }),
        'dsh-council-room: locale',
      );
      const t = typeof ctx.locale?.bind === 'function'
        ? ctx.locale.bind(NS)
        : () => '思想圆桌';

      function RoundtableIcon({ size } = {}) {
        const s = size ?? 18;
        return h('svg', {
          width: s,
          height: s,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.65,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        }, [
          h('circle', { key: 'ring', cx: 12, cy: 12, r: 8.5, strokeOpacity: 0.45, strokeDasharray: '2.5 2.5' }),
          h('path', { key: 'orbit1', d: 'M12 3.5C15.2 6.4 15.2 17.6 12 20.5' }),
          h('path', { key: 'orbit2', d: 'M4.7 16.2C8.6 15.1 17.6 9.9 19.3 7.8' }),
          h('path', { key: 'orbit3', d: 'M4.7 7.8C6.4 9.9 15.4 15.1 19.3 16.2' }),
          h('path', {
            key: 'spark',
            d: 'M12 9.1L12.95 11.05L14.9 12L12.95 12.95L12 14.9L11.05 12.95L9.1 12L11.05 11.05Z',
            fill: 'currentColor',
            stroke: 'none',
          }),
        ]);
      }

      function RoundtablePage() {
        return h('iframe', {
          src: '/roundtable/',
          title: '思想圆桌 · DSH 多 Agent 碰撞室',
          style: {
            width: '100%',
            height: '100%',
            border: '0',
            display: 'block',
            background: '#120f10',
          },
        });
      }

      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
        inject: () => ({}),
      }, RoundtablePage));

      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 35,
        locale: NS,
        label: () => t('panel') || '思想圆桌',
      }, RoundtableIcon));
    };

    return module.exports;
  },
});
