// Some models write the finish call out as text instead of calling the tool: Gemma on LM Studio ends a plain reply with
// `done(success, "summary")`, and gpt-oss through Ollama answers with the call's arguments as JSON,
// `{"outcome": "success", "summary": "..."}`. That text is not for the user: the call is taken off, and a reply that is
// only the JSON shows its summary.
//
// T-Inkling 2 Mini Prime on llama.cpp sometimes writes its finish call in its own tool-call format after the tool's
// name, `done<|content_invoke_tool_json|>{"name":"done","args":{...}}`, which the server leaves in the text because
// the name comes first. That one is a complete call: it is made a real `done` call (textDoneCall), so the run ends
// with its outcome rather than with a note asking for done.

const TEXT_DONE = /\s*\bdone\s*\(\s*["']?(?:success|partial|failed)["']?\s*,[\s\S]*\)\s*$/;

const OUTCOMES = new Set(['success', 'partial', 'failed']);

/** The summary of a reply that is nothing but the finish call's arguments as JSON (in a code fence or not). */
function jsonDoneSummary(text: string): string | null {
  const body = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  if (!body.startsWith('{') || !body.endsWith('}')) return null;
  try {
    const value = JSON.parse(body) as { outcome?: unknown; summary?: unknown };
    const keys = Object.keys(value);
    const only = keys.every(key => key === 'outcome' || key === 'summary');
    return only && OUTCOMES.has(String(value.outcome)) && typeof value.summary === 'string' && value.summary.trim()
      ? value.summary.trim()
      : null;
  } catch {
    return null;
  }
}

/** The reply without a finish call written as text; the text as it is when there is none. */
export function withoutTextDone(text: string): string {
  const summary = jsonDoneSummary(text);
  if (summary) return summary;
  const match = TEXT_DONE.exec(text);
  if (!match) return text;
  const kept = text.slice(0, match.index).trimEnd();
  // A reply that is nothing but the call keeps it: there would be no answer left to show.
  return kept ? kept : text;
}

/** T-Inkling's tool-call marker, with the tool's name written before it at times. */
const MARKED_CALL = /(?:\b([A-Za-z_][\w-]*)\s*)?<\|content_invoke_tool_json\|>\s*(\{[\s\S]*\})\s*$/;

/**
 * A finish call written in T-Inkling's tool-call format at the end of a reply: the text before it, and the call's
 * arguments. Null for anything else, a call of another tool included (only the finish call is taken from text).
 */
export function textDoneCall(text: string): { before: string; input: { outcome: string; summary: string } } | null {
  const match = MARKED_CALL.exec(text);
  if (!match) return null;
  let call: { name?: unknown; args?: unknown; arguments?: unknown };
  try {
    call = JSON.parse(match[2]!) as typeof call;
  } catch {
    return null;
  }
  if (call.name !== 'done' || (match[1] && match[1] !== 'done')) return null;
  const args = (call.args ?? call.arguments) as { outcome?: unknown; summary?: unknown } | undefined;
  if (!args || !OUTCOMES.has(String(args.outcome)) || typeof args.summary !== 'string') return null;
  return {
    before: text.slice(0, match.index).trimEnd(),
    input: { outcome: String(args.outcome), summary: args.summary },
  };
}
