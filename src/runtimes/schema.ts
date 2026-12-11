// Minimal JSON Schema check for structured agent output (spec section 10). Covers the keywords Orchestra's
// own schemas use: type (a name or a list), properties, required, items, enum, const, minimum, maximum,
// minItems. Every other keyword is ignored. Never throws; returns one message per problem with its path.

type Schema = Record<string, any>;

function typeName(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function isType(v: unknown, t: string): boolean {
  switch (t) {
    case 'null':
      return v === null;
    case 'array':
      return Array.isArray(v);
    case 'object':
      return typeName(v) === 'object';
    case 'integer':
      return Number.isInteger(v);
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    default:
      return typeof v === t;
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function validate(value: unknown, schema: object, path = '$'): string[] {
  const s = (schema ?? {}) as Schema;
  if (typeof s !== 'object') return [];
  if (s.type !== undefined) {
    const types: string[] = Array.isArray(s.type) ? s.type : [s.type];
    if (!types.some((t) => isType(value, t))) return [`${path}: expected ${types.join(' or ')}, got ${typeName(value)}`];
  }
  const errors: string[] = [];
  if (Array.isArray(s.enum) && !s.enum.some((e: unknown) => same(e, value))) errors.push(`${path}: expected one of ${JSON.stringify(s.enum)}, got ${JSON.stringify(value)}`);
  if (Object.hasOwn(s, 'const') && !same(s.const, value)) errors.push(`${path}: expected ${JSON.stringify(s.const)}, got ${JSON.stringify(value)}`);
  if (typeof value === 'number') {
    if (typeof s.minimum === 'number' && value < s.minimum) errors.push(`${path}: expected >= ${s.minimum}, got ${value}`);
    if (typeof s.maximum === 'number' && value > s.maximum) errors.push(`${path}: expected <= ${s.maximum}, got ${value}`);
  }
  if (Array.isArray(value)) {
    if (typeof s.minItems === 'number' && value.length < s.minItems) errors.push(`${path}: expected at least ${s.minItems} items, got ${value.length}`);
    if (s.items && typeof s.items === 'object') value.forEach((v, i) => errors.push(...validate(v, s.items, `${path}[${i}]`)));
  }
  if (typeName(value) === 'object') {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(s.required)) for (const k of s.required) if (!Object.hasOwn(obj, k)) errors.push(`${path}: missing required "${k}"`);
    if (s.properties && typeof s.properties === 'object') {
      for (const [k, sub] of Object.entries(s.properties)) if (Object.hasOwn(obj, k)) errors.push(...validate(obj[k], sub as object, `${path}.${k}`));
    }
  }
  return errors;
}
