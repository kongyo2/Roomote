import { runReencryptSecretsCli } from '@roomote/db/server';

process.exitCode = await runReencryptSecretsCli(process.argv.slice(2));
