import { pino, type Logger } from 'pino';

/**
 * Paths redacted from every log line. Credentials can arrive as headers on a raw request
 * object or as GraphQL variables, so both shapes are covered; wildcards catch tokens nested
 * in ad-hoc objects passed by future call sites.
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.body.variables.token',
  'req.body.variables.password',
  'headers.authorization',
  'headers.cookie',
  'token',
  'password',
  'secret',
  'jwt',
  'accessToken',
  'refreshToken',
  '*.token',
  '*.password',
  '*.secret',
  '*.authorization',
] as const;

/**
 * Creates the structured pino logger with redaction for credentials and PII headers.
 */
export function createAppLogger(level = process.env.LOG_LEVEL ?? 'info'): Logger {
  return pino({
    level,
    redact: {
      paths: [...REDACT_PATHS],
      censor: '[REDACTED]',
    },
  });
}

export const logger = createAppLogger();
