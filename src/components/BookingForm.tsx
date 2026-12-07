import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { be, enGB, pl, ru, uk } from 'date-fns/locale';
import { ArrowLeft, CalendarDays, Check, CheckCircle2, Clock, CreditCard, Loader2, Send } from 'lucide-react';
import { useLanguage } from '@/contexts/LanguageContext';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Input } from '@/components/ui/input';
import PhoneInput, { isValidPhone } from '@/components/PhoneInput';
import PaymentLoader from '@/components/PaymentLoader';
import { useFormsCopy } from '@/i18n/content/forms';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/hooks/use-toast';
import { LANGUAGES, Language, pagePath } from '@/i18n/config';
import { useBookingCopy } from '@/i18n/content/booking';
import {
  BOOKING_EMAIL_ENDPOINT,
  BOOKING_SERVICES,
  BOOK_AHEAD_DAYS,
  BookingServiceId,
  MIN_NOTICE_MINUTES,
  OPENING_HOURS,
  BookingOption,
  BookingOptionId,
  MIN_RECORDING_HOURS_DRUMS,
  REHEARSAL_KINDS,
  RehearsalKind,
  ROOMS,
  RoomId,
  SERVICE_OPTIONS,
  SLOT_STEP_MINUTES,
  STRIPE_LOCALES,
  STUDIO_TIME_ZONE,
} from '@/data/booking';
import { TakenSlot, confirmPayment, fetchTakenSlots, holdSlot, notifyStudio, releaseHold } from '@/lib/bookingApi';

// Remembers the visitor's language across the Stripe round trip. The backend now returns each visitor
// to their own language's page; this still covers a return to the Polish /booking/?paid=1.
const RETURN_LANG_KEY = 'sanctum_booking_lang';
// The booking this visitor is paying for on Stripe, so its hold can be freed if they come back with the
// browser's Back button instead of Stripe's own back link.
const PENDING_KEY = 'sanctum_booking_pending';
const takePending = () => {
  try {
    const ref = sessionStorage.getItem(PENDING_KEY);
    sessionStorage.removeItem(PENDING_KEY);
    return ref;
  } catch {
    return null;
  }
};

const DATE_LOCALES = { pl, en: enGB, uk, be, ru };

// Each calendar's busy times are kept apart: recording and the rehearsal room on floor -1 (one calendar,
// separate rooms), and floor 2 (its own calendar, vocal-only rehearsals).
type CalKey = BookingServiceId | 'rehearsal_floor2';
const fetchFor = (key: CalKey, from: string, to: string) =>
  key === 'rehearsal_floor2' ? fetchTakenSlots('rehearsal', from, to, 'floor2') : fetchTakenSlots(key, from, to);
const INTL_LOCALES: Record<Language, string> = { pl: 'pl-PL', en: 'en-GB', uk: 'uk-UA', be: 'be-BY', ru: 'ru-RU' };

const schema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().email().max(255),
  phone: z.string().trim().max(50).refine(isValidPhone),
  notes: z.string().trim().max(2000),
});

// ---- dates and times (all in studio time; dates as 'YYYY-MM-DD', times as minutes after midnight) ----

const pad = (n: number) => String(n).padStart(2, '0');
const isoFromDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dateFromIso = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const addDays = (iso: string, days: number) => {
  const d = dateFromIso(iso);
  d.setDate(d.getDate() + days);
  return isoFromDate(d);
};
const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
const formatMinutes = (min: number) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

const studioNow = () => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: STUDIO_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value])
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
};

interface Slot {
  start: number;
  taken: boolean;
}

// Every start time on a day that fits the session inside opening hours and after the notice period.
const slotsForDay = (iso: string, durationMin: number, taken: TakenSlot[], now: { date: string; minutes: number }): Slot[] => {
  const hours = OPENING_HOURS[dateFromIso(iso).getDay()];
  if (!hours || iso < now.date) return [];
  const [open, close] = hours.map(toMinutes);
  // Minimum notice, carried into tomorrow when it runs past midnight.
  const earliest =
    iso === now.date ? now.minutes + MIN_NOTICE_MINUTES : iso === addDays(now.date, 1) ? now.minutes + MIN_NOTICE_MINUTES - 1440 : 0;
  const busy = taken.filter((t) => t.booking_date === iso);
  const slots: Slot[] = [];
  for (let start = open; start + durationMin <= close; start += SLOT_STEP_MINUTES) {
    if (start < earliest) continue;
    const end = start + durationMin;
    slots.push({ start, taken: busy.some((b) => b.start_minute < end && start < b.start_minute + b.duration_minutes) });
  }
  return slots;
};

// Stripe's client_reference_id allows letters, digits, "-" and "_" only (max 200 chars).
const bookingReference = (service: BookingServiceId, date?: string, start?: number, quantity = 1) =>
  [
    'SS',
    service,
    date?.replace(/-/g, ''),
    start === undefined ? undefined : formatMinutes(start).replace(':', ''),
    `${quantity}x`,
    Math.random().toString(36).slice(2, 6),
  ]
    .filter(Boolean)
    .join('-');

const BookingForm = () => {
  const { language, t } = useLanguage();
  const { form: c } = useBookingCopy();
  const navigate = useNavigate();

  const [serviceId, setServiceId] = useState<BookingServiceId>('rehearsal');
  const [quantity, setQuantity] = useState(1);
  const [options, setOptions] = useState<BookingOptionId[]>([]);
  // Rehearsal: who's playing, and for vocals only which floor.
  const [kind, setKind] = useState<RehearsalKind>('band');
  const [room, setRoom] = useState<RoomId>('floor2'); // Sala Góra first and preselected (studio, 2026-12-07)
  // False when the floor 2 calendar can't be read (not set up in the script yet): floor 2 is then hidden.
  const [floor2Ok, setFloor2Ok] = useState<boolean>();
  const [day, setDay] = useState<string>();
  const [start, setStart] = useState<number>();
  const [step, setStep] = useState<'pick' | 'details'>('pick');
  const [contact, setContact] = useState({ name: '', email: '', phone: '', notes: '' });
  const [now, setNow] = useState<{ date: string; minutes: number }>();
  const [busy, setBusy] = useState<Partial<Record<CalKey, { loading: boolean; slots: TakenSlot[] }>>>({});
  const [loading, setLoading] = useState(false);
  // Which step of "taking you to payment" is running (shown in the full-screen loader), and a guard
  // so a double tap can't start two bookings.
  const [payPhase, setPayPhase] = useState<0 | 1 | 2 | null>(null);
  const submittingRef = useRef(false);
  const stopLoading = () => {
    submittingRef.current = false;
    setPayPhase(null);
    setLoading(false);
  };
  const f = useFormsCopy();
  const [done, setDone] = useState<'paid' | 'requested' | null>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const timesRef = useRef<HTMLDivElement>(null);

  const service = BOOKING_SERVICES.find((s) => s.id === serviceId)!;
  // Rehearsal extras change the price; the recording "what we record" ticks cost nothing. Mixing has no
  // date or quantity: it's a request the studio answers by email or phone. Only slot bookings are paid online.
  const isRehearsal = service.id === 'rehearsal';
  const kindInfo = REHEARSAL_KINDS.find((k) => k.id === kind)!;
  // Cymbals and the double pedal are drum extras, so a vocal-only rehearsal has none.
  const serviceOptions = isRehearsal && kind === 'vocal' ? [] : SERVICE_OPTIONS[service.id] ?? [];
  const chosenOptions = serviceOptions.filter((o) => options.includes(o.id));
  const showRooms = isRehearsal && kind === 'vocal' && floor2Ok !== false;
  const activeRoom: RoomId = showRooms ? room : 'main';
  const calKey: CalKey = activeRoom === 'floor2' ? 'rehearsal_floor2' : serviceId;
  const kindPerHour = isRehearsal ? kindInfo.perHour : 0;
  const perHour = service.pricePerUnit + kindPerHour + chosenOptions.reduce((sum, o) => sum + (o.perHour ? o.price : 0), 0);
  const kindName = (k: RehearsalKind) => c[`kind_${k}`];
  const roomName = (r: RoomId) => (r === 'floor2' ? c.room_floor2 : c.room_main);
  // e.g. "Tylko wokal, Sala Góra"
  const rehearsalSummary = isRehearsal ? `${kindName(kind)}, ${roomName(activeRoom)}` : '';
  const selectKind = (k: RehearsalKind) => {
    setKind(k);
    if (k === 'vocal') setOptions([]);
    setStart(undefined);
  };
  const selectRoom = (r: RoomId) => {
    setRoom(r);
    setStart(undefined);
  };
  const fixedExtras = chosenOptions.reduce((sum, o) => sum + (o.perHour ? 0 : o.price), 0);
  const total = perHour * quantity + fixedExtras;
  const payOnline = service.needsSlot;
  const optionName = (id: BookingOptionId) => c[`opt_${id}`];
  const optionPrice = (o: BookingOption) =>
    o.group === 'record' || o.price === 0
      ? ''
      : `${o.price > 0 ? '+' : '−'}${Math.abs(o.price)} zł${o.perHour ? t('unit_hour') : ''}`;
  const optionLabel = (o: BookingOption) => (optionPrice(o) ? `${optionName(o.id)} (${optionPrice(o)})` : optionName(o.id));
  const recordParts = chosenOptions.filter((o) => o.group === 'record');
  const extraOptions = chosenOptions.filter((o) => o.group !== 'record');
  // Recording drums needs at least 2 hours: shorter durations are greyed out and the choice moves up.
  const minQuantity = service.id === 'recording' && options.includes('drums') ? MIN_RECORDING_HOURS_DRUMS : 1;
  const toggleOption = (id: BookingOptionId) => {
    const on = !options.includes(id);
    setOptions((cur) => (on ? [...cur, id] : cur.filter((o) => o !== id)));
    if (on && id === 'drums' && service.id === 'recording' && quantity < MIN_RECORDING_HOURS_DRUMS) {
      setQuantity(MIN_RECORDING_HOURS_DRUMS);
      setStart(undefined);
    }
  };
  const requestCopy = { note: c.mixing_note, label: c.describe_songs, hint: c.describe_songs_hint };
  // The free-text field: what to record for a recording session, notes for a rehearsal, the songs for mixing.
  const notesCopy =
    serviceId === 'recording'
      ? { label: c.describe_recording, hint: c.describe_recording_hint, rows: 4 }
      : service.needsSlot
        ? { label: c.notes, hint: undefined, rows: 3 }
        : { label: requestCopy.label, hint: requestCopy.hint, rows: 6 };
  const durationMin = quantity * 60;
  const serviceName = (id: BookingServiceId) =>
    t(id === 'recording' ? 'price_recording_name' : id === 'rehearsal' ? 'price_rehearsal_name' : 'price_mixing_name');
  const unitLabel = (id: BookingServiceId) =>
    BOOKING_SERVICES.find((s) => s.id === id)!.unit === 'hour' ? t('unit_hour') : t('unit_song');

  // Client-only bits (the page is pre-rendered at build time): the current date and the ?paid=1 return.
  useEffect(() => {
    setNow(studioNow());
    const params = new URLSearchParams(window.location.search);
    // Shareable links open with a service already chosen: /booking/?service=rehearsal|recording|mixing
    const wanted = params.get('service');
    if (wanted && BOOKING_SERVICES.some((s) => s.id === wanted)) setServiceId(wanted as BookingServiceId);
    const pending = takePending();
    const cancelled = params.get('cancel');
    if (cancelled) {
      // Back from Stripe without paying: free the held slot, then load busy times without it.
      navigate(pagePath(language, 'booking'), { replace: true });
      releaseHold(cancelled).finally(() => setNow(studioNow()));
      return;
    }
    if (params.get('paid') !== '1') {
      // Back from Stripe with the browser's Back button: free the slot this visitor was holding.
      if (pending) releaseHold(pending).finally(() => setNow(studioNow()));
      return;
    }
    const sessionId = params.get('session_id');
    let returnLang: string | null = null;
    try {
      returnLang = sessionStorage.getItem(RETURN_LANG_KEY);
      sessionStorage.removeItem(RETURN_LANG_KEY);
    } catch {
      // storage blocked: stay on this language
    }
    if (returnLang && returnLang !== language && (LANGUAGES as readonly string[]).includes(returnLang)) {
      navigate(`${pagePath(returnLang as Language, 'booking')}${window.location.search}`, { replace: true });
      return;
    }
    if (sessionId) confirmPayment(sessionId);
    setDone('paid');
  }, [language, navigate]);

  // Some phones restore the page from memory on Back (the pay button would still be spinning).
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      submittingRef.current = false;
      setPayPhase(null);
      setLoading(false);
      const pending = takePending();
      if (pending) releaseHold(pending).finally(() => setNow(studioNow()));
    };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  // Busy times come from the Google Apps Script backend, which takes a few seconds to answer.
  // Both rooms load as soon as the page opens, so switching service doesn't wait again, and
  // times stay hidden behind a loader until the answer arrives instead of showing as free.
  const loadBusy = useCallback(
    async (id: CalKey) => {
      if (!now) return;
      setBusy((b) => ({ ...b, [id]: { loading: true, slots: b[id]?.slots ?? [] } }));
      const slots = await fetchFor(id, now.date, addDays(now.date, BOOK_AHEAD_DAYS));
      if (id === 'rehearsal_floor2') setFloor2Ok(slots !== null);
      setBusy((b) => ({ ...b, [id]: { loading: false, slots: slots ?? [] } }));
    },
    [now]
  );

  useEffect(() => {
    BOOKING_SERVICES.filter((s) => s.needsSlot).forEach((s) => loadBusy(s.id));
    loadBusy('rehearsal_floor2');
  }, [loadBusy]);

  const loadTaken = () => {
    if (service.needsSlot) loadBusy(calKey);
  };
  const checking = service.needsSlot && (busy[calKey]?.loading ?? true);
  const taken = useMemo(() => busy[calKey]?.slots ?? [], [busy, calKey]);

  // Double check with the calendar: busy times for the chosen day are fetched again whenever the day
  // (or service) changes and again when a time is clicked, so a slot booked a minute ago never shows as free.
  const recheckDay = useCallback(async (id: CalKey, iso: string) => {
    const fresh = await fetchFor(id, iso, iso);
    if (!fresh) return null;
    const forDay = fresh.filter((t) => t.booking_date === iso);
    setBusy((b) => ({
      ...b,
      [id]: { loading: b[id]?.loading ?? false, slots: [...(b[id]?.slots ?? []).filter((t) => t.booking_date !== iso), ...forDay] },
    }));
    return forDay;
  }, []);

  const [dayChecked, setDayChecked] = useState<string>();
  const [timeChecking, setTimeChecking] = useState<number>();
  useEffect(() => {
    if (!day || !service.needsSlot) return;
    let live = true;
    setDayChecked(undefined);
    recheckDay(calKey, day).finally(() => {
      if (live) setDayChecked(`${calKey}:${day}`);
    });
    return () => {
      live = false;
    };
  }, [day, calKey, service.needsSlot, recheckDay]);
  const dayChecking = checking || (Boolean(day) && dayChecked !== `${calKey}:${day}`);

  // Keep the step that just changed in view (the details step and thank-you panel are shorter).
  const scrollTop = () => topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  useEffect(() => {
    if (done) scrollTop();
  }, [done]);
  // On every step change, bring the new step into view: the form after "Your details" or a time pick,
  // and the free times again after "Back".
  const firstStep = useRef(true);
  useEffect(() => {
    if (firstStep.current) {
      firstStep.current = false;
      return;
    }
    requestAnimationFrame(() => {
      const target = step === 'pick' && day && timesRef.current ? timesRef.current : topRef.current;
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const daySlots = useMemo(
    () => (day && now ? slotsForDay(day, durationMin, taken, now) : []),
    [day, now, durationMin, taken]
  );

  const lastDay = now ? addDays(now.date, BOOK_AHEAD_DAYS) : undefined;
  const isDayDisabled = (d: Date) => {
    if (!now || !lastDay) return true;
    const iso = isoFromDate(d);
    if (iso < now.date || iso > lastDay) return true;
    // While busy times load, only closed or past days are greyed out.
    return !slotsForDay(iso, durationMin, checking ? [] : taken, now).some((s) => !s.taken);
  };

  const formatDay = (iso: string) =>
    new Intl.DateTimeFormat(INTL_LOCALES[language], { weekday: 'long', day: 'numeric', month: 'long' }).format(dateFromIso(iso));

  const selectService = (id: BookingServiceId) => {
    setServiceId(id);
    const next = BOOKING_SERVICES.find((s) => s.id === id)!;
    setQuantity((q) => Math.min(q, next.maxQuantity));
    setOptions([]);
    setKind('band');
    setRoom('floor2');
    setStart(undefined);
  };

  const pickTime = async (slot: Slot) => {
    if (slot.taken || dayChecking || timeChecking !== undefined || !day) return;
    // The page may have been open for hours: if this time is now inside the minimum notice, refresh.
    const current = studioNow();
    if (slotsForDay(day, durationMin, [], current).every((s) => s.start !== slot.start)) {
      setNow(current);
      return;
    }
    setTimeChecking(slot.start);
    const fresh = await recheckDay(calKey, day);
    setTimeChecking(undefined);
    // null (calendar unreachable): carry on, booking checks the slot again on the server.
    if (fresh?.some((b) => b.start_minute < slot.start + durationMin && slot.start < b.start_minute + b.duration_minutes)) {
      toast({ title: c.slot_taken, variant: 'destructive' });
      return;
    }
    setStart(slot.start);
    setStep('details');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    const parsed = schema.safeParse(contact);
    if (!parsed.success || (service.needsSlot && (!day || start === undefined))) {
      const phoneOnly = !parsed.success && parsed.error.issues.every((i) => i.path[0] === 'phone');
      toast({ title: phoneOnly ? f.phone_invalid : c.error_invalid, variant: 'destructive' });
      return;
    }
    submittingRef.current = true;
    const slotDay = service.needsSlot ? day : undefined;
    const slotStart = service.needsSlot ? start : undefined;
    const reference = bookingReference(serviceId, slotDay, slotStart, quantity);
    setLoading(true);
    if (payOnline) setPayPhase(0);

    // 1. Hold the slot so nobody else can book it while this customer pays. The backend also creates
    //    the Stripe Checkout for the exact amount.
    let checkoutUrl: string | undefined;
    if (slotDay && slotStart !== undefined) {
      const hold = await holdSlot({
        reference,
        service: serviceId,
        room: activeRoom,
        date: slotDay,
        startMinute: slotStart,
        durationMinutes: durationMin,
        options: [...chosenOptions.map((o) => o.id), ...(isRehearsal && kindInfo.option ? [kindInfo.option] : [])],
        name: parsed.data.name,
        email: parsed.data.email,
        phone: parsed.data.phone,
        notes: parsed.data.notes,
        amount: total,
        checkout: payOnline,
        locale: STRIPE_LOCALES[language],
        returnPath: pagePath(language, 'booking'),
      });
      if (hold.status === 'slot_taken') {
        toast({ title: c.slot_taken, variant: 'destructive' });
        stopLoading();
        setStart(undefined);
        setStep('pick');
        loadTaken();
        return;
      }
      // Only ever send the customer to Stripe's own checkout page.
      if (hold.status === 'held' && hold.checkoutUrl?.startsWith('https://checkout.stripe.com/')) checkoutUrl = hold.checkoutUrl;
      if (payOnline && !checkoutUrl) {
        // No payment page (connection lost, calendar or Stripe error): nothing is booked or paid, so say so
        // and free the slot in case the hold went through before the answer was lost.
        releaseHold(reference);
        toast({ title: c.pay_error, variant: 'destructive' });
        stopLoading();
        return;
      }
    }

    // 2. Email the booking to the studio.
    if (checkoutUrl) setPayPhase(1);
    try {
      const res = await fetch(BOOKING_EMAIL_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          reference,
          service: serviceName(serviceId) + (rehearsalSummary ? ` (${rehearsalSummary})` : ''),
          date: slotDay ?? '-',
          start_time: slotStart === undefined ? '-' : `${formatMinutes(slotStart)}–${formatMinutes(slotStart + durationMin)}`,
          quantity: service.needsSlot ? `${quantity} × ${perHour} zł${unitLabel(serviceId)}` : '-',
          extras: chosenOptions.length ? chosenOptions.map(optionLabel).join(', ') : '-',
          total: service.needsSlot ? `${total} zł` : `to agree (from ${service.pricePerUnit} zł${unitLabel(serviceId)})`,
          name: parsed.data.name,
          email: parsed.data.email,
          phone: parsed.data.phone,
          notes: parsed.data.notes || '-',
          language,
          payment: checkoutUrl ? 'Stripe (check the Stripe Dashboard for this reference)' : 'To arrange with the customer',
          _subject: `New booking ${reference}: ${serviceName(serviceId)} - Sanctum Sound`,
          _replyto: parsed.data.email,
          _template: 'table',
          _captcha: 'false',
        }),
      });
      if (!res.ok) throw new Error('Failed');
    } catch {
      toast({ title: c.error_send, variant: 'destructive' });
      stopLoading();
      return;
    }

    // Rehearsals reach Telegram from the booking script; requests need their own message.
    if (!slotDay) {
      notifyStudio({
        kind: 'request',
        service: serviceId,
        name: parsed.data.name,
        email: parsed.data.email,
        phone: parsed.data.phone,
        notes: parsed.data.notes,
        language,
      });
    }

    if (!checkoutUrl) {
      setDone('requested');
      stopLoading();
      return;
    }

    // 3. Pay on Stripe. The reference ties the payment to the booking (the backend marks it paid).
    try {
      sessionStorage.setItem(RETURN_LANG_KEY, language);
      sessionStorage.setItem(PENDING_KEY, reference);
    } catch {
      // storage blocked: the visitor returns to the Polish page, which still shows the thank-you
    }
    // The loader stays up until the browser has left for Stripe.
    setPayPhase(2);
    window.location.href = checkoutUrl;
  };

  const resetAll = () => {
    setDone(null);
    setStep('pick');
    setDay(undefined);
    setStart(undefined);
    if (window.location.search) navigate(pagePath(language, 'booking'), { replace: true });
    loadTaken();
  };

  if (done) {
    return (
      <div ref={topRef} className="scroll-mt-28 bg-card border border-border rounded-lg p-8 md:p-10 text-center" role="status">
        <CheckCircle2 className="w-12 h-12 text-primary mx-auto mb-4" />
        <h2 className="text-2xl md:text-3xl font-bold mb-3">{done === 'paid' ? c.paid_title : service.needsSlot ? c.request_sent_title : c.ask_sent_title}</h2>
        <p className="text-muted-foreground mb-6">{done === 'paid' ? c.paid_text : service.needsSlot ? c.request_sent_text : c.ask_sent_text}</p>
        <Button variant="outline" onClick={resetAll}>
          {c.new_booking}
        </Button>
      </div>
    );
  }

  // ---- step 2: details and payment ----
  if (step === 'details') {
    return (
      <div ref={topRef} className="scroll-mt-28 bg-card border border-border rounded-lg overflow-hidden md:grid md:grid-cols-[260px_1fr]">
        <aside className="p-6 md:p-8 border-b md:border-b-0 md:border-r border-border space-y-4">
          <Button variant="ghost" size="sm" className="-ml-3" onClick={() => setStep('pick')}>
            <ArrowLeft className="w-4 h-4 mr-1" />
            {c.back}
          </Button>
          <div>
            <p className="text-sm text-muted-foreground">Sanctum Sound</p>
            <p className="text-xl font-bold">{serviceName(serviceId)}</p>
          </div>
          <ul className="space-y-2 text-sm text-muted-foreground">
            {service.needsSlot && day && start !== undefined ? (
              <>
                <li className="flex items-start gap-2">
                  <CalendarDays className="w-4 h-4 mt-0.5 shrink-0" />
                  <span className="first-letter:uppercase">{formatDay(day)}</span>
                </li>
                <li className="flex items-start gap-2">
                  <Clock className="w-4 h-4 mt-0.5 shrink-0" />
                  <span>
                    {formatMinutes(start)}–{formatMinutes(start + durationMin)} ({quantity} × {perHour} zł{unitLabel(serviceId)})
                  </span>
                </li>
                {isRehearsal && <li className="pl-6">{rehearsalSummary}</li>}
                {recordParts.length > 0 && (
                  <li className="pl-6">
                    {c.what_record}: {recordParts.map((o) => optionName(o.id).toLowerCase()).join(', ')}
                  </li>
                )}
                {extraOptions.map((o) => (
                  <li key={o.id} className="pl-6">
                    {optionLabel(o)}
                  </li>
                ))}
              </>
            ) : null}
          </ul>
          {service.needsSlot ? (
            <div className="pt-4 border-t border-border flex items-baseline justify-between">
              <span className="text-muted-foreground text-sm">{c.total}</span>
              <span className="text-2xl font-bold">{total} zł</span>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{requestCopy.note}</p>
          )}
        </aside>

        {payPhase !== null && <PaymentLoader phase={payPhase} total={total} />}
        <form onSubmit={handleSubmit} className="p-6 md:p-8 space-y-4" aria-busy={loading}>
          <h2 className="text-xl font-bold">{c.your_details}</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="booking-name">{c.name}</Label>
              <Input
                id="booking-name"
                autoComplete="name"
                value={contact.name}
                onChange={(e) => setContact({ ...contact, name: e.target.value })}
                maxLength={100}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="booking-phone">{c.phone}</Label>
              <PhoneInput
                id="booking-phone"
                value={contact.phone}
                onChange={(phone) => setContact({ ...contact, phone })}
                required
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="booking-email">{c.email}</Label>
            <Input
              id="booking-email"
              type="email"
              autoComplete="email"
              value={contact.email}
              onChange={(e) => setContact({ ...contact, email: e.target.value })}
              maxLength={255}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="booking-notes">{notesCopy.label}</Label>
            <Textarea
              id="booking-notes"
              value={contact.notes}
              onChange={(e) => setContact({ ...contact, notes: e.target.value })}
              placeholder={notesCopy.hint}
              maxLength={2000}
              rows={notesCopy.rows}
            />
          </div>
          <Button type="submit" disabled={loading} className="w-full" size="lg">
            {loading ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : payOnline ? (
              <CreditCard className="w-4 h-4 mr-2" />
            ) : (
              <Send className="w-4 h-4 mr-2" />
            )}
            {loading ? c.sending : payOnline ? `${c.pay_button} · ${total} zł` : c.ask_button}
          </Button>
          <p className="text-xs md:text-sm text-muted-foreground text-center">
            {service.needsSlot && c.confirm_note}
          </p>
        </form>
      </div>
    );
  }

  // ---- step 1: service, duration, day and time ----
  return (
    <div ref={topRef} className="scroll-mt-28 bg-card border border-border rounded-lg p-6 md:p-8 space-y-6">
      <div className="space-y-5">
        <fieldset>
          <legend className="text-sm font-medium mb-2">{c.service}</legend>
          <div className="grid gap-3 sm:grid-cols-3" role="radiogroup">
            {BOOKING_SERVICES.map((s) => (
              <button
                key={s.id}
                type="button"
                role="radio"
                aria-checked={s.id === serviceId}
                onClick={() => selectService(s.id)}
                className={`text-left rounded-lg border p-4 transition-colors touch-manipulation ${
                  s.id === serviceId ? 'border-primary bg-primary/10' : 'border-border hover:border-primary/50'
                }`}
              >
                <span className="block font-semibold">{serviceName(s.id)}</span>
                <span className="block text-sm text-muted-foreground">
                  {s.pricePerUnit} zł{unitLabel(s.id)}
                </span>
              </button>
            ))}
          </div>
        </fieldset>
        {isRehearsal && (
          <fieldset>
            <legend className="text-sm font-medium mb-2">{c.kind}</legend>
            <div className="grid gap-3 grid-cols-3" role="radiogroup">
              {REHEARSAL_KINDS.map((k) => (
                <button
                  key={k.id}
                  type="button"
                  role="radio"
                  aria-checked={k.id === kind}
                  onClick={() => selectKind(k.id)}
                  className={`text-left rounded-lg border p-3 sm:p-4 transition-colors touch-manipulation ${
                    k.id === kind ? 'border-primary bg-primary/10' : 'border-border hover:border-primary/50'
                  }`}
                >
                  <span className="block font-semibold text-sm sm:text-base">{kindName(k.id)}</span>
                  <span className="block text-sm text-muted-foreground">
                    {service.pricePerUnit + k.perHour} zł{t('unit_hour')}
                  </span>
                </button>
              ))}
            </div>
          </fieldset>
        )}
        {showRooms && (
          <fieldset>
            <legend className="text-sm font-medium mb-2">{c.room}</legend>
            <div className="grid grid-cols-2 gap-3 sm:max-w-md" role="radiogroup">
              {ROOMS.map((r) => (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  aria-checked={r === room}
                  onClick={() => selectRoom(r)}
                  className={`h-11 rounded-md border text-sm font-semibold transition-colors touch-manipulation ${
                    r === room ? 'border-primary bg-primary text-primary-foreground' : 'border-border hover:border-primary/50'
                  }`}
                >
                  {roomName(r)}
                </button>
              ))}
            </div>
          </fieldset>
        )}
        {service.needsSlot && (
          <fieldset>
            <legend className="text-sm font-medium mb-2">{c.duration}</legend>
            <div className="grid grid-cols-4 gap-2 sm:max-w-md">
              {Array.from({ length: service.maxQuantity }, (_, i) => i + 1).map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-pressed={n === quantity}
                  disabled={n < minQuantity}
                  onClick={() => {
                    setQuantity(n);
                    setStart(undefined);
                  }}
                  className={`h-11 rounded-md border text-sm font-semibold transition-colors ${
                    n === quantity
                      ? 'border-primary bg-primary text-primary-foreground'
                      : n < minQuantity
                        ? 'border-border text-muted-foreground opacity-40 cursor-not-allowed'
                        : 'border-border hover:border-primary/50'
                  }`}
                >
                  {n} {c.hour_short}
                </button>
              ))}
            </div>
            {minQuantity > 1 && <p className="mt-2 text-sm text-muted-foreground">{c.drums_min}</p>}
          </fieldset>
        )}
      </div>

      {[
        { key: 'record', legend: c.what_record, items: serviceOptions.filter((o) => o.group === 'record') },
        { key: 'extra', legend: c.extras, items: serviceOptions.filter((o) => o.group !== 'record') },
      ].map((g) => g.items.length > 0 && (
        <fieldset key={g.key}>
          <legend className="text-sm font-medium mb-2">{g.legend}</legend>
          <div className={`grid gap-3 ${g.key === 'record' ? 'grid-cols-2 sm:grid-cols-3' : 'sm:grid-cols-3'}`}>
            {g.items.map((o) => {
              const on = options.includes(o.id);
              return (
                <button
                  key={o.id}
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  onClick={() => toggleOption(o.id)}
                  className={`flex items-start gap-3 text-left rounded-md border p-3 transition-colors touch-manipulation ${
                    on ? 'border-primary bg-primary/10' : 'border-border hover:border-primary/50'
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border ${
                      on ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground'
                    }`}
                    aria-hidden="true"
                  >
                    {on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                  </span>
                  <span>
                    <span className="block font-semibold text-sm">{optionName(o.id)}</span>
                    {optionPrice(o) && <span className="block text-sm text-muted-foreground">{optionPrice(o)}</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>
      ))}

      {service.needsSlot ? (
        <div className="border-t border-border pt-6 grid gap-6 md:grid-cols-[auto_1fr]">
          <div>
            <h2 className="text-lg font-bold mb-2">{c.pick_day}</h2>
            {now ? (
              <Calendar
                mode="single"
                locale={DATE_LOCALES[language]}
                weekStartsOn={1}
                selected={day ? dateFromIso(day) : undefined}
                onSelect={(d) => {
                  setDay(d ? isoFromDate(d) : undefined);
                  setStart(undefined);
                  if (d && window.matchMedia('(max-width: 767px)').matches) {
                    requestAnimationFrame(() => timesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
                  }
                }}
                fromDate={dateFromIso(now.date)}
                toDate={lastDay ? dateFromIso(lastDay) : undefined}
                disabled={isDayDisabled}
                className="p-0"
                classNames={{
                  head_cell: 'text-muted-foreground rounded-md w-10 md:w-11 font-normal text-[0.8rem]',
                  cell: 'h-10 w-10 md:h-11 md:w-11 text-center text-sm p-0 relative',
                  day: 'h-10 w-10 md:h-11 md:w-11 p-0 rounded-full font-semibold text-primary hover:bg-primary/15 aria-selected:opacity-100',
                  day_selected: 'bg-primary !text-primary-foreground hover:bg-primary',
                  day_today: 'underline underline-offset-4',
                  day_disabled: '!text-muted-foreground opacity-40 font-normal hover:bg-transparent',
                  day_outside: 'invisible',
                }}
              />
            ) : (
              <div className="h-[320px] w-[300px] max-w-full rounded-md bg-muted/30 animate-pulse" />
            )}
          </div>

          <div ref={timesRef} className="min-w-0 scroll-mt-28">
            <h2 className="text-lg font-bold mb-2">
              {day ? <span className="first-letter:uppercase inline-block">{formatDay(day)}</span> : c.free_times}
            </h2>
            {!day ? (
              <p className="text-sm text-muted-foreground">{c.pick_day_hint}</p>
            ) : dayChecking ? (
              <div role="status" aria-live="polite">
                <p className="flex items-center gap-2 text-sm text-muted-foreground mb-3">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  {c.checking}
                </p>
                <div className="grid grid-cols-3 gap-2" aria-hidden="true">
                  {daySlots.slice(0, 9).map((slot) => (
                    <div key={slot.start} className="h-11 rounded-md bg-muted/40 animate-pulse" />
                  ))}
                </div>
              </div>
            ) : daySlots.every((s) => s.taken) ? (
              <p className="text-sm text-muted-foreground">{c.no_slots}</p>
            ) : (
              <div className="grid grid-cols-3 gap-2 md:max-h-[340px] md:overflow-y-auto md:pr-1">
                {daySlots.map((slot) => (
                  <button
                    key={slot.start}
                    type="button"
                    disabled={slot.taken || timeChecking !== undefined}
                    onClick={() => pickTime(slot)}
                    className={`h-11 rounded-md border text-sm font-semibold transition-colors ${
                      slot.taken
                        ? 'border-border text-muted-foreground line-through opacity-50 cursor-not-allowed'
                        : 'border-primary/60 text-primary hover:bg-primary hover:text-primary-foreground'
                    }`}
                    aria-label={slot.taken ? `${formatMinutes(slot.start)} (${c.taken})` : formatMinutes(slot.start)}
                  >
                    {timeChecking === slot.start ? (
                      <Loader2 className="mx-auto h-4 w-4 animate-spin" aria-label={c.checking} />
                    ) : (
                      formatMinutes(slot.start)
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="border-t border-border pt-6 flex flex-col sm:flex-row sm:items-center gap-4 justify-between">
          <p className="text-sm text-muted-foreground">{requestCopy.note}</p>
          <Button size="lg" onClick={() => setStep('details')}>
            {c.your_details}
          </Button>
        </div>
      )}
    </div>
  );
};

export default BookingForm;
