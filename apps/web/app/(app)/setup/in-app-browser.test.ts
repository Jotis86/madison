import { describe, expect, it } from 'vitest';

import { browserInstead } from './in-app-browser';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const PIXEL = 'Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP4A.250105.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0';
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko)';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)';

describe('the browser to open Madison in', () => {
  it.each([
    ['Safari on an iPhone', `${IPHONE} Version/18.1 Mobile/15E148 Safari/604.1`],
    ['Chrome on an iPhone', `${IPHONE} CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1`],
    ['Firefox on an iPhone', `${IPHONE} FxiOS/133.0 Mobile/15E148 Safari/605.1.15`],
    ['Edge on an iPhone', `${IPHONE} Version/18.0 EdgiOS/131.0.2903.48 Mobile/15E148 Safari/604.1`],
    ['Madison on the home screen of an iPhone', `${IPHONE} Mobile/15E148`],
    ['Chrome on Android, and Madison installed with it', `${ANDROID} Chrome/131.0.0.0 Mobile Safari/537.36`],
    ['Samsung Internet', `${ANDROID} SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36`],
    ['Firefox on Android', 'Mozilla/5.0 (Android 15; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0'],
    ['Edge on Android', `${ANDROID} Chrome/131.0.0.0 Mobile Safari/537.36 EdgA/131.0.0.0`],
    [
      'Safari on a Mac',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    ],
    ['Chrome on a Mac', `${MAC} Chrome/131.0.0.0 Safari/537.36`],
    [
      'Edge on Windows',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
    ],
    ['Firefox on Linux', 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0'],
    ['no user agent', ''],
  ])('is this one: %s', (_name, userAgent) => {
    expect(browserInstead(userAgent)).toBeNull();
  });

  it.each([
    ['Instagram on an iPhone', `${IPHONE} Mobile/22B83 Instagram 361.0.0.35.82 (iPhone16,1; iOS 18_1; en_US; scale=3.00)`, 'Safari'],
    ['Facebook on an iPhone', `${IPHONE} Mobile/22B83 [FBAN/FBIOS;FBAV/493.0.0.50.101;FBBV/667417838;FBDV/iPhone16,1]`, 'Safari'],
    [
      'Facebook on an iPad',
      'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 [FBAN/FBIOS;FBAV/493.0]',
      'Safari',
    ],
    ['the Google app on an iPhone', `${IPHONE} GSA/345.0.698590000 Mobile/15E148 Safari/604.1`, 'Safari'],
    ['TikTok on an iPhone', `${IPHONE} Mobile/22B83 musical_ly_37.1.0 JsSdk/2.0 NetType/WIFI BytedanceWebview/d8a21c6`, 'Safari'],
    ['LinkedIn on an iPhone', `${IPHONE} Mobile/22B83 [LinkedInApp]/9.30.2264`, 'Safari'],
    ['LinkedIn on an iPhone, with no brackets', `${IPHONE} Mobile/22B83 LinkedInApp/9.30.2264`, 'Safari'],
    ['Snapchat on an iPhone', `${IPHONE} Mobile/22B83 Snapchat/13.17.0.42 (like Safari/8619.2.8, panda)`, 'Safari'],
    ['Line on an iPhone', `${IPHONE} Mobile/15E148 Safari Line/14.19.2`, 'Safari'],
    [
      'Instagram on Android',
      `${PIXEL} Chrome/131.0.6778.81 Mobile Safari/537.36 Instagram 361.0.0.46.88 Android (35/15; 420dpi)`,
      'Chrome',
    ],
    ['Facebook on Android', `${PIXEL} Chrome/131.0.6778.81 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/493.0.0.61.88;]`, 'Chrome'],
    [
      'Facebook on Android, with no mark of a WebView',
      `${ANDROID} Chrome/131.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/493.0.0.61.88;]`,
      'Chrome',
    ],
    ['the Google app on Android', `${ANDROID} Chrome/131.0.0.0 Mobile Safari/537.36 GSA/15.47.41.29.arm64`, 'Chrome'],
    ['TikTok on Android', `${PIXEL} Chrome/131.0.6778.81 Mobile Safari/537.36 trill_370104 BytedanceWebview/d8a21c6`, 'Chrome'],
    ['any other app on Android', `${PIXEL} Chrome/131.0.6778.81 Mobile Safari/537.36`, 'Chrome'],
    ['an app that asks for the desktop page', `${MAC.replace('537.36', '605.1.15')} [FBAN/FBIOS;FBAV/493.0]`, 'your browser'],
  ])('is another one: %s', (_name, userAgent, browser) => {
    expect(browserInstead(userAgent)).toBe(browser);
  });
});
