/**
 * A small JSON Schema checker for tests. It covers only the keywords
 * `sprint-view.v1.json` uses, and throws on any other, so the schema cannot
 * grow a keyword that goes unchecked.
 */

type Schema = Record<string, unknown>;

const ANNOTATIONS = new Set(['$schema', '$id', '$defs', 'title', 'description']);

export function validateJsonSchema(root: Schema, value: unknown): string[] {
  const errors: string[] = [];
  check(root, root, value, '$', errors);
  return errors;
}

function check(root: Schema, schema: Schema, value: unknown, path: string, errors: string[]): void {
  for (const [keyword, rule] of Object.entries(schema)) {
    if (ANNOTATIONS.has(keyword)) continue;
    switch (keyword) {
      case '$ref':
        check(root, resolve(root, rule as string), value, path, errors);
        break;
      case 'type':
        if (!hasType(rule as string, value)) errors.push(`${path}: expected ${String(rule)}`);
        break;
      case 'const':
        if (value !== rule) errors.push(`${path}: expected ${JSON.stringify(rule)}`);
        break;
      case 'enum':
        if (!(rule as unknown[]).includes(value)) {
          errors.push(`${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(rule)}`);
        }
        break;
      case 'anyOf': {
        const matches = (rule as Schema[]).some((option) => {
          const found: string[] = [];
          check(root, option, value, path, found);
          return found.length === 0;
        });
        if (!matches) errors.push(`${path}: matches no anyOf option`);
        break;
      }
      case 'minimum':
        if (typeof value === 'number' && value < (rule as number)) {
          errors.push(`${path}: below ${String(rule)}`);
        }
        break;
      case 'minLength':
        if (typeof value === 'string' && value.length < (rule as number)) {
          errors.push(`${path}: shorter than ${String(rule)}`);
        }
        break;
      case 'format':
        if (rule !== 'date-time') throw new Error(`Unsupported format: ${String(rule)}`);
        if (typeof value === 'string' && !isDateTime(value)) {
          errors.push(`${path}: not a date-time`);
        }
        break;
      case 'minItems':
        if (Array.isArray(value) && value.length < (rule as number)) {
          errors.push(`${path}: fewer than ${String(rule)} items`);
        }
        break;
      case 'maxItems':
        if (Array.isArray(value) && value.length > (rule as number)) {
          errors.push(`${path}: more than ${String(rule)} items`);
        }
        break;
      case 'items':
        if (Array.isArray(value)) {
          value.forEach((item, index) =>
            check(root, rule as Schema, item, `${path}[${index}]`, errors),
          );
        }
        break;
      case 'required':
        if (isObject(value)) {
          for (const key of rule as string[]) {
            if (!(key in value)) errors.push(`${path}: missing ${key}`);
          }
        }
        break;
      case 'properties':
        if (isObject(value)) {
          for (const [key, child] of Object.entries(rule as Record<string, Schema>)) {
            if (key in value) check(root, child, value[key], `${path}.${key}`, errors);
          }
        }
        break;
      case 'additionalProperties':
        if (rule === true) throw new Error('additionalProperties: true is not supported.');
        if (isObject(value)) {
          const known = Object.keys((schema.properties as Schema | undefined) ?? {});
          for (const key of Object.keys(value)) {
            if (known.includes(key)) continue;
            if (rule === false) errors.push(`${path}: unexpected ${key}`);
            else check(root, rule as Schema, value[key], `${path}.${key}`, errors);
          }
        }
        break;
      default:
        throw new Error(`Unsupported JSON Schema keyword: ${keyword}`);
    }
  }
}

function resolve(root: Schema, ref: string): Schema {
  const name = /^#\/\$defs\/([A-Za-z]+)$/.exec(ref)?.[1];
  const found = name ? (root.$defs as Record<string, Schema> | undefined)?.[name] : undefined;
  if (!found) throw new Error(`Unresolved $ref: ${ref}`);
  return found;
}

function hasType(type: string, value: unknown): boolean {
  switch (type) {
    case 'object':
      return isObject(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'boolean':
      return typeof value === 'boolean';
    case 'integer':
      return Number.isInteger(value);
    case 'null':
      return value === null;
    default:
      throw new Error(`Unsupported type: ${type}`);
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDateTime(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}
