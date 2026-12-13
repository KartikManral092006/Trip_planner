import { loadConfig } from '../../src/config.ts';
import { createPrismaClient } from '../../src/db.ts';

/*
 * Clears a block set when a service refused our requests (Nominatim 403 or 429).
 * Run from server/: npm run providers:unblock -- nominatim
 *
 * Only run it after finding out why the service refused us. Nominatim's policy says
 * access can be withdrawn; if they asked us to stop, stop.
 */

const provider = process.argv[2];
if (provider !== 'nominatim' && provider !== 'openmeteo' && provider !== 'ors') {
  console.error('Usage: npm run providers:unblock -- <nominatim|openmeteo|ors>');
  process.exit(2);
}

const prisma = createPrismaClient(loadConfig().DATABASE_URL);
try {
  const slot = await prisma.providerSlot.findUnique({ where: { provider } });
  if (!slot?.blockedAt) {
    console.log(`${provider} is not blocked.`);
  } else {
    console.log(
      `${provider} was blocked at ${slot.blockedAt.toISOString()}: ${slot.blockedReason}`,
    );
    await prisma.providerSlot.update({
      where: { provider },
      data: { blockedAt: null, blockedReason: null },
    });
    console.log('Block cleared.');
  }
} finally {
  await prisma.$disconnect();
}
