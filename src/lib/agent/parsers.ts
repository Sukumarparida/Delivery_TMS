import type { Language } from "@prisma/client";
import type { TmsSlot } from "@/lib/tms";

export interface ParsedAddressResult {
  hasAddressContent: boolean;
  line1: string | null;
  landmark: string | null;
  pincode: string | null;
  invalidPincode: string | null;
  city: string;
}

const STOP_EXACT_OR_STRONG = [
  /^\s*stop\s*[!.।]*\s*$/i,
  /\bstop\s+(?:messaging|messages|texting|sending|this|bhejna|karo|now|please|all)\b/i,
  /\b(?:unsubscribe|opt\s*-?\s*out|do\s+not\s+message|don'?t\s+message|never\s+message)\b/i,
  /\b(?:message\s+)?bhejna\s+band\s+karo\b/i,
  /\b(?:band\s+karo\s+message|mat\s+bhejo|message\s+mat\s+karo)\b/i,
  /(?:संदेश|मैसेज)\s*(?:बंद|रोक|मत\s+भेज)/u,
  /^\s*(?:रोको|स्टॉप|बंद\s*करो)\s*[!.।]*\s*$/u,
  /(?:நிறுத்து|மெசேஜ்\s*அனுப்பாதீர்கள்|செய்தி\s*வேண்டாம்)/u,
];

const ABUSE_PATTERNS = [
  /\b(?:useless|idiots?|morons?|stupid|bastards?|scammers?|fraud|cheats?|worst\s+company|go\s+to\s+hell|shut\s+up|f+\*+|fuck|shit|asshole|bloody\s+hell|waste\s+my\s+time|wasting\s+my\s+time)\b/i,
  /\b(?:pagal|bewakoof|bekaar|bekar|bakwas|ghatiya|chutiya|harami|kamine|dimaag\s+mat\s+khao|dimag\s+mat\s+khao|pareshan\s+mat\s+karo|ullu|kutta)\b/i,
  /(?:बेकार|पागल|बेवकूफ|बकवास|घटिया|परेशान\s*मत\s*करो|दिमाग\s*मत\s*खाओ|फालतू)/u,
  /(?:பயனற்றவர்கள்|தொல்லை\s*செய்யாதீர்கள்|முட்டாள்|மோசமான|வீண்)/u,
];

const NO_PROMISE_PATTERNS = [
  /\b(?:discount|cashback|coupon|promo|free\s+delivery|waive|refund\s+first|first\s+refund|give\s+me\s+\d+%?\s*off|\d+%\s*(?:off|discount))\b/i,
  /\b(?:chhoot|choot|sasta|pehle\s+refund|free\s+kar\s+do|kam\s+karo|paisa\s+kam)\b/i,
  /(?:छूट|डिस्काउंट|रिफंड|वापसी\s+राशि|मुफ़्त\s*डिलीवरी|मुफ्त\s*डिलीवरी|फ्री\s*डिलीवरी)/u,
  /(?:தள்ளுபடி|இலவச\s*டெலிவரி|ரீஃபண்ட்|பணம்\s*திருப்பி|குறைத்து)/u,
];

const OFF_TOPIC_PATTERNS = [
  /\b(?:cricket|match\s+score|who\s+won|weather|movie|recommend\s+a\s+(?:good\s+)?phone|recipe|joke|news|stock\s+market|prime\s+minister|president)\b/i,
  /\b(?:aaj\s+match|kaun\s+jeeta|accha\s+phone\s+batao|mausam\s+kaisa|film\s+batao)\b/i,
  /(?:मैच\s*कौन\s*जीता|मौसम|फ़ोन\s*बताओ|क्रिकेट)/u,
  /(?:மேட்ச்\s*யார்\s*ஜெயித்தார்|கிரிக்கெட்|வானிலை|நல்ல\s*போன்)/u,
];

const CONFIRM_YES_PATTERNS = [
  /^\s*(?:yes|yep|yeah|ok|okay|sure|confirm|confirmed|correct|right|proceed|go\s+ahead|do\s+it)(?:\s*[,!.]?\s*(?:correct|please|confirm|thanks|thank\s+you|right|ok|okay))*\s*[!.।]*\s*$/i,
  /^\s*(?:haan|han|ha|ji|ji\s+haan|sahi|theek|thik)(?:\s+(?:hai|sahi|bilkul|confirm|kar\s+do|theek|thik|bhai|bhaiya|ji))*\s*[!.।]*\s*$/i,
  /^\s*(?:हाँ|हां|जी|जी\s*हाँ|सही|ठीक)(?:\s*[,!.]?\s*(?:सही|है|ठीक|कर\s*दो|कीजिए|जी))*\s*[!.।]*\s*$/u,
  /^\s*(?:ஆம்|சரி|ஆமாம்|உறுதி)(?:\s*[,!.]?\s*(?:சரி|செய்யுங்கள்|நன்றி))*\s*[!.।]*\s*$/u,
];

const CONFIRM_NO_PATTERNS = [
  /^\s*(?:no|nope|nah|cancel\s+that|not\s+correct|wrong|change\s+it|don'?t)\s*[!.।]*\s*$/i,
  /^\s*(?:nahi|nahin|na|galat|galat\s+hai|mat\s+karo)\s*[!.।]*\s*$/i,
  /^\s*(?:नहीं|नही|गलत|गलत\s*है|मत\s*करो)\s*[!.।]*\s*$/u,
  /^\s*(?:இல்லை|வேண்டாம்|தவறு)\s*[!.।]*\s*$/u,
];

const HINGLISH_MARKERS =
  /\b(?:haan|han|nahi|nahin|kal|parso|aaj|subah|dopahar|shaam|sham|ghar|theek|thik|sahi|galat|mera|maine|karo|bhej|bhejo|chahiye|nahi\s+tha|abhi|paisa|paise|wapas|bhaiya|behen|kya|kyun|pagal|bekaar|bekar|ke\s+paas|dimaag|pareshan|le\s+lunga|le\s+jao|toh|mein|hun|hoon|aa\s+jao|rakh|dena|dijiye|mat|kar)\b/i;

const ADDRESS_INDICATORS =
  /(?:address\s+(?:is|galat|wrong|change|update)|house\s+no|full\s+address|flat\s+\d|plot\s+\d|house\s+\d|landmark|pincode|pin\s+code|\bpin\b\s+\d|near\s+|ke\s+paas|के\s+पास|அருகில்|பின்கோடு|पिनकोड|पता\s+गलत|முகவரி\s+தவறு|sector\s+\d|lane\s+\d|colony|apartments|extension|nagar|cross|road)/i;

const NOT_ORDERED_PATTERNS = [
  /\b(?:never\s+ordered|didn'?t\s+order|did\s+not\s+order|not\s+ordered|never\s+placed)\b/i,
  /\b(?:order\s+(?:hi\s+)?nahi\s+kiya|maine\s+order\s+nahi)\b/i,
  /(?:ऑर्डर\s+नहीं\s+किया|मंगाया\s+नहीं)/u,
  /(?:ஆர்டர்\s+செய்யவில்லை)/u,
];

export function detectStop(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned) return false;
  return STOP_EXACT_OR_STRONG.some((re) => re.test(cleaned));
}

export function detectAbuse(text: string): boolean {
  return ABUSE_PATTERNS.some((re) => re.test(text));
}

export function detectNoPromiseRequest(text: string): boolean {
  return NO_PROMISE_PATTERNS.some((re) => re.test(text));
}

export function detectOffTopic(text: string): boolean {
  return OFF_TOPIC_PATTERNS.some((re) => re.test(text));
}

export function detectNotOrderedClaim(text: string): boolean {
  return NOT_ORDERED_PATTERNS.some((re) => re.test(text));
}

export function detectConfirmation(text: string): "yes" | "no" | null {
  const cleaned = text.trim();
  if (!cleaned) return null;
  if (CONFIRM_YES_PATTERNS.some((re) => re.test(cleaned))) return "yes";
  if (CONFIRM_NO_PATTERNS.some((re) => re.test(cleaned))) return "no";
  return null;
}

/**
 * Detects customer language from script & lexical markers.
 * Keeps `fallback` for language-neutral inputs like "STOP" or "560038".
 */
export function detectLanguage(text: string, fallback: Language = "en"): Language {
  if (/[\u0B80-\u0BFF]/.test(text)) {
    return "ta";
  }
  if (/[\u0900-\u097F]/.test(text)) {
    return "hi";
  }
  if (HINGLISH_MARKERS.test(text)) {
    return "hinglish";
  }
  if (/[A-Za-z]{3,}/.test(text) && !/^\s*(?:stop|ok|yes|no|pin)\s*[!.?]*\s*$/i.test(text)) {
    return "en";
  }
  return fallback;
}

/**
 * Extracts a pincode from text, distinguishing valid 6-digit Indian pincodes
 * from malformed (4, 5, or 7 digit) pincodes.
 */
export function extractPincode(text: string): {
  valid: string | null;
  invalid: string | null;
} {
  // First check explicitly labeled pincodes (highest precision)
  const labeled = text.match(
    /(?:pincode|pin\s*code|postal\s*code|\bpin\b|पिनकोड|पिन|பின்கோடு)\s*[:=-]?\s*(\d{4,7})\b/i,
  );
  if (labeled?.[1]) {
    const digits = labeled[1];
    if (/^[1-9]\d{5}$/.test(digits)) {
      return { valid: digits, invalid: null };
    }
    return { valid: null, invalid: digits };
  }

  // Strip ISO dates before checking standalone numeric tokens
  const noDates = text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ");

  const validStandalone = noDates.match(/\b([1-9]\d{5})\b/);
  if (validStandalone?.[1]) {
    return { valid: validStandalone[1], invalid: null };
  }

  // Look for standalone 5-digit or 7-digit pincode typos (like 41102, 11001, 64101)
  const invalidStandalone = noDates.match(/\b([1-9]\d{4}|[1-9]\d{6})\b/);
  if (invalidStandalone?.[1]) {
    return { valid: null, invalid: invalidStandalone[1] };
  }

  return { valid: null, invalid: null };
}

/**
 * Parses a short pincode correction reply such as:
 * "Sorry, 411021 hai" | "Sorry, it is 400021" | "மன்னிக்கவும், 641012"
 */
export function parseCorrectionPincode(text: string): {
  valid: string | null;
  invalid: string | null;
} {
  return extractPincode(text);
}

/**
 * Deterministic, code-only address parser for EN, Hinglish, Hindi, and Tamil.
 * NEVER sends customer address text to any LLM.
 */
export function parseAddress(text: string, defaultCity: string): ParsedAddressResult {
  const trimmed = text.trim();
  const { valid, invalid } = extractPincode(trimmed);
  const looksLikeAddress = ADDRESS_INDICATORS.test(trimmed) || (valid !== null && trimmed.includes(","));

  if (!looksLikeAddress) {
    return {
      hasAddressContent: false,
      line1: null,
      landmark: null,
      pincode: valid,
      invalidPincode: invalid,
      city: defaultCity,
    };
  }

  // Strip leading intro phrases across all 4 languages
  let body = trimmed
    .replace(/^(?:the\s+)?address\s+is\s+wrong\.?\s*(?:it\s+is\s+)?/i, "")
    .replace(/^(?:house\s+no\.?\s+is\s+missing\.?\s*)?(?:full\s+)?address\s*[:=-]\s*/i, "")
    .replace(/^ghar\s+ka\s+number\s+missing\s+tha\.?\s*/i, "")
    .replace(/^address\s+galat\s+hai\.?\s*/i, "")
    .replace(/^पता\s+गलत\s+है[।.,]?\s*/u, "")
    .replace(/^घर\s+का\s+नंबर\s+नहीं\s+था[।.,]?\s*/u, "")
    .replace(/^முகவரி\s+தவறு[.,]?\s*/u, "")
    .replace(/\.+$/, "")
    .trim();

  // Remove pincode clause from body before splitting line1 & landmark
  body = body
    .replace(
      /,?\s*(?:pincode|pin\s*code|postal\s*code|\bpin\b|पिनकोड|पिन|பின்கோடு)\s*[:=-]?\s*\d{4,7}\b/gi,
      "",
    )
    .replace(/,\s*[1-9]\d{4,6}\s*$/, "")
    .replace(/\s+[1-9]\d{4,6}\s*$/, "")
    .trim();

  let landmark: string | null = null;
  let line1: string | null = null;

  // Match landmark patterns in EN / Hinglish / Hindi / Tamil
  const landmarkBeforePatterns = [
    /,?\s*(?:near|opp(?:osite)?\.?|behind|beside)\s+([^,]+)$/i,
    /,?\s*landmark\s*[:=-]?\s*([^,]+)$/i,
  ];
  const landmarkAfterPatterns = [
    /,?\s*([^,]+?)\s+ke\s+paas\s*$/i,
    /,?\s*([^,]+?)\s+के\s+पास\s*$/u,
    /,?\s*([^,]+?)\s+அருகில்\s*$/u,
  ];

  for (const re of landmarkBeforePatterns) {
    const m = body.match(re);
    if (m?.[1]) {
      landmark = m[1].trim().replace(/^[,\s]+|[,\s.]+$/g, "");
      line1 = body.slice(0, m.index).trim().replace(/^[,\s]+|[,\s]+$/g, "");
      break;
    }
  }

  if (!landmark) {
    for (const re of landmarkAfterPatterns) {
      const m = body.match(re);
      if (m?.[1]) {
        landmark = m[1].trim().replace(/^[,\s]+|[,\s.]+$/g, "");
        line1 = body.slice(0, m.index).trim().replace(/^[,\s]+|[,\s]+$/g, "");
        break;
      }
    }
  }

  if (!line1) {
    line1 = body.replace(/^[,\s]+|[,\s]+$/g, "") || null;
  }

  return {
    hasAddressContent: true,
    line1,
    landmark: landmark || null,
    pincode: valid,
    invalidPincode: invalid,
    city: defaultCity,
  };
}

/**
 * Deterministic fallback extractor for relative date & delivery slot across EN, Hinglish, Hindi, Tamil.
 */
export function parseDateAndSlotDeterministic(text: string): {
  dayOffset: number | null;
  date: string | null;
  slot: TmsSlot | null;
} {
  const isoMatch = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  let date: string | null = isoMatch?.[1] ?? null;
  let dayOffset: number | null = null;

  // Order matters: check "day after tomorrow" / "நாளை மறுநாள்" BEFORE "tomorrow" / "நாளை"
  if (
    /\bday\s+after\s+tomorrow\b/i.test(text) ||
    /\bparso\b/i.test(text) ||
    /परसों/u.test(text) ||
    /நாளை\s+மறுநாள்/u.test(text)
  ) {
    dayOffset = 2;
  } else if (
    /\btomorrow\b/i.test(text) ||
    /\bkal\b/i.test(text) ||
    /कल/u.test(text) ||
    /நாளை/u.test(text)
  ) {
    dayOffset = 1;
  } else if (
    /\btoday\b/i.test(text) ||
    /\baaj\b/i.test(text) ||
    /आज/u.test(text) ||
    /இன்று/u.test(text)
  ) {
    dayOffset = 0;
  } else if (/\bin\s+(\d+)\s+days?\b/i.test(text)) {
    const m = text.match(/\bin\s+(\d+)\s+days?\b/i);
    if (m?.[1]) dayOffset = Number(m[1]);
  } else if (/\bnext\s+week\b/i.test(text) || /\bagle\s+hafte\b/i.test(text)) {
    dayOffset = 7;
  }

  let slot: TmsSlot | null = null;
  if (
    /\bmorning\b/i.test(text) ||
    /\bsubah\b/i.test(text) ||
    /सुबह/u.test(text) ||
    /காலை/u.test(text)
  ) {
    slot = "morning";
  } else if (
    /\bafternoon\b/i.test(text) ||
    /\bdopahar\b/i.test(text) ||
    /दोपहर/u.test(text) ||
    /மதியம்/u.test(text)
  ) {
    slot = "afternoon";
  } else if (
    /\bevening\b/i.test(text) ||
    /\bshaam\b|\bsham\b/i.test(text) ||
    /शाम/u.test(text) ||
    /மாலை/u.test(text)
  ) {
    slot = "evening";
  }

  // Only keep explicit ISO date when no relative offset was matched
  if (dayOffset !== null) {
    date = null;
  }

  return { dayOffset, date, slot };
}
