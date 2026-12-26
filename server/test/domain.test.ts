import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { judge } from '../domain/judge.ts';
import { changedFields, readListing, type Listing } from '../domain/listing.ts';
import { canonicalPrice } from '../domain/price.ts';
import { retryDelaySeconds, usableSummary, userPrompt } from '../domain/summary.ts';

const acme: Listing = { title: 'Acme CRM', tagline: 'Simple CRM', price: '$39/mo', description: 'Leads & deals' };

describe('price', () => {
  const samePrice: Record<string, string[]> = {
    '$39/mo': ['$39/mo', '$39 / month', 'USD 39 per month', '$39.00/mo'],
    '€8/seat/mo': ['€8/seat/mo', '€8 / seat / month', 'EUR 8 per seat per month', '€8.00/seat/mo'],
    '£96/yr': ['£96/yr', '£96 / year', 'GBP 96 per year', '£96.00/yr'],
    'CHF 12.50/mo': ['CHF 12.50/mo', 'CHF 12.50 / month', 'CHF 12.5 per month'],
    '$1200/mo': ['$1,200/mo', '$1200/mo', '$1,200.00 / month'],
    Free: ['Free', '$0/mo', 'Free forever'],
  };
  for (const [canonical, variants] of Object.entries(samePrice)) {
    test(`every way to write ${canonical}`, () => {
      for (const variant of variants) assert.equal(canonicalPrice(variant), canonical);
    });
  }

  test('currency and period are part of the price', () => {
    assert.equal(new Set(['$8/mo', '€8/mo', '$8/yr', '$8/seat/mo'].map(canonicalPrice)).size, 4);
  });

  test('wording it does not know is left alone', () => {
    for (const text of ['Contact sales', '$39/mo billed annually', 'From $10']) assert.equal(canonicalPrice(text), text);
  });
});

describe('reading a listing', () => {
  test('noise, HTML entities, spaces and key order are removed', () => {
    const messy = {
      requestId: 'x', viewerCount: 3, description: ' Leads  &amp; deals\n', price: 'USD 39 per month',
      promoBanner: 'Sale', tagline: 'Simple&nbsp;CRM', title: 'Acme CRM',
    };
    assert.deepEqual(readListing(messy), acme);
  });

  test('missing, empty and null fields are all "no value"', () => {
    const listing = readListing({ title: 'Acme CRM', tagline: '', price: null });
    assert.deepEqual(listing, { title: 'Acme CRM', tagline: null, price: null, description: null });
  });

  test('a body that is not a listing', () => {
    for (const body of [null, 'text', [], {}, { title: '' }]) assert.equal(readListing(body), null);
  });
});

describe('judging a check', () => {
  const see = (listing: Partial<Record<keyof Listing, string | null>>) =>
    ({ type: 'listing', listing: { ...acme, ...listing } }) as const;

  test('the first listing is a baseline, not a change', () => {
    assert.equal(judge(null, see({})).outcome, 'baseline');
  });

  test('the same listing is unchanged, also with other letter case or quotes', () => {
    assert.equal(judge(acme, see({})).outcome, 'unchanged');
    assert.equal(judge(acme, see({ tagline: 'SIMPLE crm' })).outcome, 'unchanged');
    assert.equal(judge({ ...acme, tagline: "It's" }, see({ tagline: 'It’s' })).outcome, 'unchanged');
  });

  test('a difference in any of the four fields is a change', () => {
    for (const field of ['title', 'tagline', 'price', 'description'] as const) {
      assert.equal(judge(acme, see({ [field]: 'Something else' })).outcome, 'changed');
      assert.deepEqual(changedFields(acme, { ...acme, [field]: 'Something else' }), [field]);
    }
  });

  test('an incomplete listing is never compared', () => {
    const verdict = judge(acme, see({ price: null, tagline: 'New tagline' }));
    assert.equal(verdict.outcome, 'incomplete');
    assert.equal(verdict.detail, 'Missing from the response: price');
    assert.equal(verdict.listing, null);
  });

  test('404s and failures', () => {
    assert.equal(judge(acme, { type: 'missing' }).outcome, 'missing');
    assert.deepEqual(judge(acme, { type: 'failed', reason: 'HTTP 503' }), { outcome: 'failed', detail: 'HTTP 503', listing: null });
  });
});

describe('summary', () => {
  test('the prompt contains only what changed', () => {
    assert.equal(userPrompt(acme, { ...acme, price: '$29/mo' }), 'price: "$39/mo" -> "$29/mo"\nProduct: Acme CRM');
  });

  test('unusable answers are rejected', () => {
    const unusable = [undefined, '', '   ', 'ok', 'x'.repeat(501), "I'm sorry, I can't help with that."];
    for (const answer of unusable) assert.equal(usableSummary(answer, 'stop'), null);
    assert.equal(usableSummary('Price dropped from', 'length'), null, 'cut off');
    assert.equal(usableSummary(' Price dropped\nto $29. ', 'stop'), 'Price dropped to $29.');
  });

  test('retries wait longer each time, up to an hour', () => {
    assert.deepEqual([1, 2, 3, 9].map(retryDelaySeconds), [15, 60, 240, 3600]);
  });
});
