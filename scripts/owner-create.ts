import { loadLocalEnv } from '../server/loadEnv.ts';
import { main } from '../server/ownerCreate.ts';

loadLocalEnv();

main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'owner:create failed'}\n`);
  process.exit(1);
});
