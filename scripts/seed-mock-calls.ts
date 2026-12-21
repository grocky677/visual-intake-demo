import { loadLocalEnv } from '../server/loadEnv.ts';
import { seedMockCalls } from '../server/seedMockCalls.ts';
import { platformOwnerEmail } from '../shared/platformOwner.ts';

loadLocalEnv();

const emailFlag = process.argv.indexOf('--email');
const email = emailFlag >= 0 ? process.argv[emailFlag + 1] || platformOwnerEmail() : platformOwnerEmail();

try {
  const result = await seedMockCalls(email);
  process.stdout.write(JSON.stringify({
    ok: true,
    ownerId: result.ownerId,
    email: result.email,
    count: result.calls.length,
    calls: result.calls.map((call) => ({
      id: call.id,
      trade: call.trade,
      title: call.issueTitle,
      quoteLow: call.quoteLow,
      quoteHigh: call.quoteHigh,
      total: call.total,
    })),
  }, null, 2) + '\n');
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : 'seed:mock-calls failed') + '\n');
  process.exit(1);
}
