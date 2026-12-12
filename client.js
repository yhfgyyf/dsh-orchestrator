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

  function toolSummary(tool) {
    const nested = Array.from(tool.nested || [], ([name, count]) => count > 1 ? name + ' × ' + count : name);
    return [tool.name, nested.join('、'), tool.errors && tool.errors + ' 次子调用报错', tool.status, tool.description].filter(Boolean).join(' · ');
  }

  function describe(row) {
    const status = row.event === 'start' ? '进行中' : row.event === 'interrupted' || row.reason === 'aborted' ? '已中断'
      : row.reason === 'tool-calls' ? (row.tools?.map(toolSummary).join('；') || '工具请求') : row.reason === 'stop' ? '完成' : (row.failureCode || row.reason || '结束');
    const action = row.role === 'executor' && row.handoff === 'advisor' ? '继续执行' : roleCopy[row.role][1];
    return [roleCopy[row.role][0] + ' ' + action, row.model, row.reasoningEffort, status].filter(Boolean).join(' · ');
  }

  function details(row) {
    const body = row.text ?? (row.role === 'planner' ? row.plan : row.role === 'advisor' ? row.advice : undefined);
    return [...(row.tools || []).map(t => [toolSummary(t), t.preview].filter(Boolean).join('\n')), row.question && '咨询问题 · ' + row.question, body,
      [row.provider && row.provider + ' / ' + row.model, row.reasoningEffort,
        Number.isFinite(row.elapsedMs) && (row.elapsedMs / 1000).toFixed(1) + ' s',
        row.usage?.totalTokens && '总计 ' + row.usage.totalTokens + ' tokens',
        Number.isFinite(row.usage?.outputTokens) && '输出 ' + row.usage.outputTokens + ' tokens'].filter(Boolean).join(' · '), row.callId && 'Call ID · ' + row.callId,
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
        if (target === 'chat' && row.role === 'executor' && !row.handoff && row.reason === 'tool-calls') return null;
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

  function RoleActivity({ node, inspectCall }) {
    const row = node.data;
    const [open, setOpen] = React.useState(false);
    const body = details(row);
    return h('div', { 'data-orchestrator-role': row.role, 'data-call-id': row.callId, 'data-event': row.event },
      h(DisclosureRow, { title: describe(row), open, running: row.event === 'start', expandable: !!body,
        expandOnRowClick: true, onToggle: () => setOpen(!open), icon: h(roleCopy[row.role][2], { size: 14 }) },
      open && h('div', { style: { padding: '4px 0 8px 22px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
        fontSize: 'var(--dsh-content-font-size-secondary, 13px)', color: 'var(--dsw-alias-label-secondary)' } }, body,
        inspectCall && row.tools?.map(t => t.id && h('div', { key: t.id },
          h(Button, { size: 'small', onClick: () => inspectCall(t.id) }, '查看 ' + t.name + ' 调用详情'))))));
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

  // Previous plugin versions stored only the finish reason. Link native events
  // within the same step, then follow tool IDs for parallel results and subcalls.
  function enrichCalls(calls, entries) {
    const ids = new Set(calls.map(c => c.callId).filter(Boolean));
    const byCall = new Map(), tools = new Map();
    let current;
    for (const { event: { type, data } } of entries) {
      if (type === recordType && data.role === 'executor') {
        current = data.runId === calls[0].runId && ids.has(data.callId) && data.reason === 'tool-calls' ? data.callId : undefined;
      } else if (type === 'step/end' || type === 'step/start' || type === 'turn/end' || type === 'turn/start') current = undefined;
      else if (current && type === 'tool/call') {
        let args;
        try { args = typeof data.arguments === 'string' ? JSON.parse(data.arguments) : data.arguments; } catch { /* incomplete arguments */ }
        const description = typeof args?.description === 'string' ? args.description.trim().slice(0, 160) : '';
        const tool = { id: data.callId, name: data.name, description, nested: new Map(), errors: 0 };
        if (!byCall.has(current)) byCall.set(current, []);
        byCall.get(current).push(tool);
        tools.set(tool.id, tool);
      } else if (type === 'tool/ptc-dispatch') {
        const tool = tools.get(data.rootCallId);
        if (!tool) continue;
        tool.nested.set(data.name, (tool.nested.get(data.name) || 0) + 1);
        if (data.isError) tool.errors++;
      } else if (type === 'tool/result') {
        const tool = tools.get(data.message.toolCallId);
        if (tool) {
          tool.status = data.message.isError ? '工具报错' : '已返回';
          const text = data.message.content?.find?.(part => part.type === 'text')?.text;
          if (text) tool.preview = text.length > 400 ? text.slice(0, 400) + '…' : text;
        }
      }
    }
    return calls.map(c => byCall.has(c.callId) ? { ...c, tools: byCall.get(c.callId) } : c);
  }

  function groupCalls(calls) {
    const groups = [];
    const request = c => c?.role === 'executor' && c.reason === 'tool-calls';
    for (const call of calls) {
      const prev = groups.at(-1);
      if (request(call) && request(prev?.[0]) && prev[0].model === call.model && prev[0].reasoningEffort === call.reasoningEffort) prev.push(call);
      else groups.push([call]);
    }
    return groups;
  }

  function CallGroup({ calls, inspectCall }) {
    const [open, setOpen] = React.useState(false);
    const first = calls[0];
    const items = () => calls.map((call, i) => h(RoleActivity, { key: call.callId || i, node: { data: call }, inspectCall }));
    if (calls.length === 1) return items();
    const errors = calls.flatMap(c => c.tools || []).reduce((n, t) => n + (t.errors || 0) + Number(t.status === '工具报错'), 0);
    return h(DisclosureRow, { title: ['Executor 执行', first.model, first.reasoningEffort, calls.length + ' 次工具请求',
      errors && errors + ' 次报错'].filter(Boolean).join(' · '), open, expandable: true, expandOnRowClick: true,
      icon: h(IconPlayOutlineRegular, { size: 14 }), onToggle: () => setOpen(!open) },
    open && h('div', { style: { paddingInlineStart: 22 } }, items()));
  }

  function TraceCalls({ calls, closed, source, inspectCall }) {
    const subscribe = React.useCallback(fn => source?.subscribe(() => {
      const change = source.getSnapshot().change;
      if (change?.kind !== 'append' || change.entries.some(e => e.event.type.startsWith('tool/'))) fn();
    }) || (() => {}), [source]);
    const snapshot = React.useSyncExternalStore(subscribe, () => source?.getSnapshot());
    const rows = React.useMemo(() => enrichCalls(calls, snapshot?.entries || []), [calls, snapshot]);
    return h('div', { style: { paddingInlineStart: 22 } }, groupCalls(rows).map((group, i) =>
      h(CallGroup, { key: group[0].callId || i, inspectCall,
        calls: group.map(c => closed && c.event === 'start' ? { ...c, event: 'interrupted' } : c) })));
  }

  function RunTrace({ node, getSource, inspectCall }) {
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
      }, open && h(TraceCalls, { calls, closed, source: getSource(), inspectCall })));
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
    inject: ['sessions', 'slots', 'configForms', 'remote', 'remote.models', 'uiConversation'],
    apply(ctx) {
      for (const target of ['chat', 'trajectory']) ctx.uiConversation.events.register(roleDefinition(target));
      ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
        name: 'conversation.chat.node', key: 'orchestrator-role-chat',
      }, RoleActivity));
      ctx.uiConversation.events.register(runDefinition);
      ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
        name: 'conversation.chat.node', key: 'orchestrator-run',
        inject: sessionId => ({ getSource: () => ctx.sessions.binding(sessionId)?.eventSource }),
      }, RunTrace));
      const settings = ctx.configForms.get('orchestrator');
      const controls = {
        hooks: { roleSettings: settings },
        async loadGroups() {
          const result = await ctx.remote.models.catalog();
          if (!result.ok) throw new Error(result.error.message);
          const groups = result.value.groups.filter(group => group.id !== 'dsh-orchestrator' && group.models.length);
          if (!groups.length) throw new Error('没有可用的模型。请先在「设置 → 模型」中配置模型，再重试。');
          return groups;
        },
        setRole: (role, route) => settings.set(role, route),
      };
      ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
        name: 'plugins.bundle.config', key: 'dsh-orchestrator', inject: () => controls,
      }, RoleSettings));
    },
  };
} });
