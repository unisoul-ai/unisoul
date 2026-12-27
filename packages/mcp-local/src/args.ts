import { ToolError } from './errors.js';

function invalid(message: string): ToolError {
  return new ToolError('invalid_arguments', message);
}

/**
 * Reads tool arguments with the checks the JSON Schema promises. Hosts do not always
 * validate against `inputSchema`, so the server checks again and answers with a message
 * the Agent can correct from.
 */
export class Args {
  private readonly values: Record<string, unknown>;

  constructor(raw: unknown, allowed: readonly string[]) {
    if (raw === undefined || raw === null) {
      this.values = {};
      return;
    }
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      throw invalid('arguments must be an object.');
    }
    const unknown = Object.keys(raw).filter((key) => !allowed.includes(key));
    if (unknown.length > 0) {
      throw invalid(
        `Unknown argument${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}. Allowed: ${allowed.join(', ') || 'none'}.`,
      );
    }
    this.values = raw as Record<string, unknown>;
  }

  /** The checked arguments object, for tools that read their own arguments. */
  raw(): Record<string, unknown> {
    return { ...this.values };
  }

  has(key: string): boolean {
    return this.values[key] !== undefined && this.values[key] !== null;
  }

  optionalString(key: string): string | undefined {
    if (!this.has(key)) {
      return undefined;
    }
    const value = this.values[key];
    if (typeof value !== 'string') {
      throw invalid(`${key} must be a string.`);
    }
    return value;
  }

  string(key: string): string {
    const value = this.optionalString(key);
    if (value === undefined || value.trim() === '') {
      throw invalid(`${key} is required.`);
    }
    return value;
  }

  /** A string, or null when the caller passed null to clear the field. */
  nullableString(key: string): string | null | undefined {
    if (this.values[key] === null) {
      return null;
    }
    return this.optionalString(key);
  }

  optionalEnum<T extends string>(key: string, allowed: readonly T[]): T | undefined {
    const value = this.optionalString(key);
    if (value === undefined) {
      return undefined;
    }
    if (!allowed.includes(value as T)) {
      throw invalid(`${key} must be one of: ${allowed.join(', ')}.`);
    }
    return value as T;
  }

  enum<T extends string>(key: string, allowed: readonly T[]): T {
    const value = this.optionalEnum(key, allowed);
    if (value === undefined) {
      throw invalid(`${key} is required. Use one of: ${allowed.join(', ')}.`);
    }
    return value;
  }

  optionalInt(key: string, min = 1): number | undefined {
    if (!this.has(key)) {
      return undefined;
    }
    const value = this.values[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
      throw invalid(`${key} must be a whole number of at least ${min}.`);
    }
    return value;
  }

  int(key: string, min = 1): number {
    const value = this.optionalInt(key, min);
    if (value === undefined) {
      throw invalid(`${key} is required.`);
    }
    return value;
  }

  optionalBoolean(key: string): boolean | undefined {
    if (!this.has(key)) {
      return undefined;
    }
    const value = this.values[key];
    if (typeof value !== 'boolean') {
      throw invalid(`${key} must be true or false.`);
    }
    return value;
  }

  optionalStringArray(key: string): string[] | undefined {
    if (!this.has(key)) {
      return undefined;
    }
    const value = this.values[key];
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
      throw invalid(`${key} must be a list of strings.`);
    }
    return value as string[];
  }

  /** A string or a plain object, for fields such as `mission` that accept both. */
  optionalStringOrObject(key: string): string | Record<string, unknown> | undefined {
    if (!this.has(key)) {
      return undefined;
    }
    const value = this.values[key];
    if (typeof value === 'string') {
      return value;
    }
    if (typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
    throw invalid(`${key} must be text or an object.`);
  }

  object(key: string): Record<string, unknown> {
    const value = this.values[key];
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw invalid(`${key} is required and must be an object.`);
    }
    return value as Record<string, unknown>;
  }

  optionalObjectArray(key: string): Record<string, unknown>[] | undefined {
    if (!this.has(key)) {
      return undefined;
    }
    const value = this.values[key];
    if (
      !Array.isArray(value) ||
      value.some((item) => typeof item !== 'object' || item === null || Array.isArray(item))
    ) {
      throw invalid(`${key} must be a list of objects.`);
    }
    return value as Record<string, unknown>[];
  }
}
