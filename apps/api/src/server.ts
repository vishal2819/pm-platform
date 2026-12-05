import { createServer } from 'node:http';
import { createYoga } from 'graphql-yoga';
import { parseEnv } from './config/env.js';
import { schema } from './graphql/schema.js';

const env = parseEnv();

const yoga = createYoga({
  schema,
  graphiql: env.NODE_ENV !== 'production',
  cors: {
    origin: env.WEB_ORIGIN,
    credentials: true,
    methods: ['POST'],
  },
  // Production masks internals by default; being explicit keeps the intent readable.
  maskedErrors: env.NODE_ENV === 'production',
});

const server = createServer(yoga);

server.listen(env.PORT, () => {
  console.info(`API ready at http://localhost:${env.PORT}${yoga.graphqlEndpoint}`);
});
