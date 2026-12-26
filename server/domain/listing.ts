import { createHash } from 'node:crypto';
import { decodeHTML } from 'entities';
import type { ListingField } from '../../contract/index.ts';
import { canonicalPrice } from './price.ts';

const FIELDS = ['title', 'tagline', 'price', 'description'] as const satisfies readonly ListingField[];

export type Listing = Record<ListingField, string>;
/** null means that the source did not give a value for this field. */
export type PartialListing = Record<ListingField, string | null>;

/**
 * Picks the four fields we track, so noise (requestId, viewerCount, promoBanner…)
 * never gets further than this function. Returns null when it is not a listing at all.
 */
export function readListing(body: unknown): PartialListing | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const raw = body as Record<string, unknown>;
  const price = cleanText(raw.price);
  const listing: PartialListing = {
    title: cleanText(raw.title),
    tagline: cleanText(raw.tagline),
    price: price === null ? null : canonicalPrice(price),
    description: cleanText(raw.description),
  };
  return missingFields(listing).length === FIELDS.length ? null : listing;
}

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = decodeHTML(value).normalize('NFC').replace(/\s+/g, ' ').trim(); // \s covers &nbsp;
  return text === '' ? null : text;
}

export const missingFields = (listing: PartialListing): ListingField[] =>
  FIELDS.filter((field) => listing[field] === null);

export const isComplete = (listing: PartialListing): listing is Listing => missingFields(listing).length === 0;

/** Letter case and typographic quotes or dashes are formatting, not news for a product manager. */
const comparable = (value: string): string =>
  value.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').toLowerCase();

/** Two listings with the same fingerprint are the same to a product manager. */
export const fingerprint = (listing: Listing): string =>
  createHash('sha256').update(JSON.stringify(FIELDS.map((field) => comparable(listing[field])))).digest('hex');

export const changedFields = (before: Listing, after: Listing): ListingField[] =>
  FIELDS.filter((field) => comparable(before[field]) !== comparable(after[field]));
