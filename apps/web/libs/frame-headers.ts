/** No page of another site may show Madison in a frame: next.config.ts gives these to each install, and the cloud's Worker to an answer without them. */
export const NO_FRAME = { 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" } as const;
