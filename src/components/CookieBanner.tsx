import { useEffect, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import type { Language } from '@/i18n/config';
import { Button } from '@/components/ui/button';
import { getConsent, initAnalytics, setConsent, trackContactClicks } from '@/lib/analytics';

// Footer "Cookie settings" link opens the banner again with this event.
export const OPEN_COOKIE_SETTINGS = 'sanctum:cookie-settings';
export const openCookieSettings = () => window.dispatchEvent(new Event(OPEN_COOKIE_SETTINGS));

export const cookieCopy: Record<Language, { text: string; accept: string; decline: string; settings: string }> = {
  pl: {
    text: 'Używamy plików cookie Google Analytics i Google Ads, żeby wiedzieć, jak korzystasz ze strony, i mierzyć skuteczność reklam. Możesz się zgodzić albo odmówić.',
    accept: 'Akceptuję',
    decline: 'Odrzuć',
    settings: 'Ustawienia cookie',
  },
  en: {
    text: 'We use Google Analytics and Google Ads cookies to see how the site is used and to measure our ads. You can accept or decline.',
    accept: 'Accept',
    decline: 'Decline',
    settings: 'Cookie settings',
  },
  uk: {
    text: 'Ми використовуємо файли cookie Google Analytics і Google Ads, щоб розуміти, як користуються сайтом, і оцінювати рекламу. Можна погодитися або відмовитися.',
    accept: 'Прийняти',
    decline: 'Відхилити',
    settings: 'Налаштування cookie',
  },
  be: {
    text: 'Мы выкарыстоўваем файлы cookie Google Analytics і Google Ads, каб разумець, як карыстаюцца сайтам, і ацэньваць рэкламу. Можна пагадзіцца або адмовіцца.',
    accept: 'Прыняць',
    decline: 'Адхіліць',
    settings: 'Налады cookie',
  },
  ru: {
    text: 'Мы используем файлы cookie Google Analytics и Google Ads, чтобы понимать, как пользуются сайтом, и оценивать рекламу. Можно согласиться или отказаться.',
    accept: 'Принять',
    decline: 'Отклонить',
    settings: 'Настройки cookie',
  },
};

const CookieBanner = () => {
  const { language } = useLanguage();
  const c = cookieCopy[language];
  // Hidden in the pre-rendered HTML; decided in the browser from the saved choice.
  const [open, setOpen] = useState(false);

  useEffect(() => {
    initAnalytics();
    if (getConsent() === null) setOpen(true);
    const reopen = () => setOpen(true);
    window.addEventListener(OPEN_COOKIE_SETTINGS, reopen);
    const stopClicks = trackContactClicks();
    return () => {
      window.removeEventListener(OPEN_COOKIE_SETTINGS, reopen);
      stopClicks();
    };
  }, []);

  if (!open) return null;

  const choose = (value: 'granted' | 'denied') => {
    setConsent(value);
    setOpen(false);
  };

  return (
    <div
      role="dialog"
      aria-live="polite"
      aria-label={c.settings}
      className="fixed inset-x-4 bottom-4 z-[60] mx-auto max-w-xl rounded-lg border border-border bg-card/95 backdrop-blur-sm p-4 md:p-5 shadow-2xl pb-[calc(1rem+env(safe-area-inset-bottom))] md:pb-5"
    >
      <p className="text-sm text-muted-foreground leading-relaxed">{c.text}</p>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <Button variant="outline" onClick={() => choose('denied')}>
          {c.decline}
        </Button>
        <Button onClick={() => choose('granted')}>{c.accept}</Button>
      </div>
    </div>
  );
};

export default CookieBanner;
