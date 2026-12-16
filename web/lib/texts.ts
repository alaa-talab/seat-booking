import type { ErrorCode } from './api';

export type Language = 'en' | 'ar';

/** Keeps "B-4-7" in order inside right-to-left text (Unicode "left-to-right isolate"). */
export const ltr = (text: string) => `⁦${text}⁩`;
const seatList = (ids: string[], comma: string) => ids.map(ltr).join(comma);

export interface Failure {
  code: ErrorCode;
  unavailable: string[];
  /** Counts down while the message is on screen. */
  secondsLeft: number;
}

const en = {
  loading: 'Loading…',
  language: 'Language',
  yourName: 'Your name',
  nameHelp: 'No account needed. Up to 50 characters.',
  start: 'Continue',
  signedInAs: 'You are',
  changeName: 'Change name',
  connectionLost: 'No connection to the server. The map may be out of date. Trying again…',

  legend: 'Seat colours',
  free: 'Free',
  held: 'Held by someone',
  booked: 'Booked',
  mine: 'Held by you',
  selected: 'Selected',
  section: (s: string) => `Section ${s}`,
  row: (n: number) => `Row ${n}`,
  freeCount: (n: number) => `${n} free`,

  chooseSeats: 'Choose seats',
  chooseHelp: (max: number) => `Select up to ${max} free seats on the map.`,
  selectedSeats: 'Selected seats',
  hold: 'Hold for 10 minutes',
  clear: 'Clear',
  tooMany: (max: number) => `You can select at most ${max} seats.`,
  seatsGone: (ids: string[]) => `No longer free: ${seatList(ids, ', ')}`,

  yourHold: 'Your hold',
  offerTitle: 'Seats for you from the waitlist',
  offerText: (ids: string[]) => `We are holding ${seatList(ids, ', ')} for you. Confirm before the time is over.`,
  timeLeft: 'Time left',
  confirm: 'Confirm',
  cancel: 'Cancel',
  holdMade: 'The seats are held for you. Confirm before the time is over.',
  holdConfirmed: 'Booked. The seats are yours.',
  holdCancelled: 'The hold is cancelled. The seats are released.',
  holdRanOut: 'Your hold has expired and the seats were released.',
  holdEndedElsewhere: 'Your hold was confirmed or cancelled in another window.',

  joinWaitlist: 'Join waitlist',
  seatsWanted: 'Seats wanted',
  position: (n: number, count: number) => `Waitlist: position ${n}, ${count} ${count === 1 ? 'seat' : 'seats'}`,
  leaveWaitlist: 'Leave',
  joined: (s: string) => `You are on the waitlist of section ${s}. Offers come when seats are released.`,
  joinedButFree: (s: string, n: number) =>
    `You are on the waitlist of section ${s}. It has ${n} free seats right now: you can also hold them directly.`,
  left: 'You left the waitlist.',

  bookings: 'Your bookings',
  noBookings: 'No confirmed seats yet.',
  dismiss: 'Close message',

  error: ({ code, unavailable, secondsLeft }: Failure): string =>
    ({
      INVALID_REQUEST: 'The request was not valid. Check your selection and try again.',
      EVENT_NOT_FOUND: 'This event does not exist.',
      SEAT_UNAVAILABLE: `These seats are not free any more: ${seatList(unavailable, ', ')}. Nothing was held.`,
      ACTIVE_HOLD_EXISTS: 'You already have an active hold. Confirm or cancel it first.',
      IDEMPOTENCY_KEY_REUSED: 'This request was already used for something else. Please try again.',
      RATE_LIMITED:
        secondsLeft > 0
          ? `Too many hold requests. You can try again in ${secondsLeft} ${secondsLeft === 1 ? 'second' : 'seconds'}.`
          : 'You can try again now.',
      HOLD_NOT_FOUND: 'This hold was not found.',
      HOLD_EXPIRED: 'Too late: the hold has expired and the seats were released.',
      HOLD_NOT_ACTIVE: 'This hold is not active any more. It was already confirmed, cancelled or expired.',
      ALREADY_ON_WAITLIST: 'You are already on the waitlist of this section.',
      WAITLIST_ENTRY_NOT_FOUND: 'This waitlist entry was not found.',
      WAITLIST_ENTRY_NOT_WAITING: 'You already got an offer for this entry. Cancel the hold instead.',
      SERVICE_UNAVAILABLE: 'The service is busy. Please try again in a moment.',
      INTERNAL_ERROR: 'Something went wrong on our side. Please try again.',
      NETWORK: 'No answer from the server. Check your connection and try again.',
    })[code] ?? 'Something went wrong. Please try again.',
};

export type Texts = typeof en;

// Counts are written as "label: number", which avoids the six Arabic plural forms.
const ar: Texts = {
  loading: 'جارٍ التحميل…',
  language: 'اللغة',
  yourName: 'اسمك',
  nameHelp: 'لا حاجة إلى حساب. 50 حرفًا كحد أقصى.',
  start: 'متابعة',
  signedInAs: 'أنت',
  changeName: 'تغيير الاسم',
  connectionLost: 'لا يوجد اتصال بالخادم. قد لا تكون الخريطة محدّثة. نحاول مرة أخرى…',

  legend: 'ألوان المقاعد',
  free: 'متاح',
  held: 'محجوز مؤقتًا لشخص آخر',
  booked: 'محجوز نهائيًا',
  mine: 'محجوز مؤقتًا لك',
  selected: 'محدّد',
  section: (s) => `القسم ${ltr(s)}`,
  row: (n) => `الصف ${n}`,
  freeCount: (n) => `المتاح: ${n}`,

  chooseSeats: 'اختر المقاعد',
  chooseHelp: (max) => `حدّد مقاعد متاحة على الخريطة، والحد الأقصى ${max}.`,
  selectedSeats: 'المقاعد المحدّدة',
  hold: 'حجز مؤقت لمدة 10 دقائق',
  clear: 'مسح',
  tooMany: (max) => `الحد الأقصى للمقاعد المحدّدة هو ${max}.`,
  seatsGone: (ids) => `لم تعد متاحة: ${seatList(ids, '، ')}`,

  yourHold: 'حجزك المؤقت',
  offerTitle: 'مقاعد لك من قائمة الانتظار',
  offerText: (ids) => `نحتفظ لك بالمقاعد ${seatList(ids, '، ')}. أكّد الحجز قبل انتهاء الوقت.`,
  timeLeft: 'الوقت المتبقي',
  confirm: 'تأكيد',
  cancel: 'إلغاء',
  holdMade: 'المقاعد محجوزة لك مؤقتًا. أكّد الحجز قبل انتهاء الوقت.',
  holdConfirmed: 'تم الحجز. المقاعد لك.',
  holdCancelled: 'أُلغي الحجز المؤقت وأصبحت المقاعد متاحة.',
  holdRanOut: 'انتهت مدة حجزك المؤقت ولم تعد المقاعد محجوزة لك.',
  holdEndedElsewhere: 'تم تأكيد حجزك المؤقت أو إلغاؤه في نافذة أخرى.',

  joinWaitlist: 'انضم إلى قائمة الانتظار',
  seatsWanted: 'عدد المقاعد المطلوبة',
  position: (n, count) => `قائمة الانتظار: ترتيبك ${n}، عدد المقاعد: ${count}`,
  leaveWaitlist: 'مغادرة',
  joined: (s) => `أنت في قائمة انتظار القسم ${ltr(s)}. تصلك العروض عندما تتوفر مقاعد.`,
  joinedButFree: (s, n) =>
    `أنت في قائمة انتظار القسم ${ltr(s)}. المقاعد المتاحة فيه الآن: ${n}، ويمكنك حجزها مباشرة.`,
  left: 'غادرت قائمة الانتظار.',

  bookings: 'حجوزاتك',
  noBookings: 'لا توجد مقاعد مؤكدة بعد.',
  dismiss: 'إغلاق الرسالة',

  error: ({ code, unavailable, secondsLeft }) =>
    ({
      INVALID_REQUEST: 'الطلب غير صالح. راجع اختيارك وحاول مرة أخرى.',
      EVENT_NOT_FOUND: 'هذه الفعالية غير موجودة.',
      SEAT_UNAVAILABLE: `هذه المقاعد لم تعد متاحة: ${seatList(unavailable, '، ')}. لم يُحجز أي مقعد.`,
      ACTIVE_HOLD_EXISTS: 'لديك حجز مؤقت نشط. أكّده أو ألغه أولًا.',
      IDEMPOTENCY_KEY_REUSED: 'استُخدم هذا الطلب من قبل لغرض آخر. حاول مرة أخرى.',
      RATE_LIMITED:
        secondsLeft > 0
          ? `طلبات كثيرة جدًا. يمكنك المحاولة مرة أخرى بعد (بالثواني): ${secondsLeft}`
          : 'يمكنك المحاولة الآن.',
      HOLD_NOT_FOUND: 'لم يُعثر على هذا الحجز المؤقت.',
      HOLD_EXPIRED: 'فات الأوان: انتهت مدة الحجز المؤقت ولم تعد المقاعد محجوزة لك.',
      HOLD_NOT_ACTIVE: 'لم يعد هذا الحجز المؤقت نشطًا. فقد تم تأكيده أو إلغاؤه أو انتهت مدته.',
      ALREADY_ON_WAITLIST: 'أنت بالفعل في قائمة انتظار هذا القسم.',
      WAITLIST_ENTRY_NOT_FOUND: 'لم يُعثر على طلب الانتظار هذا.',
      WAITLIST_ENTRY_NOT_WAITING: 'وصلك عرض لهذا الطلب من قبل. ألغِ الحجز المؤقت بدلًا من ذلك.',
      SERVICE_UNAVAILABLE: 'الخدمة مشغولة. حاول مرة أخرى بعد قليل.',
      INTERNAL_ERROR: 'حدث خطأ من جهتنا. حاول مرة أخرى.',
      NETWORK: 'لا يوجد رد من الخادم. تحقق من اتصالك وحاول مرة أخرى.',
    })[code] ?? 'حدث خطأ. حاول مرة أخرى.',
};

export const TEXTS: Record<Language, Texts> = { en, ar };
