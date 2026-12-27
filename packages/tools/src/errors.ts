/** Base class for errors this package raises on purpose. `code` is stable. */
export class ToolError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
  }
}

export class ToolNotFoundError extends ToolError {
  /** `where` continues the sentence, for example `in the local catalog.` */
  constructor(id: string, where?: string) {
    super('tool_not_found', `No tool with id "${id}"${where ? ` ${where}` : '.'}`);
    this.name = 'ToolNotFoundError';
  }
}

/** The tool is in the catalog but has no local implementation. */
export class ToolNotLocalError extends ToolError {
  constructor(id: string) {
    super('tool_not_local', `Tool "${id}" cannot run locally.`);
    this.name = 'ToolNotLocalError';
  }
}

export class ToolInputError extends ToolError {
  readonly issues: string[];

  constructor(issues: string[]) {
    super('invalid_input', `Invalid input: ${issues.join(' ')}`);
    this.name = 'ToolInputError';
    this.issues = issues;
  }
}
