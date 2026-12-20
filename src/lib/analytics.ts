// Google Analytics 4 + the Google Ads tag, loaded only after the visitor accepts cookies
// (the banner is CookieBanner.tsx). Nothing from Google loads before that, so the site stays
// GDPR-friendly. Events below feed the GA4 funnels (booking, vouchers, contact).

// GA4 "Measurement ID" from analytics.google.com (Admin > Data streams). Empty = GA4 off.
export const GA4_ID = 'G-X9JLV5BX3B';
// Google Ads tag that was already on the site.
export const ADS_ID = 'AW-18156670713';

const CONSENT_KEY = 'sanctum_consent';
const PURCHASE_KEY = 'sanctum_pending_purchase';

export type Consent = 'granted' | 'denied';

type Gtag = (...args: unknown[]) => void;
declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: Gtag;
  }
}

const isBrowser = () => typeof window !== 'undefined';

export const getConsent = (): Consent | null => {
  if (!isBrowser()) return null;
  try {
    const v = localStorage.getItem(CONSENT_KEY);
    return v === 'granted' || v === 'denied' ? v : null;
  } catch {
    return null;
  }
};

let loaded = false;

// Loads gtag.js once and configures GA4 and Google Ads. Only after consent.
const loadGoogle = () => {
  if (loaded || !isBrowser()) return;
  loaded = true;
  window.dataLayer = window.dataLayer || [];
  // gtag must push the real `arguments` object, not an array.
  // eslint-disable-next-line prefer-rest-params
  window.gtag = function gtag() { window.dataLayer!.push(arguments); };
  const g = window.gtag;
  g('consent', 'default', {
    ad_storage: 'granted',
    ad_user_data: 'granted',
    ad_personalization: 'granted',
    analytics_storage: 'granted',
  });
  g('js', new Date());
  if (GA4_ID) g('config', GA4_ID);
  g('config', ADS_ID);
  const s = document.createElement('script');
  s.async = true;
  s.src = `https://www.googletagmanager.com/gtag/js?id=${GA4_ID || ADS_ID}`;
  document.head.appendChild(s);
};

// Removes Google's first-party cookies (_ga, _gid, _gcl_*) after consent is withdrawn.
const clearGoogleCookies = () => {
  const host = window.location.hostname;
  const domains = ['', host, `.${host}`, `.${host.replace(/^www\./, '')}`];
  document.cookie.split(';').forEach((c) => {
    const name = c.split('=')[0].trim();
    if (!/^(_ga|_gid|_gat|_gcl)/.test(name)) return;
    domains.forEach((d) => {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${d ? `; domain=${d}` : ''}`;
    });
  });
};

export const setConsent = (value: Consent) => {
  if (!isBrowser()) return;
  try {
    localStorage.setItem(CONSENT_KEY, value);
  } catch {
    // storage blocked: the choice lasts for this page view only
  }
  if (value === 'granted') {
    loadGoogle();
    return;
  }
  if (loaded && window.gtag) {
    window.gtag('consent', 'update', {
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      analytics_storage: 'denied',
    });
  }
  clearGoogleCookies();
};

// Called once when the app starts in the browser.
export const initAnalytics = () => {
  if (getConsent() === 'granted') loadGoogle();
};

// Sends a GA4 event. Does nothing until the visitor has accepted cookies.
export const track = (name: string, params: Record<string, unknown> = {}) => {
  if (getConsent() !== 'granted') return;
  loadGoogle();
  window.gtag?.('event', name, params);
};

type Item = { item_id: string; item_name: string; price: number; quantity?: number };

// Right before leaving for Stripe: log the checkout and remember what's being bought,
// so the purchase can be logged with its value when the visitor comes back paid.
export const trackCheckout = (kind: 'booking' | 'voucher', value: number, item: Item) => {
  const params = { currency: 'PLN', value, items: [item], checkout_type: kind };
  track('begin_checkout', params);
  try {
    sessionStorage.setItem(PURCHASE_KEY, JSON.stringify(params));
  } catch {
    // storage blocked: the purchase is still logged, without its value
  }
};

// Back from Stripe with ?paid=1. Logged once per Stripe session.
export const trackPurchase = (kind: 'booking' | 'voucher', sessionId: string | null) => {
  let params: Record<string, unknown> = { currency: 'PLN', checkout_type: kind };
  try {
    const saved = sessionStorage.getItem(PURCHASE_KEY);
    sessionStorage.removeItem(PURCHASE_KEY);
    if (saved) params = JSON.parse(saved);
  } catch {
    // keep the bare params
  }
  if (sessionId) {
    const doneKey = `sanctum_purchase_${sessionId}`;
    try {
      if (localStorage.getItem(doneKey)) return;
      localStorage.setItem(doneKey, '1');
    } catch {
      // can't dedupe: log it anyway
    }
  }
  track('purchase', { ...params, transaction_id: sessionId ?? `${kind}-${Date.now()}` });
};

// Clicks on phone, email, Instagram, map and other contact links anywhere on the site.
export const trackContactClicks = () => {
  if (!isBrowser()) return () => {};
  const onClick = (e: MouseEvent) => {
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!a) return;
    const href = a.getAttribute('href') || '';
    let method: string | null = null;
    if (href.startsWith('tel:')) method = 'phone';
    else if (href.startsWith('mailto:')) method = 'email';
    else if (/instagram\.com/.test(href)) method = 'instagram';
    else if (/wa\.me|whatsapp/.test(href)) method = 'whatsapp';
    else if (/t\.me\//.test(href)) method = 'telegram';
    else if (/linktr\.ee/.test(href)) method = 'linktree';
    else if (/google\.[a-z.]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps/.test(href)) method = 'map';
    if (method) track('contact_click', { method, page: window.location.pathname });
  };
  document.addEventListener('click', onClick, true);
  return () => document.removeEventListener('click', onClick, true);
};
