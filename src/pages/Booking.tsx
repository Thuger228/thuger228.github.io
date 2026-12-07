import SEO from '@/components/SEO';
import BookingForm from '@/components/BookingForm';
import PageContent, { PageHeader, pageFaqJsonLd } from '@/components/PageContent';
import { Link } from 'react-router-dom';
import { ArrowRight, Gift } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useBookingCopy, useBookingGiftCopy } from '@/i18n/content/booking';
import studioPhoto from '@/assets/gallery/recording-studio-sm.webp';
import { useLanguage } from '@/contexts/LanguageContext';
import { pagePath, pageUrl } from '@/i18n/config';

const Booking = () => {
  const { language, t } = useLanguage();
  const { page, form } = useBookingCopy();
  const gift = useBookingGiftCopy();
  const url = pageUrl(language, 'booking');
  const hourPrice = (price: number, description?: string) => ({
    '@type': 'Offer',
    ...(description ? { description } : {}),
    priceCurrency: 'PLN',
    price: String(price),
    priceSpecification: { '@type': 'UnitPriceSpecification', price, priceCurrency: 'PLN', unitCode: 'HUR' },
  });

  // The rehearsal room and recording are booked and paid online; mixing is a request form.
  const rehearsalJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Service',
    name: page.h1,
    serviceType: 'Rehearsal room rental',
    provider: { '@id': 'https://sanctum-sa.com/#localbusiness' },
    areaServed: { '@type': 'City', name: 'Warszawa' },
    url,
    hoursAvailable: {
      '@type': 'OpeningHoursSpecification',
      dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
      opens: '09:00',
      closes: '23:59',
    },
    offers: [hourPrice(60, form.kind_band), hourPrice(50, form.kind_drums), hourPrice(50, form.kind_vocal)],
    potentialAction: {
      '@type': 'ReserveAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: url,
        inLanguage: language,
        actionPlatform: ['https://schema.org/DesktopWebPlatform', 'https://schema.org/MobileWebPlatform'],
      },
      result: { '@type': 'Reservation', name: page.h1 },
    },
  };

  const recordingJsonLd = {
    ...rehearsalJsonLd,
    name: `${page.h1}: ${t('price_recording_name')}`,
    serviceType: 'Music recording studio session',
    offers: [hourPrice(120)],
  };

  return (
    <div className="min-h-screen pt-16 md:pt-20">
      <SEO
        title={page.title}
        description={page.desc}
        page="booking"
        jsonLd={[rehearsalJsonLd, recordingJsonLd, pageFaqJsonLd(page.faq)]}
      />
      <section className="pt-12 md:pt-20">
        <div className="container mx-auto px-6">
          <PageHeader page={page} />
          <div className="max-w-3xl mx-auto">
            <BookingForm />
            {/* Gift voucher banner: photo on the left, short pitch and a button to the /voucher/ page. */}
            <div className="mt-6 bg-card border border-border rounded-lg overflow-hidden sm:grid sm:grid-cols-[240px_1fr] md:grid-cols-[280px_1fr]">
              <img
                src={studioPhoto}
                alt={gift.alt}
                loading="lazy"
                className="w-full h-48 sm:h-full object-cover"
              />
              <div className="p-6 md:p-8 flex flex-col justify-center">
                <h2 className="text-2xl md:text-3xl font-bold mb-3">{gift.title}</h2>
                <p className="text-muted-foreground mb-6">{gift.text}</p>
                <Button asChild size="lg" className="self-start">
                  <Link to={pagePath(language, 'voucher')}>
                    <Gift className="mr-2 w-5 h-5" />
                    {gift.button}
                    <ArrowRight className="ml-2 w-5 h-5" />
                  </Link>
                </Button>
              </div>
            </div>
          </div>
        </div>
      </section>
      <PageContent page={page} />
    </div>
  );
};

export default Booking;
