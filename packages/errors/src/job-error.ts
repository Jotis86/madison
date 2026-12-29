/** `answer`: Madison answered, but not as the app expects. `time`: she ran out of time. `other`: nothing that a person needs to tell apart. */
export type JobFailureKind = 'answer' | 'time' | 'too-long' | 'other';

/**
 * Why a job did not deliver, in words, read off the `code: message` that a job's error has (`invalid_result: ...`, `internal: job timed
 * out`). The agent service and the app use the same list: a person reads the words, and the log has the error itself. The first rule that
 * matches wins.
 */
const FAILURES: ReadonlyArray<readonly [RegExp, string, JobFailureKind?]> = [
  [
    /^invalid_result: agent output does not fit .* is not in the input/,
    "Madison's answer named something that was not in the run's data (a campaign or a finding she was not given), so nothing was stored.",
    'answer',
  ],
  [
    /^invalid_result: agent output does not fit/,
    "Madison's answer did not follow the rules for this job, so nothing was stored.",
    'answer',
  ],
  [
    /^(invalid_result|The result does not fit|The job ended without a JSON answer)/,
    "Madison's answer did not have the shape the app expects, so nothing was stored.",
    'answer',
  ],
  [/too large/, 'The run had more data than Madison reviews in one job, so it never started.', 'too-long'],
  [/^invalid_request/, 'The agent could not make sense of the job, so it never started.'],
  [/^(not_found|the job or its sweep is gone)/, "The run's data is gone, so there was nothing to look at."],
  [/^madison-agentd refused the job/, 'The agent did not take the job, so it never ran. Later checks run as planned.'],
  [/^(The request did not reach madison-agentd|madison-agentd did not answer)/, 'The app could not reach the agent, so the job never ran.'],
  [/stayed busy/, 'Another run of this workspace took too long, so this job never ran. Later checks run as planned.'],
  [/^internal: could not fetch/, "The agent could not read the run's data from the app."],
  [/^(the job|The job's Workflow) did not start/, 'Madison could not start the job. Later checks run as planned.'],
  [/timed out|timeout|(took|ran) longer than|^out of time/i, 'Madison ran out of time before she finished.', 'time'],
  [/^internal: madison-agentd restarted|\(the workspace restarted\)/, 'Madison restarted while she worked on it.'],
  [/^internal: agent (run failed|process ended)/, 'Madison stopped with an error before she answered.'],
  [/^the result was not stored/, 'Madison answered, but the app could not store what she found.'],
];

/** The words for an error that no rule knows. */
const NOT_FINISHED = 'The job did not finish, and Madison does not know why. Later checks run as planned.';

export const jobFailureWords = (error: string): string => FAILURES.find(([pattern]) => pattern.test(error))?.[1] ?? NOT_FINISHED;

/** Each text of the list, with what it says. */
export const failureWords: ReadonlyArray<readonly [string, JobFailureKind]> = [
  ...FAILURES.map(([, words, kind = 'other']) => [words, kind] as const),
  [NOT_FINISHED, 'other'],
];
