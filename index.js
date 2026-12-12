import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { z as wire } from 'zod';
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import z from '@deepseek-ai/schemastery';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import { advisorTool, askAdvisor, checkRoute, model, newRun, provider, roles, step } from './workflow.js';

const routeSchema = () => z.object({
  provider: z.string().min(1).required(),
  model: z.string().min(1).required(),
  reasoningEffort: z.string().min(1),
}).required().volatile();
export const Config = z.object(Object.fromEntries(roles.map(role => [role, routeSchema()])));
export const inject = ['llm', 'profileContext', 'sessions', 'sessionProjections', 'tools'];
export const name = 'dsh-orchestrator';
const info = { provider, id: model, name: model, description: 'Planner → Executor · on-demand Advisor' };

export async function apply(ctx, config) {
  const runs = new Map();
  const recordType = 'plugin:dsh-orchestrator/progress';
  const progress = wire.object({
    runId: wire.string(), role: wire.enum(roles), phase: wire.string(), model: wire.string(),
    event: wire.string(), reason: wire.string().optional(), plan: wire.string(), advice: wire.string(),
  });
  const stateSchema = progress.nullable();
  await ctx.sessionProjections.register({
    key: 'orchestratorProgress', stateVersion: 1, stateSchema, init: () => null,
    apply(state, event) {
      if (event.type === 'turn/start') return null;
      const record = pluginRecordOf(event);
      if (record?.type !== recordType) return state;
      const row = record.data;
      const parsed = progress.safeParse({ ...row,
        plan: row.plan ?? (row.role === 'planner' ? row.text : undefined) ?? state?.plan ?? '',
        advice: row.advice ?? (row.role === 'advisor' ? row.text : undefined) ?? state?.advice ?? '',
      });
      return parsed.success ? parsed.data : state;
    },
    wire: { view: state => state, viewSchema: stateSchema, summary: false },
  });
  const traceDir = join(ctx.profileContext.dir, 'orchestrator-traces');
  const readRoutes = () => Object.fromEntries(roles.map(role => [role, checkRoute(role, config[role].get())]));
  function trace(row) {
    mkdirSync(traceDir, { mode: 0o700, recursive: true });
    // The same serializable event and call ID feed the file, chat, and native trajectory.
    const line = JSON.stringify({ at: new Date().toISOString(), ...row });
    appendFileSync(join(traceDir, row.runId + '.jsonl'), line + '\n', { mode: 0o600 });
    const session = ctx.sessions.get(row.sessionId);
    if (session && runs.get(row.sessionId)?.runId === row.runId)
      appendPluginRecord(session, recordType, JSON.parse(line));
  }

  ctx.tools.register({
    name: advisorTool,
    description: 'Consult an independent read-only advisor about a strategic choice, recurring failure or uncertain result. It reads this conversation and tool evidence. Ask again when new evidence changes the decision.',
    parameters: { type: 'object', properties: { question: { type: 'string', description: 'The decision or uncertainty you want advice on.' } }, additionalProperties: false },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args, exec) {
      const session = exec.agent?.session;
      const run = session && runs.get(session.id);
      if (!run?.plan) throw new Error('Advisor requires an active Orchestrator turn.');
      const messages = session.deriveMessages();
      const visibleCalls = new Set(messages.flatMap(m => m.content.filter(b => b.type === 'tool-call').map(b => b.id)));
      const nested = session.snapshotEvents().filter(e => e.type === 'tool/ptc-dispatch' && visibleCalls.has(e.data.rootCallId));
      const evidence = nested.map(({ data }) => JSON.stringify({ tool: data.name, arguments: data.arguments,
        isError: data.isError, result: data.content.filter(b => b.type === 'text').map(b => b.text) })).join('\n');
      return askAdvisor(ctx.llm, run, trace, { sessionId: session.id, messages, signal: exec.signal,
        question: args?.question, toolCallId: exec.callId, evidence });
    },
  }, { when: ({ modelSelection }) => modelSelection.provider === provider && modelSelection.model === model });
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start' || event.type === 'turn/end') runs.delete(session.id);
  }, { global: true });
  ctx.on('session/disposed', session => runs.delete(session.id), { global: true });

  class Orchestrator extends LlmAdapter {
    providerInfo() { return { id: provider, name: 'Orchestrator' }; }
    async listModels() { return [info]; }
    async resolveModel(_provider, id, signal) {
      if (id !== model) throw new Error('Unknown Orchestrator model: ' + id);
      const route = checkRoute('executor', config.executor.get());
      const executor = await ctx.llm.resolveModelInfo(route.provider, route.model, signal);
      return { ...info, context: executor.context, inputModalities: executor.inputModalities };
    }
    async *stream(options) {
      if (options.purpose || !options.sessionId) {
        // Session titles, compactors and other background consumers need one underlying call.
        const route = checkRoute('executor', config.executor.get());
        yield* ctx.llm.stream({ ...options, reasoningEffort: undefined, ...route });
        return;
      }
      let run = options.sessionId && runs.get(options.sessionId);
      if (!run) {
        run = newRun(readRoutes());
        if (options.sessionId) runs.set(options.sessionId, run);
      }
      yield* step(ctx.llm, options, run, trace);
    }
  }
  ctx.llm.registerAdapter([provider], new Orchestrator());
}
