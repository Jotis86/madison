/** What the browser inside an app adds to its user agent: Google, Facebook and Messenger, TikTok, LinkedIn, Snapchat, Line, Instagram, and each Android WebView. */
const IN_AN_APP = /\b(?:GSA|FBAN|FBAV|musical_ly|BytedanceWebview|LinkedInApp\]?|Snapchat|Line)\/|\bInstagram\b|; wv\)/;

/**
 * The browser to open Madison in, when this one is inside another app; else null. Google and Meta refuse their login there, and the person
 * comes to a page that cannot end. A user agent proves nothing, so the login can always be started all the same.
 */
export function browserInstead(userAgent: string): 'Safari' | 'Chrome' | 'your browser' | null {
  if (!IN_AN_APP.test(userAgent)) return null;
  if (/iPhone|iPad|iPod/.test(userAgent)) return 'Safari';
  return /Android/.test(userAgent) ? 'Chrome' : 'your browser';
}
