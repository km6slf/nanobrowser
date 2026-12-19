import { describe, expect, it } from 'vitest';
import { textDoneCall, withoutTextDone } from '../text-calls';

describe('withoutTextDone', () => {
  it('takes a finish call written as text off the end of a reply', () => {
    expect(withoutTextDone('The socks cost $5.50.done(success, "Noted.\n\nThe socks cost $5.50.")')).toBe(
      'The socks cost $5.50.',
    );
    expect(withoutTextDone('Done here.\n\ndone("partial", \'not all\')')).toBe('Done here.');
  });

  it('shows the summary of a reply that is only the finish call as JSON', () => {
    const json = '{\n  "outcome": "success",\n  "summary": "The code word is **ROBIN**."\n}';
    expect(withoutTextDone(json)).toBe('The code word is **ROBIN**.');
    expect(withoutTextDone('```json\n' + json + '\n```')).toBe('The code word is **ROBIN**.');
    // Other JSON is an answer of its own.
    expect(withoutTextDone('{"outcome": "success", "summary": "x", "price": 5}')).toBe(
      '{"outcome": "success", "summary": "x", "price": 5}',
    );
    expect(withoutTextDone('{"result": "ok"}')).toBe('{"result": "ok"}');
  });

  it('leaves other text alone', () => {
    expect(withoutTextDone('I am done (finally), see above.')).toBe('I am done (finally), see above.');
    expect(withoutTextDone('Call done(success, "x") when you finish, then explain.')).toBe(
      'Call done(success, "x") when you finish, then explain.',
    );
    expect(withoutTextDone('done(success, "only this")')).toBe('done(success, "only this")');
  });
});

describe('textDoneCall', () => {
  const marked = (args: unknown, name = 'done') =>
    `${name}<|content_invoke_tool_json|>${JSON.stringify({ name, args })}`;

  it("takes T-Inkling's finish call in its own format as the call, with the text before it", () => {
    expect(textDoneCall(marked({ outcome: 'success', summary: 'The beanie costs $18.50.' }))).toEqual({
      before: '',
      input: { outcome: 'success', summary: 'The beanie costs $18.50.' },
    });
    expect(textDoneCall(`It costs $18.50.\n\n${marked({ outcome: 'partial', summary: 'Price only.' })}`)).toEqual({
      before: 'It costs $18.50.',
      input: { outcome: 'partial', summary: 'Price only.' },
    });
    // Without the name before the marker, and with "arguments" as some templates write it.
    expect(
      textDoneCall('<|content_invoke_tool_json|>{"name":"done","arguments":{"outcome":"failed","summary":"No."}}'),
    ).toEqual({ before: '', input: { outcome: 'failed', summary: 'No.' } });
  });

  it('leaves other calls, broken JSON and plain text alone', () => {
    expect(textDoneCall(marked({ ref: 'a12' }, 'click'))).toBeNull();
    expect(textDoneCall(marked({ outcome: 'maybe', summary: 'x' }))).toBeNull();
    expect(textDoneCall('done<|content_invoke_tool_json|>{"name":"done","args":{')).toBeNull();
    expect(textDoneCall('The answer is 42.')).toBeNull();
    expect(textDoneCall('done(success, "x")')).toBeNull();
  });
});
