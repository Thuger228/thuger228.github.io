import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { useLanguage } from '@/contexts/LanguageContext';
import { pagePath } from '@/i18n/config';

const SERVICES = ['recording', 'rehearsals', 'rent', 'price'] as const;

// Links from one service page to the other three, with the same texts as on the home page (more_link_*).
const ServiceLinks = ({ current }: { current: (typeof SERVICES)[number] }) => {
  const { language, t } = useLanguage();
  return (
    <section className="pb-12 md:pb-16">
      <div className="container mx-auto px-6 max-w-5xl">
        <h2 className="text-2xl md:text-3xl font-bold text-center mb-6">{t('service_links_title')}</h2>
        <ul className="grid gap-3 md:grid-cols-3 md:gap-6">
          {SERVICES.filter((slug) => slug !== current).map((slug) => (
            <li key={slug}>
              <Link
                to={pagePath(language, slug)}
                className="group flex h-full items-center justify-between gap-3 rounded-lg border border-border bg-card p-5 text-base font-semibold transition-colors hover:border-primary"
              >
                {t(`more_link_${slug}`)}
                <ArrowRight className="w-5 h-5 shrink-0 text-primary transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
};

export default ServiceLinks;
