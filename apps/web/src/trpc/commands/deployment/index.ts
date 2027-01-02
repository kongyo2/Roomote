import {
  assessBrowserOrigin,
  type BrowserOriginAssessment,
} from '@/lib/server/browser-origin-trust';
import { Env } from '@/lib/server/env';

export function assessBrowserOriginCommand(input: {
  browserOrigin: string;
}): BrowserOriginAssessment {
  return assessBrowserOrigin({
    browserOrigin: input.browserOrigin,
    previewDomainsRaw: Env.PREVIEW_DOMAINS,
    roomoteAppUrl: Env.R_APP_URL,
  });
}
