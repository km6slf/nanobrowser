// Some models write the finish call out as text instead of calling the tool: Gemma on LM Studio ends a plain reply with
// `done(success, "summary")`, and gpt-oss through Ollama answers with the call's arguments as JSON,
// `{"outcome": "success", "summary": "..."}`. That text is not for the user: the call is taken off, and a reply that is
// only the JSON shows its summary.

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
