import {
  readEnvironmentSetupStatus,
  SETUP_STATUS_RELATIVE_PATH,
} from '../../commands/setup/workspace/setup-status';

import { publicProcedure } from '../trpc';

export const getSetupStatus = publicProcedure.query(({ ctx }) => {
  const status = readEnvironmentSetupStatus(ctx.workingDirectory);

  return {
    path: SETUP_STATUS_RELATIVE_PATH,
    exists: status !== null,
    status,
  };
});
