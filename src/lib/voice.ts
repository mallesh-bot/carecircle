/**
 * Voice reminder calls to the elder. Pure functions that build TwiML (Twilio's
 * XML call script) in the elder's language, so they're easy to test.
 *
 * Flow: CareCircle calls the elder at dose time → "It's time for your
 * Metformin. After you take it, press 1." → pressing 1 marks the dose as
 * taken for the whole family to see. No smartphone needed.
 */
import { SPEECH_LANG } from "./speech";
import type { Language } from "./validation";

interface CallPhrases {
  prompt: (name: string, medicine: string, dosage: string) => string;
  pressOne: string;
  thanks: string;
  noAnswer: string;
  unknownKey: string;
  expired: string;
}

const en: CallPhrases = {
  prompt: (n, m, d) => `Namaste ${n}. This is CareCircle. It is time for your medicine: ${m}${d ? `, ${d}` : ""}.`,
  pressOne: "After you take it, please press 1.",
  thanks: "Thank you. I have told your family that you took your medicine. Take care.",
  noAnswer: "That's okay. Your family will check in with you. Goodbye.",
  unknownKey: "Sorry, please press 1 after you take your medicine.",
  expired: "This reminder has already been taken care of. Goodbye.",
};

const hi: CallPhrases = {
  prompt: (n, m, d) => `नमस्ते ${n}. केयर सर्कल से बोल रहे हैं. आपकी दवा का समय हो गया है: ${m}${d ? `, ${d}` : ""}.`,
  pressOne: "दवा लेने के बाद, कृपया 1 दबाइए.",
  thanks: "धन्यवाद. मैंने आपके परिवार को बता दिया है कि आपने दवा ले ली. अपना ख्याल रखिए.",
  noAnswer: "कोई बात नहीं. आपका परिवार आपसे बात करेगा. नमस्ते.",
  unknownKey: "माफ़ कीजिए, दवा लेने के बाद 1 दबाइए.",
  expired: "यह रिमाइंडर पहले ही पूरा हो चुका है. नमस्ते.",
};

const te: CallPhrases = {
  prompt: (n, m, d) => `నమస్కారం ${n}. కేర్ సర్కిల్ నుండి మాట్లాడుతున్నాము. మీ మందు సమయం అయింది: ${m}${d ? `, ${d}` : ""}.`,
  pressOne: "మందు వేసుకున్న తర్వాత, దయచేసి 1 నొక్కండి.",
  thanks: "ధన్యవాదాలు. మీరు మందు వేసుకున్నారని మీ కుటుంబానికి చెప్పాను. జాగ్రత్తగా ఉండండి.",
  noAnswer: "పర్వాలేదు. మీ కుటుంబం మీతో మాట్లాడుతుంది. నమస్కారం.",
  unknownKey: "క్షమించండి, మందు వేసుకున్న తర్వాత 1 నొక్కండి.",
  expired: "ఈ రిమైండర్ ఇప్పటికే పూర్తయింది. నమస్కారం.",
};

/** Native call scripts exist for English, Hindi and Telugu; other languages use English words with an Indian voice. */
export function callPhrasesFor(language: Language): { phrases: CallPhrases; language: Language } {
  if (language === "hi") return { phrases: hi, language };
  if (language === "te") return { phrases: te, language };
  return { phrases: en, language: "en" };
}

const escapeXml = (s: string) =>
  s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);

function say(text: string, language: Language): string {
  const tag = SPEECH_LANG[language];
  return `<Say language="${tag}" voice="Google.${tag}-Standard-A">${escapeXml(text)}</Say>`;
}

const doc = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;

export interface DoseCall {
  elderName: string;
  medicationName: string;
  dosage: string;
  language: Language;
}

/** First script: read the reminder and wait for a key press (asked twice). */
export function doseCallTwiml(call: DoseCall, actionUrl: string): string {
  const { phrases, language } = callPhrasesFor(call.language);
  const gather =
    `<Gather numDigits="1" timeout="8" action="${escapeXml(actionUrl)}" method="POST">` +
    say(phrases.prompt(call.elderName, call.medicationName, call.dosage), language) +
    `<Pause length="1"/>` +
    say(phrases.pressOne, language) +
    `</Gather>`;
  // If nothing is pressed, repeat once, then hang up politely.
  return doc(gather + gather.replace(say(phrases.prompt(call.elderName, call.medicationName, call.dosage), language), "") + say(phrases.noAnswer, language));
}

/** Script after a key press. */
export function doseResponseTwiml(language: Language, outcome: "taken" | "unknown" | "expired", retryUrl?: string): string {
  const { phrases, language: lang } = callPhrasesFor(language);
  if (outcome === "taken") return doc(say(phrases.thanks, lang));
  if (outcome === "expired") return doc(say(phrases.expired, lang));
  const retry = retryUrl
    ? `<Gather numDigits="1" timeout="8" action="${escapeXml(retryUrl)}" method="POST">${say(phrases.unknownKey, lang)}</Gather>`
    : say(phrases.unknownKey, lang);
  return doc(retry + say(phrases.noAnswer, lang));
}

export const TWIML_HEADERS = { "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store" } as const;
