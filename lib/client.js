window.__ModuleLoader__.load({id:`dsh-doclib-plugin`,factory:require=>{
  var module = { exports: {} }; var exports = module.exports;
  var React = require('react');
  var h = React.createElement;
  var PANEL_ID = 'dsh-doclib';

  /* 左侧栏入口图标（和「插件 / 自动化任务」同一排） */
  function DocLibPanelIcon(props) {
    var size = (props && props.size) || 16;
    var P = null;
    try { P = require('@deepseek-ai/dsh-client-ui-primitives/client'); } catch (e) {}
    var Icon = P && (P.IconDeliverDocRegular || P.IconArchiveOutlineRegular || P.IconListPenOutlineRegular);
    if (Icon) return h(Icon, { size: size });
    return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
      h('path', { d: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z' }),
      h('path', { d: 'M14 3v5h5' }),
      h('path', { d: 'M9 13h6M9 17h6' })
    );
  }

  /* 主区域页面：选中左侧栏「文档库」时替换会话区显示，里面托管文档库 UI（iframe） */
  function DocLibPanel(props) {
    var back = props && props.backToChat;
    var frameRef = React.useRef(null);
    React.useEffect(function () {
      function onMsg(e) {
        if (!e || !e.data || e.data.type !== 'doclib:close') return;
        // 只接受本面板内 iframe 发来的关闭请求
        if (!frameRef.current || !e.source || e.source !== frameRef.current.contentWindow) return;
        try { if (typeof back === 'function') back(); } catch (err) {}
      }
      window.addEventListener('message', onMsg);
      return function () { window.removeEventListener('message', onMsg); };
    }, [back]);
    return h('div', { style: { width: '100%', height: '100%', minWidth: 0, minHeight: 0, overflow: 'hidden', background: '#FFFFFF' } },
      h('iframe', {
        ref: frameRef,
        src: '/doclib/ui?embed=1',
        title: '文档库',
        sandbox: 'allow-scripts allow-same-origin allow-downloads allow-modals allow-popups allow-popups-to-escape-sandbox',
        referrerPolicy: 'no-referrer',
        style: { width: '100%', height: '100%', border: 0, display: 'block' },
        allow: 'clipboard-read; clipboard-write'
      })
    );
  }

  function apply(ctx) {
    // 1) 全局面板：注册到 main 插槽（key 唯一），由 layout.selectPanel 切换
    ctx.slots.inject('main', function () {
      return ctx.slots.register({
        name: 'main', key: PANEL_ID,
        inject: function () {
          return { backToChat: function () { try { ctx.layout.selectPanel(null); } catch (e) {} } };
        },
      }, DocLibPanel);
    });
    // 2) 左侧栏入口：排在「插件(0) / 自动化任务(10)」之后，位于「更多」按钮上方
    ctx.slots.inject('sidebar.panellist', function () {
      return ctx.slots.register({
        name: 'sidebar.panellist', id: PANEL_ID, order: 20,
        label: function () { return '文档库'; },
      }, DocLibPanelIcon);
    });
  }

  exports.apply = apply;
  exports.inject = ['slots', 'layout'];
  return module.exports;
}});
