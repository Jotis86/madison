import { dayRange } from './format';
import type { MissingDays, SweepRow } from './types';

/** The days before the report's week that the ad platform did not send, as the daily check noted them. */
export const missingDaysOf = (sweep: Pick<SweepRow, 'summary'> | null): MissingDays | null =>
  sweep?.summary?.sources['campaign-economics']?.missing ?? null;

/** Only Meta answers so: Google is read campaign by campaign. */
export const missingDaysText = ({ from, to }: MissingDays): string =>
  `The numbers of ${dayRange(from, to)} are missing: Meta had too much data to send.`;
