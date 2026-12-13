/*
 * Minimal structured logger: one JSON object per line on stdout or stderr.
 *
 * Rule for callers (PLAN.md section 15): never pass passwords, tokens, cookies,
 * request bodies or prompts containing user text as fields.
 */

type Level = 'info' | 'warn' | 'error';
type Fields = Record<string, unknown>;

export interface Logger {
  info(message: string, fields?: Fields): void;
  warn(message: string, fields?: Fields): void;
  error(message: string, fields?: Fields): void;
}

export function createLogger(options: { silent?: boolean } = {}): Logger {
  const write = (level: Level, message: string, fields: Fields = {}) => {
    if (options.silent) return;
    const line = JSON.stringify({ time: new Date().toISOString(), level, message, ...fields });
    if (level === 'error') process.stderr.write(`${line}\n`);
    else process.stdout.write(`${line}\n`);
  };
  return {
    info: (message, fields) => write('info', message, fields),
    warn: (message, fields) => write('warn', message, fields),
    error: (message, fields) => write('error', message, fields),
  };
}
