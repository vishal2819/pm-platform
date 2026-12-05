import { pino, type Logger } from 'pino';

/**
 * Creates the structured pino logger with redaction for credentials and PII headers.
 */
export function createAppLogger(level = process.env.LOG_LEVEL ?? 'info'): Logger {
  return pino({
    level,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'headers.authorization',
        'headers.cookie',
        'token',
        'password',
        'email',
      ],
      censor: '[REDACTED]',
    },
  });
}

export const logger = createAppLogger();
