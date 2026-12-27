import type { JsonSchema, JsonSchemaType } from './types.js';

function typeOf(value: unknown): JsonSchemaType | 'undefined' {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'object') {
    return typeof value as JsonSchemaType;
  }
  return 'undefined';
}

/**
 * Checks a value against the `JsonSchema` subset. Returns one message per problem, so an
 * empty array means valid. It is not a general JSON Schema validator.
 */
export function validateSchema(schema: JsonSchema, value: unknown, path = 'input'): string[] {
  const actual = typeOf(value);
  if (schema.type) {
    const allowed: readonly JsonSchemaType[] =
      typeof schema.type === 'string' ? [schema.type] : schema.type;
    const ok = allowed.some((t) => t === actual || (t === 'number' && actual === 'integer'));
    if (!ok) return [`${path} must be ${allowed.join(' or ')}.`];
  }
  const issues: string[] = [];
  if (schema.enum && !schema.enum.includes(value as string)) {
    issues.push(`${path} must be one of ${schema.enum.join(', ')}.`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      issues.push(`${path} must be at least ${schema.minimum}.`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      issues.push(`${path} must be at most ${schema.maximum}.`);
    }
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      issues.push(`${path} must have at least ${schema.minLength} characters.`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      issues.push(`${path} must have at most ${schema.maxLength} characters.`);
    }
  }
  if (Array.isArray(value) && schema.items) {
    const items = schema.items;
    value.forEach((item, i) => issues.push(...validateSchema(items, item, `${path}[${i}]`)));
  }
  if (actual === 'object') {
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(obj, key)) issues.push(`${path}.${key} is required.`);
    }
    for (const [key, child] of Object.entries(obj)) {
      const known =
        schema.properties && Object.hasOwn(schema.properties, key)
          ? schema.properties[key]
          : undefined;
      if (known) {
        if (child !== undefined) issues.push(...validateSchema(known, child, `${path}.${key}`));
      } else if (schema.additionalProperties === false) {
        issues.push(`${path}.${key} is not a known field.`);
      } else if (typeof schema.additionalProperties === 'object') {
        issues.push(...validateSchema(schema.additionalProperties, child, `${path}.${key}`));
      }
    }
  }
  return issues;
}
