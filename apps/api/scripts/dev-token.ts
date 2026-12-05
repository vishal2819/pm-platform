#!/usr/bin/env node --import tsx
import { SignJWT } from 'jose';
import { parseEnv } from '../src/config/env';

const encoder = new TextEncoder();

function getSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET not configured');
  }
  return encoder.encode(secret);
}

async function main(): Promise<void> {
  // Parse and validate env
  parseEnv();

  const userId = process.argv[2];
  const orgIdsArg = process.argv[3];

  if (!userId) {
    console.error('Usage: npx tsx scripts/dev-token.ts <userId> [orgId1,orgId2,...]');
    process.exit(1);
  }

  const orgIds = orgIdsArg ? orgIdsArg.split(',') : [];

  const token = await new SignJWT({ orgIds })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(process.env.JWT_ISSUER!)
    .setAudience(process.env.JWT_AUDIENCE!)
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(getSecret());

  console.log('DEV ONLY — not for production');
  console.log(token);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
