// Some local models (Gemma on LM Studio, for one) end a plain reply with the finish call written out as text, such as
// `done(success, "summary")`, instead of calling the tool. That text is not for the user: it is taken off the reply.

const TEXT_DONE = /\s*\bdone\s*\(\s*["']?(?:success|partial|failed)["']?\s*,[\s\S]*\)\s*$/;

/** The reply without a `done(outcome, …)` written at its end; the text as it is when there is none. */
export function withoutTextDone(text: string): string {
  const match = TEXT_DONE.exec(text);
  if (!match) return text;
  const kept = text.slice(0, match.index).trimEnd();
  // A reply that is nothing but the call keeps it: there would be no answer left to show.
  return kept ? kept : text;
}
