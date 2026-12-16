import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { JSON_RPC_ERRORS, jsonRpcError } from './jsonrpc.js';
import { createLocalMcpServer, type LocalMcpServer, type LocalMcpServerOptions } from './server.js';

function write(output: Writable, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    output.write(`${JSON.stringify(value)}\n`, (error) => (error ? reject(error) : resolve()));
  });
}

/**
 * Serve MCP over the stdio transport: one JSON-RPC message per line in, one per line out.
 * Messages are answered in order, so two writes to the same persona never overlap.
 * Resolves when the input stream ends.
 */
export async function serveStreams(
  server: LocalMcpServer,
  input: Readable,
  output: Writable,
): Promise<void> {
  const lines = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim() === '') {
      continue;
    }
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      await write(output, jsonRpcError(null, JSON_RPC_ERRORS.PARSE, 'Message is not valid JSON.'));
      continue;
    }
    if (Array.isArray(message)) {
      // JSON-RPC batch, allowed by protocol revision 2025-03-26.
      const responses = [];
      for (const item of message) {
        const response = await server.handle(item);
        if (response) {
          responses.push(response);
        }
      }
      if (responses.length > 0) {
        await write(output, responses);
      }
      continue;
    }
    const response = await server.handle(message);
    if (response) {
      await write(output, response);
    }
  }
}

export interface RunStdioOptions extends LocalMcpServerOptions {
  stdin?: Readable;
  stdout?: Writable;
}

/** Start the local server on this process's stdin and stdout. Logs go to stderr. */
export async function runStdioServer(options: RunStdioOptions = {}): Promise<void> {
  const log = options.log ?? ((line: string) => process.stderr.write(`[unisoul-mcp] ${line}\n`));
  const server = createLocalMcpServer({ ...options, env: options.env ?? process.env, log });
  const directory = server.config.directory;
  log(
    `library ${server.config.home}; directory ${
      directory.mode === 'live'
        ? directory.baseUrl
        : directory.mode === 'fixtures'
          ? 'fixtures'
          : 'not configured'
    }`,
  );
  log(`memory ${server.config.memoryDb ?? 'not configured'} (opened on first use)`);
  try {
    await serveStreams(server, options.stdin ?? process.stdin, options.stdout ?? process.stdout);
  } finally {
    await server.close();
  }
}
