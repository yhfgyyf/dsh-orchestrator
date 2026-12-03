window.__ModuleLoader__.load({ id: 'dsh-orchestrator', factory(require) {
  const React = require('react');
  const { Button, Menu, DisclosureRow, IconPlanOutlineRegular, IconPlayOutlineRegular, IconUsersOutlineRegular, IconChevronDownOutlineRegular } = require('@deepseek-ai/dsh-client-ui-primitives');
  const h = React.createElement;
  const roles = ['Planner', 'Executor', 'Advisor'];
  const routeId = (provider, model) => JSON.stringify([provider, model]);

  const recordType = 'plugin:dsh-orchestrator/progress';
  const roleCopy = {
    planner: ['Planner', '规划', IconPlanOutlineRegular], executor: ['Executor', '执行', IconPlayOutlineRegular],
    advisor: ['Advisor', '咨询', IconUsersOutlineRegular],
  };

  function describe(row) {
    const status = row.event === 'start' ? '进行中' : row.event === 'interrupted' || row.reason === 'aborted' ? '已中断'
      : row.reason === 'tool-calls' ? '请求工具' : row.reason === 'stop' ? '完成' : (row.failureCode || row.reason || '结束');
    const action = row.role === 'executor' && row.handoff === 'advisor' ? '继续执行' : roleCopy[row.role][1];
    return [roleCopy[row.role][0] + ' ' + action, row.model, row.reasoningEffort, status].filter(Boolean).join(' · ');
  }

  function details(row) {
    const body = row.text ?? (row.role === 'planner' ? row.plan : row.role === 'advisor' ? row.advice : undefined);
    return [row.question && '咨询问题 · ' + row.question, body,
      [row.provider && row.provider + ' / ' + row.model, row.reasoningEffort,
        Number.isFinite(row.elapsedMs) && (row.elapsedMs / 1000).toFixed(1) + ' s',
        row.usage?.totalTokens && row.usage.totalTokens + ' tokens'].filter(Boolean).join(' · '), row.callId && 'Call ID · ' + row.callId,
    ].filter(Boolean).join('\n\n');
  }

  function roleDefinition(target) {
    const kind = 'orchestrator-role-' + target;
    return {
      kind, target,
      match: { [recordType]: e => {
        const row = e.data;
        if (!roleCopy[row?.role] || !row.model) return null;
        // Version 0.1.3 records lack call IDs. Each completed historical call remains inspectable.
        if (!row.callId && row.event === 'start') return null;
        return { id: row.callId || String(e.seq), role: 'start' };
      } },
      start: (_, match) => match.event.data,
      update: (_, match) => match.event.data,
      buildViewNode(ctx) {
        if (!ctx.start) return null;
        const { location, event } = ctx.start;
        const closed = location.turn?.end && ctx.state.event === 'start';
        const row = closed ? { ...ctx.state, event: 'interrupted' } : ctx.state;
        const base = { key: ctx.key, kind, id: ctx.id, target, anchorSeq: event.seq, location };
        if (target === 'chat') return { ...base, visibility: 'visible', data: row };
        const title = describe(row);
        return { ...base, data: { kind: 'node', node: {
          kind: 'context', seq: event.seq, time: event.time, producer: 'dsh-orchestrator', form: 'notice',
          source: { kind: 'plugin', plugin: 'dsh-orchestrator', form: 'notice', summary: title },
          content: [{ type: 'text', text: [title, details(row)].filter(Boolean).join('\n\n') }],
        } } };
      },
    };
  }

  function RoleActivity({ node }) {
    const row = node.data;
    const [open, setOpen] = React.useState(false);
    const body = details(row);
    return h('div', { 'data-orchestrator-role': row.role, 'data-call-id': row.callId, 'data-event': row.event },
      h(DisclosureRow, { title: describe(row), open, running: row.event === 'start', expandable: !!body,
        expandOnRowClick: true, onToggle: () => setOpen(!open), icon: h(roleCopy[row.role][2], { size: 14 }) },
      open && h('div', { style: { padding: '4px 0 8px 22px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
        fontSize: 'var(--dsh-content-font-size-secondary, 13px)', color: 'var(--dsw-alias-label-secondary)' } }, body)));
  }

  const runDefinition = {
    kind: 'orchestrator-run', target: 'chat',
    match: { [recordType]: e => {
      const d = e.data;
      if (!d?.runId || !roleCopy[d.role] || (!d.callId && d.event === 'start')) return null;
      return { id: d.runId, role: 'start' };
    } },
    start: (_, m) => new Map([[m.event.data.callId || m.event.seq, m.event.data]]),
    update: (ctx, m) => new Map(ctx.state).set(m.event.data.callId || m.event.seq, m.event.data),
    buildViewNode(ctx) {
      if (!ctx.start) return null;
      const { event, location } = ctx.start;
      return { key: ctx.key, kind: ctx.kind, id: ctx.id, target: 'chat', anchorSeq: event.seq, location,
        groupTree: 'turn', visibility: 'visible', data: { calls: [...ctx.state.values()], closed: !!location.turn?.end } };
    },
  };

  function RunTrace({ node }) {
    const [open, setOpen] = React.useState(false);
    const { calls, closed } = node.data;
    const last = calls[calls.length - 1];
    const path = calls.filter((c, i) => i === 0 || c.role !== calls[i - 1].role).map(c => roleCopy[c.role][0]);
    const summary = path.length > 6 ? [...path.slice(0, 2), '…', ...path.slice(-3)] : path;
    return h('div', { 'data-orchestrator-trace': node.id },
      h(DisclosureRow, { title: '角色轨迹', icon: h(IconPlanOutlineRegular, { size: 14 }),
        open, expandable: true, expandOnRowClick: true, onToggle: () => setOpen(!open),
        running: !closed && last.event === 'start', keepContentWhenOpen: true,
        collapsedContent: h('span', { style: { marginInlineStart: 6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, summary.join(' → ')),
      }, open && h('div', { style: { paddingInlineStart: 22 } }, calls.map((call, i) =>
        h(RoleActivity, { key: call.callId || i, node: { data: closed && call.event === 'start' ? { ...call, event: 'interrupted' } : call } })))));
  }

  function EffortMenu({ role, route, selected, disabled, onSelect }) {
    const [open, setOpen] = React.useState(false);
    const efforts = selected?.reasoning?.efforts || [];
    const level = efforts.find(e => e.id === route?.reasoningEffort);
    const value = !selected ? '推理强度' : !efforts.length ? '模型默认' : level?.name || '模型默认';
    return h(Menu, {
      open, onClose: () => setOpen(false), portal: true, align: 'end',
      items: [{ id: '', label: '模型默认' }, ...efforts.map(e => ({ id: e.id, label: e.name }))],
      selectedId: level?.id || '', onSelect(id) {
        setOpen(false);
        onSelect({ provider: route.provider, model: route.model, ...(id && { reasoningEffort: id }) });
      },
      anchor: h(Button, { variant: 'ghost', size: 'sm', disabled: disabled || !efforts.length,
        title: efforts.length ? '推理强度' : '此模型由提供方决定推理强度', 'aria-label': role + ' 推理强度，' + value,
        'aria-haspopup': 'menu', 'aria-expanded': open, onClick: () => setOpen(!open) },
        value, efforts.length > 0 && h(IconChevronDownOutlineRegular, { size: 14 })),
    });
  }

  function RoleRow({ role, route, groups, disabled, onSelect }) {
    const [open, setOpen] = React.useState(false);
    const [query, setQuery] = React.useState('');
    const selected = groups.find(group => group.id === route?.provider)?.models.find(m => m.id === route.model);
    const value = selected?.name || route?.model || '选择模型';
    const search = query.trim().toLowerCase();
    const items = groups.flatMap(group => {
      const models = group.models.filter(m => [group.name, group.id, m.name, m.id]
        .some(text => text?.toLowerCase().includes(search)));
      if (!models.length) return [];
      return [
        { type: 'label', id: group.id, text: group.name || group.id },
        ...models.map(m => ({ id: routeId(group.id, m.id), label: m.name || m.id })),
      ];
    });
    function close() { setOpen(false); setQuery(''); }
    return h('div', { style: {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, minHeight: 44,
      fontSize: 13, lineHeight: '20px', color: 'var(--dsw-alias-label-secondary)',
    } },
    h('span', { style: { flex: 1 } }, role),
    h(Menu, {
      open, onClose: close, portal: true, align: 'end', maxVisibleRows: 8, items,
      selectedId: route && routeId(route.provider, route.model),
      search: { value: query, onChange: setQuery, label: '搜索模型', emptyMessage: '没有匹配的模型' },
      onSelect(id) {
        close();
        const [provider, model] = JSON.parse(id);
        if (provider !== route?.provider || model !== route?.model) onSelect({ provider, model });
      },
      anchor: h(Button, {
        variant: 'ghost', size: 'sm', disabled, title: route && (route.provider + ' / ' + route.model),
        'aria-label': role + ' 模型，' + value, 'aria-haspopup': 'menu', 'aria-expanded': open,
        onClick: () => open ? close() : setOpen(true),
      }, value, h(IconChevronDownOutlineRegular, { size: 14 })),
    }),
    h(EffortMenu, { role, route, selected, disabled, onSelect }));
  }

  function RoleSettings({ useRoleSettings, loadGroups, setRole }) {
    const settings = useRoleSettings(state => state);
    const [groups, setGroups] = React.useState([]);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');
    const [reload, setReload] = React.useState(0);
    React.useEffect(() => {
      let active = true;
      loadGroups().then(next => { if (active) setGroups(next); })
        .catch(e => { if (active) setError(e.message); });
      return () => { active = false; };
    }, [loadGroups, reload]);
    async function save(role, route) {
      setBusy(true);
      setError('');
      try {
        if (!await setRole(role, route)) throw new Error('未能保存角色模型，请重新选择。');
      } catch (e) { setError(e.message); }
      finally { setBusy(false); }
    }
    return h('div', { 'aria-label': '角色模型' },
      h('h4', { style: { margin: '0 0 8px', fontSize: 14, lineHeight: '20px', fontWeight: 500 } }, '角色模型'),
      h('div', { style: { display: 'flex', justifyContent: 'flex-end', fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' } }, '推理强度'),
      ...roles.map(role => {
        const field = role.toLowerCase();
        return h(RoleRow, {
          key: field, role, route: settings.value?.[field], groups,
          disabled: busy || settings.status !== 'ready' || !settings.writable || !groups.length,
          onSelect: route => save(field, route),
        });
      }),
      error && h('div', { role: 'alert' }, error, !groups.length && h(Button, {
        variant: 'ghost', size: 'sm', onClick: () => { setError(''); setReload(n => n + 1); },
      }, '重试')));
  }

  return {
    inject: ['slots', 'configForms', 'remote', 'remote.session', 'uiConversation'],
    apply(ctx) {
      for (const target of ['chat', 'trajectory']) ctx.uiConversation.events.register(roleDefinition(target));
      ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
        name: 'conversation.chat.node', key: 'orchestrator-role-chat',
      }, RoleActivity));
      ctx.uiConversation.events.register(runDefinition);
      ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
        name: 'conversation.chat.node', key: 'orchestrator-run',
      }, RunTrace));
      const settings = ctx.configForms.get('orchestrator');
      const controls = {
        hooks: { roleSettings: settings },
        async loadGroups() {
          const result = await ctx.remote.session.modelCatalog();
          if (!result.ok) throw new Error(result.error.message);
          return result.value.groups.filter(group => group.id !== 'dsh-orchestrator' && group.models.length);
        },
        setRole: (role, route) => settings.set(role, route),
      };
      ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
        name: 'plugins.bundle.config', key: 'dsh-orchestrator', inject: () => controls,
      }, RoleSettings));
    },
  };
} });
