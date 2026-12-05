import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchema } from 'graphql';
import { describe, expect, it } from 'vitest';

const schemaPath = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'part1',
  'schema.graphql',
);

describe('part1/schema.graphql', () => {
  it('is a valid GraphQL schema with the Part 2 query surface', () => {
    const schema = buildSchema(readFileSync(schemaPath, 'utf8'));
    expect(schema.getQueryType()?.getFields()).toHaveProperty('tasks');
    expect(schema.getQueryType()?.getFields()).toHaveProperty('taskSummary');
    expect(schema.getMutationType()?.getFields()).toHaveProperty('moveTask');
    expect(schema.getType('Task')).toBeDefined();
    expect(schema.getType('Membership')).toBeDefined();
  });
});
