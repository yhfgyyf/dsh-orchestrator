import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('role settings use the models remote and save each route independently', async () => {
  let plugin, controls;
  const window = { __ModuleLoader__: { load({ factory }) { plugin = factory(() => ({})); } } };
  vm.runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { window });
  const provider = { id: 'demo', models: [{ id: 'test' }] };
  const groups = [provider, { id: 'dsh-orchestrator', models: [{ id: 'Orchestrator' }] }, { id: 'empty', models: [] }];
  const saved = {};
  plugin.apply({
    uiConversation: { events: { register() {} } },
    slots: {
      inject: (_, apply) => apply(),
      register(slot) { if (slot.name === 'plugins.bundle.config') controls = slot.inject(); },
    },
    configForms: { get: () => ({ set(role, route) { saved[role] = route; return true; } }) },
    remote: { models: { catalog: async () => ({ ok: true, value: { groups } }) } },
  });
  assert.deepEqual(await controls.loadGroups(), [provider]);
  groups.shift();
  await assert.rejects(controls.loadGroups(), /没有可用的模型/);
  groups.push(provider);
  assert.deepEqual(await controls.loadGroups(), [provider]);
  assert.ok(plugin.inject.includes('remote.models'));
  for (const role of ['planner', 'executor', 'advisor']) {
    assert.ok(await controls.setRole(role, { provider: 'demo', model: role }));
  }
  assert.deepEqual(Object.values(saved).map(route => route.model), ['planner', 'executor', 'advisor']);
});
