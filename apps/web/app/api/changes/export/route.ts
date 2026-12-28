import { type NextRequest, NextResponse } from 'next/server';

import { exportChanges, madisonChangesExportQuerySchema } from '@madison/core/madison';

import { refuseOtherSite } from '@/libs/api/own-page';
import { parseQuery } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';

/** Every account change under the Changes filters, as a CSV file to save: the whole list, never one page of it. Not by a link of another site. */
export const GET = withApiErrors('changes/export', async (req: NextRequest) => {
  refuseOtherSite(req, 'Open the export from Madison itself');
  const staff = await requireStaffApi();
  const query = parseQuery(req, madisonChangesExportQuerySchema);
  const file = await exportChanges({ ...query, workspaceId: staff.workspaceId });
  return new NextResponse(file, {
    headers: {
      ...NO_STORE,
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="madison-changes-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
});
