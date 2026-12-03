import { randomUUID } from 'node:crypto';

export const provider = 'dsh-orchestrator';
export const model = 'Orchestrator';
export const roles = ['planner', 'executor', 'advisor'];
export const advisorTool = 'consult_advisor';

export function checkRoute(role, route) {
  if (!route?.provider?.trim() || !route.model?.trim() || route.provider === provider)
    throw new Error(`Orchestrator: select a concrete DSH model for ${role}.`);
  return { provider: route.provider, model: route.model,
    ...(route.reasoningEffort && { reasoningEffort: route.reasoningEffort }) };
}

const input = text => ({ role: 'user', content: [{ type: 'text', text }] });
const instructions = {
  planner: 'Act as the read-only planner. Return a short actionable plan for the current user request and identify the evidence needed to verify it. For a self-contained problem, take the supplied inputs as given. Seek external evidence only when the user’s task needs it. The configured advisor is already available to the executor as consult_advisor. Use the user’s language. No tool calls.',
  advisor: 'Act as an independent read-only advisor to the executor. Respond to its current decision using the conversation, tool results and plan as evidence. Give concise, actionable guidance in the user’s language. Identify uncertainty and how to resolve it. The executor owns actions and the final answer. No tool calls.',
};

// Forward the effective conversation and tool results across providers without private reasoning or provider replay tokens.
function transcript(messages) {
  return messages.filter(m => m.role !== 'system').map(m => {
    const content = m.content.flatMap(b => {
      if (b.type === 'text') return [b.text];
      if (b.type === 'tool-call') return [`${b.name} [${b.id}] ${b.arguments}`];
      if (b.type === 'image' || b.type === 'file') return [`[${b.type}: ${b.attachment?.name || 'attachment'}]`];
      return [];
    }).join('\n');
    return content && (m.role + (m.toolCallId ? ' [' + m.toolCallId + ']' : '') + ': ' + content);
  }).filter(Boolean).join('\n\n');
}

function restoreMessages(messages, route) {
  return messages.map(m => {
    const saved = m.source?.replayState?.response;
    if (m.role !== 'assistant' || saved?.kind !== provider || m.source.provider !== provider ||
        saved.provider !== route.provider || saved.model !== route.model) return m;
    const replayState = { response: saved.native, ...(m.source.replayState.blocks && { blocks: m.source.replayState.blocks }) };
    return { ...m, source: { kind: 'model', provider: route.provider, model: route.model, replayState } };
  });
}

function wrapFinish(chunk, route) {
  if (!chunk.replayState) return chunk;
  return { ...chunk, replayState: { ...chunk.replayState, response: {
    kind: provider, provider: route.provider, model: route.model, native: chunk.replayState.response,
  } } };
}

function totalUsage(usages) {
  if (!usages.length) return null;
  const sum = {};
  for (const usage of usages) for (const [key, count] of Object.entries(usage)) {
    if (Number.isFinite(count)) sum[key] = (sum[key] ?? 0) + count;
  }
  if (!usages.every(u => Number.isFinite(u.totalTokens))) delete sum.totalTokens;
  return { type: 'usage', usage: sum };
}

export function newRun(routes) {
  return { runId: randomUUID(), routes: Object.fromEntries(roles.map(role => [role, checkRoute(role, routes[role])])),
    pendingUsage: [], executorCalls: 0, consulted: false };
}

async function* call(llm, run, write, role, request, result, detail = {}) {
  const route = run.routes[role];
  const meta = { sessionId: request.sessionId, runId: run.runId, callId: randomUUID(), role,
    phase: { planner: 'plan', executor: 'execute', advisor: 'consult' }[role], ...route, ...detail };
  const start = Date.now();
  let ended = false;
  request.signal?.throwIfAborted();
  write({ ...meta, event: 'start' });
  try {
    const text = [], tools = [];
    for await (const chunk of llm.stream({ ...request, ...route })) {
      request.signal?.throwIfAborted();
      if (chunk.type === 'usage') { result.usage = chunk.usage; continue; }
      if (chunk.type === 'block-end' && chunk.block.type === 'text' && role !== 'executor') text.push(chunk.block.text);
      if (role === 'executor' && chunk.type === 'block-end' && chunk.block.type === 'tool-call') {
        const { id, name } = chunk.block;
        // Keep raw arguments and tool results in the native session only.
        tools.push({ id, name });
      }
      if (chunk.type === 'finish') {
        result.finish = chunk;
        result.text = text.join('\n').trim();
        const native = chunk.replayState?.response;
        write({ ...meta, event: 'finish', reason: chunk.reason.kind, elapsedMs: Date.now() - start,
          usage: result.usage, adapterModel: native?.responseModel ?? native?.model,
          responseId: native?.responseId, failureCode: chunk.reason.failure?.code,
          ...(tools.length && { tools }), ...(result.text && { text: result.text }) });
        ended = true;
        return;
      }
      yield chunk;
    }
    throw new Error('Provider stream ended without a finish chunk.');
  } finally {
    if (!ended) write({ ...meta, event: 'interrupted', elapsedMs: Date.now() - start });
  }
}

async function consult(llm, run, write, role, request, detail) {
  const result = {};
  for await (const _ of call(llm, run, write, role, request, result, detail)) { /* collect complete advice */ }
  if (result.usage) run.pendingUsage.push(result.usage);
  if (result.finish.reason.kind !== 'stop' || !result.text) {
    const reason = result.finish.reason;
    const error = new Error(`Orchestrator ${role}: ${reason.failure?.message ?? reason.kind}.`);
    error.reason = reason;
    throw error;
  }
  return result.text;
}

export async function askAdvisor(llm, run, write, { sessionId, signal, messages, question, toolCallId, evidence }) {
  signal?.throwIfAborted();
  run.consulted = true;
  const context = [transcript(messages), 'Planner:\n' + run.plan, evidence,
    'Executor consultation:\n' + (question || 'Assess the current decision and recommend the next step.')].filter(Boolean).join('\n\n');
  return consult(llm, run, write, 'advisor', { sessionId, signal, system: instructions.advisor, messages: [input(context)] },
    { question, toolCallId });
}

export async function* step(llm, opts, run, write) {
  const { sessionId, signal } = opts;
  try {
    if (!run.plan) run.plan = await consult(llm, run, write, 'planner',
      { sessionId, signal, system: instructions.planner, messages: [input(transcript(opts.messages))] });
    const visible = new Set(opts.tools?.map(tool => tool.name));
    let consultPath = 'Use consult_advisor through the tool interface supplied by the session.';
    if (visible.has(advisorTool)) consultPath = 'Call consult_advisor directly with the question argument.';
    else if (visible.has('invoke_tool')) consultPath = 'Call invoke_tool with {"name":"consult_advisor","arguments":{"question":"your decision or uncertainty"}}.';
    else if (visible.has('run_code')) consultPath = 'Use the session’s run_code SDK to call tools.consult_advisor({question:"your decision or uncertainty"}). If its declaration is deferred, describe_tools for the exact name consult_advisor supplies the SDK signature.';
    const guidance = 'Planner (advisory):\n' + run.plan +
      '\n\nYou own the task. Consult the independent consult_advisor tool when a second opinion would materially help: before committing to a consequential choice, when a failure recurs, or to check an uncertain conclusion. You decide when and may consult again as evidence changes. For routine work proceed directly. The configured advisor is this tool. ' + consultPath +
      ' The original task determines scope. For a self-contained question, use the supplied facts directly. Evaluate advice against evidence and continue.';
    const messages = restoreMessages(opts.messages, run.routes.executor);
    const result = {};
    const handoff = run.consulted ? 'advisor' : run.executorCalls === 0 ? 'planner' : undefined;
    run.executorCalls++;
    run.consulted = false;
    yield* call(llm, run, write, 'executor', { ...opts, reasoningEffort: undefined,
      messages: [...messages, input(guidance)] }, result, { handoff });
    if (result.usage) run.pendingUsage.push(result.usage);
    const usage = totalUsage(run.pendingUsage.splice(0));
    if (usage) yield usage;
    yield wrapFinish(result.finish, run.routes.executor);
  } catch (error) {
    if (!error.reason?.failure) throw error;
    const usage = totalUsage(run.pendingUsage.splice(0));
    if (usage) yield usage;
    yield { type: 'finish', reason: { ...error.reason, failure: { ...error.reason.failure, message: error.message } } };
  }
}
