/**
 * Small, strict validators for request bodies the server defines itself (core validates the shared
 * contract shapes). Unknown fields are refused, so no request can carry a parameter the server does
 * not know about. Every failure is a 400 with a message naming the field.
 */
import { badRequest } from './errors.js';

export type Obj = Record<string, unknown>;

const SAFE_FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** C0 and C1 controls (including newlines and tabs), DEL, and bidirectional formatting characters. */
const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

function fieldLabel(key: string): string {
  return SAFE_FIELD_NAME.test(key) ? `"${key}"` : 'a field';
}

export function isPlainObject(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

/** The value must be a plain object whose keys are all in `allowed`. */
export function expectObject(v: unknown, allowed: readonly string[], what = 'The request body'): Obj {
  if (!isPlainObject(v)) throw badRequest('invalid_body', `${what} must be a JSON object.`);
  for (const key of Object.keys(v)) {
    if (!allowed.includes(key)) throw badRequest('unknown_field', `Unknown field ${fieldLabel(key)}.`);
  }
  return v;
}

export interface StringRules {
  min?: number;
  max: number;
  pattern?: RegExp;
  patternHint?: string;
  /** Refuse control characters (including line breaks) and bidirectional overrides. Default true. */
  singleLinePlain?: boolean;
  trim?: boolean;
}

export function reqString(o: Obj, key: string, rules: StringRules): string {
  const v = o[key];
  if (typeof v !== 'string') throw badRequest('invalid_field', `Field ${fieldLabel(key)} must be text.`);
  const s = rules.trim === false ? v : v.trim();
  const min = rules.min ?? 1;
  if (s.length < min) throw badRequest('invalid_field', `Field ${fieldLabel(key)} must not be empty.`);
  if (s.length > rules.max) throw badRequest('field_too_long', `Field ${fieldLabel(key)} is longer than ${rules.max} characters.`);
  if ((rules.singleLinePlain ?? true) && CONTROL_OR_BIDI.test(s)) {
    throw badRequest('invalid_characters', `Field ${fieldLabel(key)} contains line breaks, control or text-direction characters.`);
  }
  if (rules.pattern && !rules.pattern.test(s)) {
    throw badRequest('invalid_field', `Field ${fieldLabel(key)} ${rules.patternHint ?? 'has the wrong format'}.`);
  }
  return s;
}

export function optString(o: Obj, key: string, rules: StringRules): string | undefined {
  return o[key] === undefined ? undefined : reqString(o, key, rules);
}

/** Present and null means "none"; absent means "not given". */
export function optNullableString(o: Obj, key: string, rules: StringRules): string | null | undefined {
  if (o[key] === undefined) return undefined;
  if (o[key] === null) return null;
  return reqString(o, key, rules);
}

export function reqBool(o: Obj, key: string): boolean {
  const v = o[key];
  if (typeof v !== 'boolean') throw badRequest('invalid_field', `Field ${fieldLabel(key)} must be true or false.`);
  return v;
}

export function optBool(o: Obj, key: string): boolean | undefined {
  return o[key] === undefined ? undefined : reqBool(o, key);
}

export function reqInt(o: Obj, key: string, min: number, max: number): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) {
    throw badRequest('invalid_field', `Field ${fieldLabel(key)} must be a whole number from ${min} to ${max}.`);
  }
  return v;
}

export function optInt(o: Obj, key: string, min: number, max: number): number | undefined {
  return o[key] === undefined ? undefined : reqInt(o, key, min, max);
}

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID.test(v);
}

export function reqUuid(o: Obj, key: string): string {
  const v = o[key];
  if (!isUuid(v)) throw badRequest('invalid_field', `Field ${fieldLabel(key)} must be an id (lowercase UUID).`);
  return v;
}

/** Path parameter that must be an id. A malformed id is reported as "not found", like a missing one. */
/** A PC's signature over what it uploaded: optional, and only its shape is checked here. */
export function optSignature(o: Record<string, unknown>): string | null {
  const v = o['signature'];
  if (v === undefined) return null;
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(v)) throw badRequest('invalid_field', 'Field "signature" is not a signature.');
  return v;
}

export function pathUuid(value: string | undefined): string | null {
  return isUuid(value) ? value : null;
}

export function reqArray(o: Obj, key: string, maxItems: number): unknown[] {
  const v = o[key];
  if (!Array.isArray(v)) throw badRequest('invalid_field', `Field ${fieldLabel(key)} must be a list.`);
  if (v.length > maxItems) throw badRequest('too_many_items', `Field ${fieldLabel(key)} has more than ${maxItems} items.`);
  return v;
}

export function hasControlOrBidi(s: string): boolean {
  return CONTROL_OR_BIDI.test(s);
}

/** Project slugs: lowercase letters, digits and dashes, as the companion derives them. */
export const PROJECT_SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
