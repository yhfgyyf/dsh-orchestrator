import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const window = { __ModuleLoader__: { load({ factory }) { factory(() => ({})); } } };
vm.runInNewContext(source.replace('  function RunTrace(', '  window.trace = { enrichCalls, groupCalls }; function RunTrace('), { window });
const { enrichCalls, groupCalls } = window.trace;
const row = callId => ({ role: 'executor', runId: 'a', callId, reason: 'tool-calls', event: 'finish' });
const event = (type, data) => ({ event: { type, data } });
const progress = data => event('plugin:dsh-orchestrator/progress', data);

test('legacy calls link to native results and nested failures with a bounded result preview', () => {
  const calls = [row('1'), row('2')];
  const entries = [progress(calls[0]), event('tool/call', { callId: 'x', name: 'run_code',
    arguments: JSON.stringify({ description: 'Check totals', code: 'private' }) }),
    event('tool/ptc-dispatch', { rootCallId: 'x', name: 'bash', isError: true }),
    event('tool/result', { message: { toolCallId: 'x', content: [{ type: 'text', text: 'x'.repeat(410) + 'private' }], isError: false } }),
    progress(calls[1]), event('step/end', {}), event('tool/call', { callId: 'other' })];
  const result = enrichCalls(calls, entries);
  assert.equal(result[0].tools[0].description, 'Check totals');
  assert.equal(result[0].tools[0].errors, 1);
  assert.equal(result[0].tools[0].preview, 'x'.repeat(400) + '…');
  assert.equal(result[0].tools[0].status, '已返回');
  assert.equal(result[1].tools, undefined);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.equal(calls[0].tools, undefined);
});
test('only adjacent executor tool requests collapse, preserving advisor and final reply', () => {
  const groups = groupCalls([row('1'), row('2'), {role:'advisor'}, row('3'), {...row('4'),reason:'stop'}]);
  assert.equal(groups.map(g => g.length).join(','), '2,1,1,1');
});
