import { useLanguage } from '@/contexts/LanguageContext';
import { Speaker, Mic, Cable, Guitar } from 'lucide-react';
import SEO from '@/components/SEO';
import BookingCTA from '@/components/BookingCTA';
import ServiceLinks from '@/components/ServiceLinks';
import { pageUrl } from '@/i18n/config';
import PageContent, { PageHeader, pageFaqJsonLd } from '@/components/PageContent';
import { useCopy } from '@/i18n/content';

const Rent = () => {
  const { language, t } = useLanguage();
  const page = useCopy().rent;

  const equipment = [
    { icon: Speaker, title: t('rent_pa_title'), desc: t('rent_pa_desc') },
    { icon: Mic, title: t('rent_mics_title'), desc: t('rent_mics_desc') },
    { icon: Cable, title: t('rent_stage_title'), desc: t('rent_stage_desc') },
    { icon: Guitar, title: t('rent_recording_title'), desc: t('rent_recording_desc') },
  ];

  return (
    <div className="min-h-screen pt-16 md:pt-20">
      <SEO
        title={page.title}
        description={page.desc}
        page="rent"
        jsonLd={[
          {
            '@context': 'https://schema.org',
            '@type': 'Service',
            name: page.h1,
            serviceType: 'Music equipment rental',
            provider: { '@id': 'https://sanctum-sa.com/#localbusiness' },
            areaServed: { '@type': 'City', name: 'Warszawa' },
            url: pageUrl(language, 'rent'),
          },
          pageFaqJsonLd(page.faq),
        ]}
      />
      <section className="py-12 md:py-20 bg-gradient-to-b from-background to-card">
        <div className="container mx-auto px-6">
          <PageHeader page={page} />

          <div className="grid gap-6 md:grid-cols-2 md:gap-8 max-w-5xl mx-auto">
            {equipment.map((item, index) => (
              <div
                key={index}
                className="p-6 md:p-8 bg-card border border-border rounded-lg hover:border-primary transition-all duration-300 group"
              >
                <item.icon className="w-10 h-10 md:w-12 md:h-12 mb-3 md:mb-4 text-primary group-hover:scale-110 transition-transform" />
                <h3 className="text-xl md:text-2xl font-bold mb-2 md:mb-3">{item.title}</h3>
                <p className="text-sm md:text-base text-muted-foreground">{item.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
      <PageContent page={page} />
      <ServiceLinks current="rent" />
      <BookingCTA />
    </div>
  );
};

export default Rent;
