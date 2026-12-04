import type { BuilderProviderConfig } from './providerConfig';
import { executeWorkspaceTool, WORKSPACE_TOOL_DEFINITIONS } from './workspaceTools';

const MAX_AGENT_TURNS = 40;

export interface ApiAgentInput {
  instructions: string;
  systemPrompt: string;
  baseDir: string;
  capabilitySpecDir: string;
  askUser: (prompt: string, inputKind: 'text' | 'confirm' | 'secret') => Promise<string>;
  onStep: (label: string) => void;
  abortSignal?: AbortSignal;
}

export interface ApiAgentResult {
  finalText: string;
  log: string;
}

export function resolveApiBaseUrl(cfg: BuilderProviderConfig): string {
  if (cfg.baseUrl && cfg.baseUrl.trim().length > 0) {
    return cfg.baseUrl.trim().replace(/\/+$/, '');
  }
  switch (cfg.engine) {
    case 'openrouter':
      return 'https://openrouter.ai/api/v1';
    case 'ollama':
      return 'http://localhost:11434/v1';
    case 'google':
      return 'https://generativelanguage.googleapis.com/v1beta';
    case 'custom':
      throw new Error('Base URL is required for the custom provider');
    case 'openai':
    default:
      return 'https://api.openai.com/v1';
  }
}

export function resolveDefaultModel(cfg: BuilderProviderConfig): string {
  if (cfg.model && cfg.model.trim().length > 0) {
    return cfg.model.trim();
  }
  switch (cfg.engine) {
    case 'google':
      return 'gemini-2.5-pro';
    case 'openrouter':
      return 'anthropic/claude-sonnet-4';
    case 'ollama':
      return 'llama3.2';
    case 'custom':
      throw new Error('Model is required for the custom provider');
    case 'openai':
    default:
      return 'gpt-4.1';
  }
}

function appendRollingLog(log: string, chunk: string, cap = 4000): string {
  if (!chunk) return log;
  const next = log ? `${log}\n${chunk}` : chunk;
  return next.length > cap ? next.slice(next.length - cap) : next;
}

function summarizeToolStep(name: string, args: Record<string, unknown>): string {
  if (name === 'Bash') return `Running ${String(args.command ?? 'command').slice(0, 60)}`;
  if (name === 'Write' || name === 'Edit') {
    const p = String(args.file_path ?? args.path ?? '');
    return `Writing ${p.split('/').pop() || p}`;
  }
  if (name === 'Read') {
    const p = String(args.file_path ?? args.path ?? '');
    return `Reading ${p.split('/').pop() || p}`;
  }
  if (name === 'WebFetch') return `Fetching ${String(args.url ?? '').slice(0, 60)}`;
  return `Using ${name}`;
}

/** Single-shot text completion for feasibilityGate using the configured cloud/local API. */
export async function apiCompleteText(
  cfg: BuilderProviderConfig,
  prompt: string,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const baseUrl = resolveApiBaseUrl(cfg);
  const model = resolveDefaultModel(cfg);

  if (cfg.engine === 'google') {
    const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.apiKey ? { 'x-goog-api-key': cfg.apiKey } : {}),
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
      }),
    });
    if (!res.ok) {
      throw new Error(`Google API error (${res.status}): ${await res.text()}`);
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    return parts.map((p) => p.text ?? '').join('');
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  if (cfg.engine === 'openrouter') {
    headers['HTTP-Referer'] = 'https://asyar.org';
    headers['X-Title'] = 'Asyar';
  }

  const res = await fetchFn(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) {
    throw new Error(`${cfg.engine} API error (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  return data.choices?.[0]?.message?.content ?? '';
}

/** Runs a tool-calling agent loop against OpenAI-compatible or Google Gemini APIs. */
export async function runApiAgent(
  cfg: BuilderProviderConfig,
  input: ApiAgentInput,
  fetchFn: typeof fetch = fetch,
): Promise<ApiAgentResult> {
  if (cfg.engine === 'google') {
    return runGoogleAgent(cfg, input, fetchFn);
  }
  return runOpenAiCompatAgent(cfg, input, fetchFn);
}

interface OpenAiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
}

async function runOpenAiCompatAgent(
  cfg: BuilderProviderConfig,
  input: ApiAgentInput,
  fetchFn: typeof fetch,
): Promise<ApiAgentResult> {
  const baseUrl = resolveApiBaseUrl(cfg);
  const model = resolveDefaultModel(cfg);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  if (cfg.engine === 'openrouter') {
    headers['HTTP-Referer'] = 'https://asyar.org';
    headers['X-Title'] = 'Asyar';
  }

  const tools = WORKSPACE_TOOL_DEFINITIONS.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));

  const messages: OpenAiMessage[] = [
    { role: 'system', content: input.systemPrompt },
    { role: 'user', content: input.instructions },
  ];

  let log = '';
  let finalText = '';

  for (let turn = 0; turn < MAX_AGENT_TURNS; turn++) {
    const res = await fetchFn(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      signal: input.abortSignal,
      body: JSON.stringify({ model, messages, tools }),
    });
    if (!res.ok) {
      throw new Error(`${cfg.engine} API error (${res.status}): ${await res.text()}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: OpenAiMessage }>;
    };
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error(`${cfg.engine} returned no message`);

    if (typeof msg.content === 'string' && msg.content.length > 0) {
      finalText = msg.content;
      log = appendRollingLog(log, msg.content);
    }

    const toolCalls = msg.tool_calls ?? [];
    if (toolCalls.length === 0) {
      return { finalText, log };
    }

    messages.push({
      role: 'assistant',
      content: msg.content ?? null,
      tool_calls: toolCalls,
    });

    for (const tc of toolCalls) {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
      } catch {
        args = {};
      }
      if (tc.function.name !== 'ask_user') {
        input.onStep(summarizeToolStep(tc.function.name, args));
      }
      const output = await executeWorkspaceTool(tc.function.name, args, {
        baseDir: input.baseDir,
        capabilitySpecDir: input.capabilitySpecDir,
        askUser: input.askUser,
      });
      log = appendRollingLog(log, `[${tc.function.name}] ${output.slice(0, 600)}`);
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: output,
      });
    }
  }

  throw new Error(`Reached max agent turns (${MAX_AGENT_TURNS}) without completion`);
}

type GeminiPart =
  | { text: string }
  | { functionCall: { name: string; args?: Record<string, unknown> } }
  | { functionResponse: { name: string; response: { result: string } } };

async function runGoogleAgent(
  cfg: BuilderProviderConfig,
  input: ApiAgentInput,
  fetchFn: typeof fetch,
): Promise<ApiAgentResult> {
  const baseUrl = resolveApiBaseUrl(cfg);
  const model = resolveDefaultModel(cfg);
  const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;

  const functionDeclarations = WORKSPACE_TOOL_DEFINITIONS.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));

  const contents: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> = [
    { role: 'user', parts: [{ text: input.instructions }] },
  ];

  let log = '';
  let finalText = '';

  for (let turn = 0; turn < MAX_AGENT_TURNS; turn++) {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.apiKey ? { 'x-goog-api-key': cfg.apiKey } : {}),
      },
      signal: input.abortSignal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: input.systemPrompt }] },
        contents,
        tools: [{ functionDeclarations }],
      }),
    });
    if (!res.ok) {
      throw new Error(`Google API error (${res.status}): ${await res.text()}`);
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: GeminiPart[] } }>;
    };
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    if (parts.length === 0) throw new Error('Google API returned empty parts');

    contents.push({ role: 'model', parts });

    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    for (const part of parts) {
      if ('text' in part && typeof part.text === 'string' && part.text.length > 0) {
        finalText = part.text;
        log = appendRollingLog(log, part.text);
      } else if ('functionCall' in part && part.functionCall) {
        calls.push({
          name: part.functionCall.name,
          args: part.functionCall.args ?? {},
        });
      }
    }

    if (calls.length === 0) {
      return { finalText, log };
    }

    const responseParts: GeminiPart[] = [];
    for (const call of calls) {
      if (call.name !== 'ask_user') {
        input.onStep(summarizeToolStep(call.name, call.args));
      }
      const output = await executeWorkspaceTool(call.name, call.args, {
        baseDir: input.baseDir,
        capabilitySpecDir: input.capabilitySpecDir,
        askUser: input.askUser,
      });
      log = appendRollingLog(log, `[${call.name}] ${output.slice(0, 600)}`);
      responseParts.push({
        functionResponse: {
          name: call.name,
          response: { result: output },
        },
      });
    }
    contents.push({ role: 'user', parts: responseParts });
  }

  throw new Error(`Reached max agent turns (${MAX_AGENT_TURNS}) without completion`);
}
