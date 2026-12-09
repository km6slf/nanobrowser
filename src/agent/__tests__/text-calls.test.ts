import { describe, expect, it } from 'vitest';
import { withoutTextDone } from '../text-calls';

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
