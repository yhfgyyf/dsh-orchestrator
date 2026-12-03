import test from 'node:test';
import assert from 'node:assert/strict';
import { askAdvisor, model, newRun, provider, step } from '../workflow.js';

const kimi = { provider: 'kimi-coding', model: 'k3.1-pro' };
const deepseek = { provider: 'deepseek-official', model: 'deepseek-flash' };
const routes = { planner: kimi, executor: deepseek, advisor: kimi };
const opts = { model, provider, sessionId: 'test', messages: [{ role: 'user', content: [{ type: 'text', text: 'solve' }] }], tools: [{ name: 'read' }] };

function fixture(replies, config = routes) {
  const requests = [], trace = [], run = newRun(config);
  const llm = { async *stream(req) {
    requests.push(req);
    const [reason, text, extra] = replies.shift();
    const block = reason === 'tool-calls' ? { type: 'tool-call', name: 'read', id: 'c', arguments: '{}' } : { type: 'text', text };
    yield { type: 'block-start', index: 0, blockType: block.type };
    yield { type: 'block-end', index: 0, block };
    yield { type: 'usage', usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 } };
    yield { type: 'finish', reason: { kind: reason, ...extra }, replayState: { response: { model: req.model }, blocks: [{}] } };
  } };
  return { requests, trace,
    ask: (question, messages = opts.messages) => askAdvisor(llm, run, row => trace.push(row), { sessionId: opts.sessionId, messages, question, toolCallId: 'q' }),
    once: async (req = opts) => Array.fromAsync(step(llm, req, run, row => trace.push(row))) };
}
test('routine work completes immediately without an advisor call', async () => {
  const f = fixture([['stop','P'], ['stop','answer']]);
  const out = await f.once();
  assert.deepEqual(f.trace.filter(e => e.event === 'finish').map(e => e.role), ['planner','executor']);
  assert.equal(out.find(e => e.type === 'block-end').block.text, 'answer');
  assert.equal(out.at(-2).usage.totalTokens, 6);
  assert.equal(f.requests[0].tools, undefined);
  assert.deepEqual(f.requests[1].tools, opts.tools);
  assert.match(f.requests[1].messages.at(-1).content[0].text, /consult_advisor/);
});
test('repeat consultations see new evidence and use independent role effort; native tool replay survives', async () => {
  const f = fixture([['stop','P'], ['tool-calls',''], ['stop','advice 1'], ['stop','advice 2'], ['stop','done']],
    { planner:{...kimi,reasoningEffort:'low'}, executor:{...deepseek,reasoningEffort:'high'},advisor:{...kimi,reasoningEffort:'medium'} });
  const first = await f.once();
  assert.deepEqual(f.trace.find(e => e.reason === 'tool-calls').tools, [{ id: 'c', name: 'read' }]);
  const next = { ...opts, messages: [...opts.messages, { role:'assistant', source:{kind:'model',provider,model,replayState:first.at(-1).replayState},content:[first[1].block] },
    {role:'tool',toolCallId:'c',content:[{type:'text',text:'file data'}]}] };
  assert.equal(await f.ask('which approach?',next.messages),'advice 1');
  await f.ask('changed?', [...next.messages,{role:'tool',toolCallId:'d',content:[{type:'text',text:'second result'}]}]);
  const out = await f.once(next);
  assert.deepEqual(f.requests.map(r=>r.reasoningEffort), ['low','high','medium','medium','high']);
  assert.equal(out.at(-2).usage.totalTokens, 9);
  assert.equal(f.requests.at(-1).messages[1].source.replayState.response.model,deepseek.model);
  assert.match(f.requests[2].messages[0].content[0].text,/file data/);
  assert.match(f.requests[3].messages[0].content[0].text,/second result/);
  assert.equal(f.requests[2].tools,undefined);
  assert.deepEqual(f.trace.filter(e=>e.event==='start').map(e=>e.phase),['plan','execute','consult','consult','execute']);
});
test('advisor errors remain tool errors; executor can complete with its own evidence',async()=>{
  const f=fixture([['stop','P'],['tool-calls',''],['error','',{failure:{code:'RATE_LIMIT',message:'limited'}}],['stop','done']]);
  await f.once();
  await assert.rejects(f.ask('check'),/limited/);
  const output=await f.once();
  assert.equal(output.at(-1).reason.kind,'stop');
  assert.equal(f.trace.find(row=>row.role==='advisor'&&row.event==='finish').failureCode,'RATE_LIMIT');
});
test('a deferred advisor is addressed through the declared invocation transport', async () => {
  const f = fixture([['stop','P'],['stop','done']]);
  await f.once({ ...opts, tools: [{ name:'invoke_tool' }] });
  assert.match(f.requests[1].messages.at(-1).content[0].text, /invoke_tool with \{"name":"consult_advisor"/);
});
test('cancellation stops before dispatch; roles cannot route back to Orchestrator', async () => {
  const f = fixture([]);
  await assert.rejects(f.once({ ...opts, signal: AbortSignal.abort() }), /abort/i);
  assert.equal(f.requests.length, 0);
  assert.throws(() => newRun({ ...routes, advisor:{provider,model} }), /concrete/);
});
