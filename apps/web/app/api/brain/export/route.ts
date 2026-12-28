import { brainStore } from '@madison/core/madison/brain/store';

import { refuseOtherSite } from '@/libs/api/own-page';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireBrainTransfer } from '@/libs/setup/require-setup-api';

/**
 * The company brain as one zip, to download: the files of the company folder, without its git history, its hidden files
 * (`.env` among them) and what git ignores. Only the signed-in owner of a self-hosted Madison (`requireSetupApi`), or in the
 * cloud a member of the workspace: the files of that workspace only. The hosted Madison has no such route. Not by a link of another site.
 * `?check=1` answers 204, or the refusal, and no zip: the page asks it before it hands the download to the browser, which
 * cannot show a refusal.
 */
export const GET = withApiErrors('brain/export', async (request: Request) => {
  refuseOtherSite(request, 'Open the export from Madison itself');
  await requireBrainTransfer();
  const { name, body } = await (await brainStore()).exportZip();
  if (new URL(request.url).searchParams.has('check')) {
    await body?.cancel();
    return new Response(null, { status: 204, headers: NO_STORE });
  }
  return new Response(body, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${name}"`,
      'X-Content-Type-Options': 'nosniff',
      ...NO_STORE,
    },
  });
});
