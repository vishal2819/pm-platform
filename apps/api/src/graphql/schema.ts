import { createSchema } from 'graphql-yoga';

/**
 * Phase 0 bootstrap schema. Phase 1 replaces this SDL with `part1/schema.graphql`,
 * read from disk at startup so the design document and the running API cannot diverge.
 */
export const schema = createSchema({
  typeDefs: /* GraphQL */ `
    type Query {
      "Liveness probe; proves the server, schema and test harness are wired."
      health: Boolean!
    }
  `,
  resolvers: {
    Query: {
      health: () => true,
    },
  },
});
