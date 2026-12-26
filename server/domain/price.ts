/**
 * The source renders one price in many ways: "$39/mo", "$39.00/mo",
 * "$39 / month", "USD 39 per month". All of them become one canonical string.
 */
const CODE_OF: Record<string, string> = { $: 'USD', '€': 'EUR', '£': 'GBP' };
const SYMBOL_OF: Record<string, string> = { USD: '$', EUR: '€', GBP: '£' };
const UNITS: Record<string, string> = { mo: 'mo', month: 'mo', yr: 'yr', year: 'yr', seat: 'seat' };

/** "$" or "USD ", then the amount, then everything else. */
const PRICE = /^(?:([$€£])|([A-Z]{3}) )(\d[\d,]*(?:\.\d+)?)(.*)$/;

/** Expects text that is already whitespace-cleaned. Unknown wording is returned as it is. */
export function canonicalPrice(text: string): string {
  if (/^free( forever)?$/i.test(text)) return 'Free';

  const match = PRICE.exec(text);
  if (!match) return text;
  const [, symbol, code, digits = '', rest = ''] = match;
  const currency = symbol ? CODE_OF[symbol] : code;

  const units: string[] = [];
  for (const word of rest.toLowerCase().split(/[\s/]+/)) {
    if (word === '' || word === 'per') continue;
    const unit = UNITS[word];
    if (!unit) return text; // e.g. "$39/mo billed annually": the extra words may matter
    units.push(`/${unit}`);
  }

  const amount = Number(digits.replaceAll(',', ''));
  if (amount === 0) return 'Free';
  const number = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  return `${SYMBOL_OF[currency!] ?? `${currency} `}${number}${units.join('')}`;
}
