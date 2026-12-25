import { redactSensitiveText } from "@/lib/security/pii";

const PINCODE_LABELED_REGEX =
  /(?:pincode|pin\s*code|postal\s*code|\bpin\b|पिनकोड|पिन|பின்கோடு)\s*[:=-]?\s*\d{4,7}/gi;
const STANDALONE_PINCODE_REGEX = /\b[1-9]\d{4,5}\b/g;
const ADDRESS_PREFIX_CLAUSE_REGEX =
  /(?:(?:the\s+)?address\s+is\s+wrong\.?\s*(?:it\s+is)?|full\s+address\s*[:=-]|address\s+galat\s+hai\.?|new\s+address\s*[:=-]|पता\s+गलत\s+है[।.]?|முகவரி\s+தவறு\.)\s*[^.!?\n]+/gi;
const STREET_ADDRESS_PATTERN_REGEX =
  /\b(?:flat|house|plot|room|shop|apt|apartment|tower|block|floor|sector|lane|street|road|cross|extension|nagar|colony|enclave|vihar|marg|gali)\b\.?\s*[-#A-Za-z0-9/,\s]{2,80}|\b(?:\d+(?:st|nd|rd|th)\s+)?main\s+(?:road|street|rd|st|avenue|lane)\b[-#A-Za-z0-9/,\s]{0,60}/gi;
const LANDMARK_CLAUSE_REGEX =
  /(?:near|opp(?:osite)?\.?|behind|beside|landmark\s*[:=-]?)\s+[A-Za-z0-9\s.'-]{2,40}|[A-Za-z0-9\s.'-]{2,40}\s+(?:ke\s+paas|के\s+पास|அருகில்)/gi;

/**
 * Masks phone numbers, API keys, street addresses, landmarks, AND pincodes
 * before ANY text is sent to the LLM or written to logs/events.
 */
export function maskForLlmAndLogs(input: string): string {
  // Preserve YYYY-MM-DD dates by temporarily swapping them out.
  const dates: string[] = [];
  let text = input.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (match) => {
    const token = `__ISO_DATE_${dates.length}__`;
    dates.push(match);
    return token;
  });

  // 1. Phone numbers, long numbers, and API keys
  text = redactSensitiveText(text);

  // 2. Explicit address clauses (must run before shorter landmark/pincode passes)
  text = text.replace(ADDRESS_PREFIX_CLAUSE_REGEX, "[REDACTED_ADDRESS]");
  text = text.replace(STREET_ADDRESS_PATTERN_REGEX, "[REDACTED_ADDRESS]");
  text = text.replace(LANDMARK_CLAUSE_REGEX, "[REDACTED_LANDMARK]");

  // 3. Labeled & standalone pincodes (5 or 6 digits — catches malformed 5-digit pins too)
  text = text.replace(PINCODE_LABELED_REGEX, "[REDACTED_PINCODE]");
  text = text.replace(STANDALONE_PINCODE_REGEX, "[REDACTED_PINCODE]");

  // Collapse repeated redaction markers cleanly
  text = text
    .replace(/(\[REDACTED_ADDRESS\]\s*,?\s*){2,}/g, "[REDACTED_ADDRESS] ")
    .replace(/(\[REDACTED_PINCODE\]\s*,?\s*){2,}/g, "[REDACTED_PINCODE] ");

  // Restore YYYY-MM-DD dates
  dates.forEach((d, i) => {
    text = text.replace(`__ISO_DATE_${i}__`, d);
  });

  return text.trim();
}
