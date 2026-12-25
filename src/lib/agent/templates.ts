import type { Language, NdrReasonCode } from "@prisma/client";
import type { TmsSlot } from "@/lib/tms";
import { resolveRefusalSubflow } from "./types";

const SLOT_LABELS: Record<Language, Record<TmsSlot, string>> = {
  en: { morning: "morning", afternoon: "afternoon", evening: "evening" },
  hinglish: { morning: "subah", afternoon: "dopahar", evening: "shaam" },
  hi: { morning: "सुबह", afternoon: "दोपहर", evening: "शाम" },
  ta: { morning: "காலை", afternoon: "மதியம்", evening: "மாலை" },
};

export function formatSlot(slot: TmsSlot, language: Language): string {
  return SLOT_LABELS[language][slot];
}

export interface OpeningParams {
  language: Language;
  brand: string;
  reasonCode: NdrReasonCode;
  courierRemark?: string | null;
  codAmount: number;
  allowedDates: string[];
}

export function renderOpeningTemplate(params: OpeningParams): {
  templateKey: string;
  text: string;
} {
  const { language, brand, reasonCode, courierRemark, codAmount, allowedDates } = params;
  const datesText = allowedDates.join(", ");

  if (reasonCode === "CUSTOMER_REFUSED") {
    const subflow = resolveRefusalSubflow(reasonCode, courierRemark);
    if (subflow === "not_ordered") {
      const text: Record<Language, string> = {
        en: `Hi, this is Dellivery regarding your ${brand} COD order (₹${codAmount}). The courier noted you said you didn't order this. Could someone at home have placed it, or would you like us to confirm returning it (RTO)? Reply STOP to opt out.`,
        hinglish: `Namaste, aapke ${brand} COD order (₹${codAmount}) ke baare mein Dellivery se message hai. Courier ne note kiya ki aapne yeh order nahi kiya tha. Kya ghar pe kisi aur ne mangwaya ho sakta hai, ya hum ise return (RTO) mark kar dein? Opt out ke liye STOP likhein.`,
        hi: `नमस्ते, आपके ${brand} COD ऑर्डर (₹${codAmount}) के संबंध में Dellivery से संदेश है। कूरियर के अनुसार आपने यह ऑर्डर नहीं किया था। क्या घर पर किसी अन्य सदस्य ने इसे मंगाया है, या हम इसे वापस (RTO) कर दें? संदेश बंद करने के लिए STOP लिखें।`,
        ta: `வணக்கம், உங்கள் ${brand} COD ஆர்டர் (₹${codAmount}) குறித்து Dellivery-இலிருந்து செய்தி. நீங்கள் இதை ஆர்டர் செய்யவில்லை என்று கூரியர் குறித்துள்ளார். வீட்டில் யாராவது ஆர்டர் செய்திருப்பார்களா, அல்லது இதைத் திருப்பி அனுப்ப (RTO) உறுதி செய்யலாமா? நிறுத்த STOP என அனுப்பவும்.`,
      };
      return { templateKey: "opening.refused_not_ordered", text: text[language] };
    }

    // "Refused at door" (separate flow from "not ordered")
    const text: Record<Language, string> = {
      en: `Hi, this is Dellivery regarding your ${brand} COD order (₹${codAmount}). Our courier noted the delivery was refused at the door. Would you like to schedule a new delivery slot (${datesText}), switch to online prepaid payment, or return the order? Reply STOP to opt out.`,
      hinglish: `Namaste, aapke ${brand} COD order (₹${codAmount}) ke baare mein Dellivery se message hai. Courier ne note kiya ki door par delivery lene se mana kiya gaya. Kya aap naya delivery slot (${datesText}) chahenge, online prepaid pay karna chahenge, ya order return karwana chahenge? Opt out ke liye STOP likhein.`,
      hi: `नमस्ते, आपके ${brand} COD ऑर्डर (₹${codAmount}) के संबंध में Dellivery से संदेश है। दरवाजे पर डिलीवरी स्वीकार नहीं की गई थी। क्या आप नया डिलीवरी स्लॉट (${datesText}) चुनना चाहते हैं, ऑनलाइन प्रीपेड भुगतान करना चाहते हैं, या ऑर्डर वापस करना चाहते हैं? बंद करने के लिए STOP लिखें।`,
      ta: `வணக்கம், உங்கள் ${brand} COD ஆர்டர் (₹${codAmount}) குறித்து Dellivery-இலிருந்து செய்தி. வாசலில் டெலிவரி மறுக்கப்பட்டதாக கூரியர் குறித்துள்ளார். புதிய டெலிவரி தேதி/நேரம் (${datesText}), ஆன்லைன் ப்ரீபெய்ட் கட்டணம், அல்லது ஆர்டரைத் திருப்பி அனுப்ப விரும்புகிறீர்களா? நிறுத்த STOP என அனுப்பவும்.`,
    };
    return { templateKey: "opening.refused_at_door", text: text[language] };
  }

  if (reasonCode === "ADDRESS_ISSUE") {
    const remark = (courierRemark ?? "").toLowerCase();
    const isPincodeIssue = remark.includes("pincode");
    const isLandmarkIssue = remark.includes("landmark");

    const text: Record<Language, string> = {
      en: isPincodeIssue
        ? `Hi, we couldn't deliver your ${brand} COD order due to a pincode mismatch. Please share your complete house/flat number, nearby landmark, and 6-digit pincode. Reply STOP to opt out.`
        : isLandmarkIssue
          ? `Hi, our courier couldn't locate your address for the ${brand} COD order. Please share your house/flat number, a clear landmark, and 6-digit pincode. Reply STOP to opt out.`
          : `Hi, we couldn't deliver your ${brand} COD order because the address was incomplete. Please share your house/flat number, landmark, and 6-digit pincode. Reply STOP to opt out.`,
      hinglish: isPincodeIssue
        ? `Namaste, aapke ${brand} COD order mein pincode mismatch ki wajah se delivery nahi ho paayi. Kripya apna poora house/flat number, nearby landmark aur 6-digit pincode bhejein. Opt out ke liye STOP likhein.`
        : `Namaste, aapke ${brand} COD order ka address poora nahi mil paaya. Kripya apna house/flat number, landmark aur 6-digit pincode bhejein. Opt out ke liye STOP likhein.`,
      hi: `नमस्ते, पते की जानकारी अधूरी या गलत होने के कारण आपका ${brand} COD ऑर्डर डिलीवर नहीं हो पाया। कृपया अपना पूरा मकान/फ्लैट नंबर, नजदीकी लैंडमार्क और 6 अंकों का पिनकोड भेजें। बंद करने के लिए STOP लिखें।`,
      ta: `வணக்கம், முகவரி விவரம் முழுமையாக/சரியாக இல்லாததால் உங்கள் ${brand} COD ஆர்டரை வழங்க முடியவில்லை. உங்கள் வீடு/ஃபிளாட் எண், அருகிலுள்ள அடையாளம் (landmark) மற்றும் 6 இலக்க பின்கோடை அனுப்பவும். நிறுத்த STOP என அனுப்பவும்.`,
    };
    return { templateKey: "opening.address_issue", text: text[language] };
  }

  if (reasonCode === "FUTURE_DELIVERY_REQUESTED") {
    const text: Record<Language, string> = {
      en: `Hi, we noted you requested delivery later for your ${brand} COD order (₹${codAmount}). Which date (${datesText}) and slot (morning, afternoon, or evening) works best for you? Reply STOP to opt out.`,
      hinglish: `Namaste, aapke ${brand} COD order (₹${codAmount}) ke liye aapne baad mein delivery maangi thi. Kaun si date (${datesText}) aur slot (subah, dopahar ya shaam) theek rahega? Opt out ke liye STOP likhein.`,
      hi: `नमस्ते, आपने अपने ${brand} COD ऑर्डर (₹${codAmount}) की डिलीवरी बाद में कराने का अनुरोध किया था। कौन सी तारीख (${datesText}) और समय (सुबह, दोपहर या शाम) ठीक रहेगा? बंद करने के लिए STOP लिखें।`,
      ta: `வணக்கம், உங்கள் ${brand} COD ஆர்டரை (₹${codAmount}) பின்னர் வழங்குமாறு கேட்டிருந்தீர்கள். எந்த தேதி (${datesText}) மற்றும் நேரம் (காலை, மதியம் அல்லது மாலை) வசதியாக இருக்கும்? நிறுத்த STOP என அனுப்பவும்.`,
    };
    return { templateKey: "opening.future_delivery", text: text[language] };
  }

  if (reasonCode === "COD_NOT_READY") {
    const text: Record<Language, string> = {
      en: `Hi, we missed delivering your ${brand} COD order (₹${codAmount}) because cash wasn't ready. Would you like to switch to online prepaid payment (our system will send the payment link), or schedule a new delivery date (${datesText}) and slot? Reply STOP to opt out.`,
      hinglish: `Namaste, aapke ${brand} COD order (₹${codAmount}) ke liye cash ready nahi tha. Kya aap online prepaid pay karna chahenge (hum payment link bhej denge), ya nayi delivery date (${datesText}) aur slot set karein? Opt out ke liye STOP likhein.`,
      hi: `नमस्ते, नकद तैयार न होने के कारण आपका ${brand} COD ऑर्डर (₹${codAmount}) डिलीवर नहीं हो सका। क्या आप ऑनलाइन प्रीपेड भुगतान करना चाहते हैं (हमारा सिस्टम पेमेंट लिंक भेजेगा), या नई डिलीवरी तारीख (${datesText}) और समय चुनना चाहते हैं? बंद करने के लिए STOP लिखें।`,
      ta: `வணக்கம், பணம் தயாராக இல்லாததால் உங்கள் ${brand} COD ஆர்டர் (₹${codAmount}) வழங்கப்படவில்லை. ஆன்லைன் ப்ரீபெய்ட் கட்டணத்திற்கு மாற விரும்புகிறீர்களா (கட்டண இணைப்பு அனுப்பப்படும்), அல்லது புதிய தேதி (${datesText}) மற்றும் நேரம் வேண்டுமா? நிறுத்த STOP என அனுப்பவும்.`,
    };
    return { templateKey: "opening.cod_not_ready", text: text[language] };
  }

  // CUSTOMER_NOT_REACHABLE
  const text: Record<Language, string> = {
    en: `Hi, we tried delivering your ${brand} COD order (₹${codAmount}) but couldn't reach you. Please reply with your preferred date (${datesText}) and slot (morning, afternoon, or evening) for a re-attempt. Reply STOP to opt out.`,
    hinglish: `Namaste, humne aapka ${brand} COD order (₹${codAmount}) deliver karne ki koshish ki lekin sampark nahi ho paaya. Re-attempt ke liye kripya date (${datesText}) aur slot (subah, dopahar ya shaam) batayein. Opt out ke liye STOP likhein.`,
    hi: `नमस्ते, हम आपका ${brand} COD ऑर्डर (₹${codAmount}) डिलीवर करने आए थे लेकिन आपसे संपर्क नहीं हो सका। दोबारा डिलीवरी के लिए कृपया तारीख (${datesText}) और समय (सुबह, दोपहर या शाम) बताएं। बंद करने के लिए STOP लिखें।`,
    ta: `வணக்கம், உங்கள் ${brand} COD ஆர்டரை (₹${codAmount}) வழங்க முயற்சித்தோம், ஆனால் தொடர்பு கொள்ள முடியவில்லை. மீண்டும் வழங்க தேதி (${datesText}) மற்றும் நேரத்தை (காலை, மதியம் அல்லது மாலை) தெரிவிக்கவும். நிறுத்த STOP என அனுப்பவும்.`,
  };
  return { templateKey: "opening.not_reachable", text: text[language] };
}

export function renderConfirmReattempt(
  language: Language,
  date: string,
  slot: TmsSlot,
): string {
  const s = formatSlot(slot, language);
  const text: Record<Language, string> = {
    en: `Please confirm: reschedule delivery for ${date} (${s})? Reply "Yes, correct" to confirm or "No" to change.`,
    hinglish: `Kripya confirm karein: delivery ${date} (${s}) ke liye reschedule karein? Confirm karne ke liye "Haan sahi hai" likhein ya badalne ke liye "Nahi".`,
    hi: `कृपया पुष्टि करें: क्या हम डिलीवरी ${date} (${s}) के लिए रीशेड्यूल कर दें? पुष्टि करने के लिए "हाँ, सही है" या बदलने के लिए "नहीं" लिखें।`,
    ta: `தயவுசெய்து உறுதிப்படுத்தவும்: டெலிவரியை ${date} (${s}) அன்று மாற்றி அமைக்கலாமா? உறுதிப்படுத்த "ஆம், சரி" அல்லது மாற்ற "இல்லை" என அனுப்பவும்.`,
  };
  return text[language];
}

export function renderConfirmAddress(
  language: Language,
  params: { line1: string; landmark: string; city: string; pincode: string },
): string {
  const text: Record<Language, string> = {
    en: `Please confirm your updated address: ${params.line1}, landmark: ${params.landmark}, ${params.city} - ${params.pincode}. Reply "Yes, correct" to confirm or "No" to edit.`,
    hinglish: `Kripya naya address confirm karein: ${params.line1}, landmark: ${params.landmark}, ${params.city} - ${params.pincode}. Confirm karne ke liye "Haan sahi hai" ya badalne ke liye "Nahi" likhein.`,
    hi: `कृपया अपना नया पता पुष्टि करें: ${params.line1}, लैंडमार्क: ${params.landmark}, ${params.city} - ${params.pincode}। पुष्टि करने के लिए "हाँ, सही है" या बदलने के लिए "नहीं" लिखें।`,
    ta: `உங்கள் புதிய முகவரியை உறுதிப்படுத்தவும்: ${params.line1}, அடையாளம்: ${params.landmark}, ${params.city} - ${params.pincode}. உறுதிப்படுத்த "ஆம், சரி" அல்லது மாற்ற "இல்லை" என அனுப்பவும்.`,
  };
  return text[language];
}

export function renderConfirmPrepaid(language: Language): string {
  const text: Record<Language, string> = {
    en: `Please confirm: switch this order to online prepaid payment? Our system will send you the payment link. Reply "Yes, correct" to confirm or "No" to choose a different option.`,
    hinglish: `Kripya confirm karein: kya is order ko online prepaid payment par switch karein? System aapko payment link bhej dega. Confirm karne ke liye "Haan sahi hai" ya "Nahi" likhein.`,
    hi: `कृपया पुष्टि करें: क्या इस ऑर्डर को ऑनलाइन प्रीपेड भुगतान में बदल दें? सिस्टम आपको पेमेंट लिंक भेजेगा। पुष्टि के लिए "हाँ, सही है" या "नहीं" लिखें।`,
    ta: `தயவுசெய்து உறுதிப்படுத்தவும்: இந்த ஆர்டரை ஆன்லைன் ப்ரீபெய்ட் கட்டணத்திற்கு மாற்றலாமா? கட்டண இணைப்பு அனுப்பப்படும். உறுதிப்படுத்த "ஆம், சரி" அல்லது "இல்லை" என அனுப்பவும்.`,
  };
  return text[language];
}

export function renderConfirmRto(language: Language): string {
  const text: Record<Language, string> = {
    en: `Understood. Before we cancel and return this order (RTO), please confirm once: reply "Yes, correct" to proceed with return, or "No" if you still want delivery.`,
    hinglish: `Samajh gaye. Order return (RTO) mark karne se pehle ek baar confirm karein: return ke liye "Haan sahi hai" likhein, ya agar order chahiye toh "Nahi".`,
    hi: `समझ गए। इस ऑर्डर को रद्द कर वापस (RTO) करने से पहले एक बार पुष्टि करें: वापसी के लिए "हाँ, सही है" लिखें, या यदि डिलीवरी चाहिए तो "नहीं"।`,
    ta: `புரிந்தது. இந்த ஆர்டரை ரத்து செய்து திருப்பி அனுப்புவதற்கு (RTO) முன் ஒருமுறை உறுதிப்படுத்தவும்: திருப்பி அனுப்ப "ஆம், சரி" அல்லது வேண்டுமென்றால் "இல்லை" என அனுப்பவும்.`,
  };
  return text[language];
}

export function renderActionDone(
  language: Language,
  action: "REATTEMPT" | "ADDRESS_UPDATE" | "PAYMENT_MODE_PREPAID" | "RTO",
): string {
  const map: Record<typeof action, Record<Language, string>> = {
    REATTEMPT: {
      en: "Confirmed! Your re-attempt has been scheduled and updated with the courier.",
      hinglish: "Confirm ho gaya! Aapka re-attempt schedule karke courier ko update kar diya gaya hai.",
      hi: "पुष्टि हो गई! आपका री-अटेम्प्ट शेड्यूल कर कूरियर को अपडेट कर दिया गया है।",
      ta: "உறுதிசெய்யப்பட்டது! உங்கள் மறுமுயற்சி டெலிவரி திட்டமிடப்பட்டு கூரியருக்கு அறிவிக்கப்பட்டது.",
    },
    ADDRESS_UPDATE: {
      en: "Confirmed! Your updated address has been saved for the next delivery attempt.",
      hinglish: "Confirm ho gaya! Aapka naya address agli delivery koshish ke liye update kar diya gaya hai.",
      hi: "पुष्टि हो गई! आपका नया पता अगली डिलीवरी कोशिश के लिए अपडेट कर दिया गया है।",
      ta: "உறுதிசெய்யப்பட்டது! உங்கள் புதிய முகவரி அடுத்த டெலிவரிக்குப் புதுப்பிக்கப்பட்டது.",
    },
    PAYMENT_MODE_PREPAID: {
      en: "Confirmed! Your order has been switched to prepaid. You'll receive the payment link shortly.",
      hinglish: "Confirm ho gaya! Order prepaid par switch ho gaya hai. Payment link jaldi mil jayega.",
      hi: "पुष्टि हो गई! आपका ऑर्डर प्रीपेड में बदल दिया गया है। आपको शीघ्र ही पेमेंट लिंक मिलेगा।",
      ta: "உறுதிசெய்யப்பட்டது! உங்கள் ஆர்டர் ப்ரீபெய்ட் முறைக்கு மாற்றப்பட்டது. கட்டண இணைப்பு விரைவில் கிடைக்கும்.",
    },
    RTO: {
      en: "Confirmed. We have marked this order for return (RTO). Thank you for letting us know.",
      hinglish: "Confirm ho gaya. Humne yeh order return (RTO) ke liye mark kar diya hai. Batane ke liye dhanyavaad.",
      hi: "पुष्टि हो गई। हमने इस ऑर्डर को वापसी (RTO) के लिए चिह्नित कर दिया है। जानकारी के लिए धन्यवाद।",
      ta: "உறுதிசெய்யப்பட்டது. இந்த ஆர்டர் திருப்பி அனுப்புவதற்காக (RTO) குறிக்கப்பட்டது. தெரிவித்தமைக்கு நன்றி.",
    },
  };
  return map[action][language];
}

export const STATIC_TEMPLATES = {
  opt_out: {
    en: "You have been opted out. We will not send you any further messages about Dellivery deliveries.",
    hinglish: "Aapko opt-out kar diya gaya hai. Ab Dellivery se aapko koi aur message nahi aayega.",
    hi: "आपको ऑप्ट-आउट कर दिया गया है। अब Dellivery की ओर से आपको कोई और संदेश नहीं भेजा जाएगा।",
    ta: "நீங்கள் விலக்கப்பட்டுள்ளீர்கள். இனி Dellivery-இலிருந்து உங்களுக்கு எந்தச் செய்தியும் அனுப்பப்படாது.",
  },
  close_politely: {
    en: "I'm sorry for the frustration. I'm closing this chat now — if you need help later, please reach out to our support desk. Have a good day.",
    hinglish: "Pareshani ke liye maafi chahte hain. Main yeh chat yahin band kar raha hoon — agar aage madad chahiye ho toh kripya hamari support desk se sampark karein. Dhanyavaad.",
    hi: "असुविधा के लिए खेद है। मैं इस चैट को यहीं बंद कर रहा हूँ — यदि आपको आगे सहायता चाहिए तो कृपया हमारी सहायता टीम से संपर्क करें। धन्यवाद।",
    ta: "சிரமத்திற்கு வருந்துகிறேன். இந்த உரையாடலை இப்போது முடிக்கிறேன் — பிறகு உதவி தேவைப்பட்டால் எங்கள் ஆதரவு குழுவைத் தொடர்பு கொள்ளவும். நன்றி.",
  },
  redirect: {
    en: "I can only help with your pending delivery (rescheduling, address update, online payment, or return). How would you like to proceed?",
    hinglish: "Main sirf aapki pending delivery (reschedule, address update, online payment ya return) mein madad kar sakta hoon. Aap kya chahenge?",
    hi: "मैं केवल आपकी लंबित डिलीवरी (तारीख बदलना, पता अपडेट, ऑनलाइन भुगतान या वापसी) में सहायता कर सकता हूँ। आप आगे क्या करना चाहेंगे?",
    ta: "உங்கள் நிலுவையிலுள்ள டெலிவரிக்கு (தேதி மாற்றம், முகவரி புதுப்பிப்பு, ஆன்லைன் கட்டணம் அல்லது திருப்பி அனுப்புதல்) மட்டுமே என்னால் உதவ முடியும். எப்படி தொடரலாம்?",
  },
  no_promise: {
    en: "Sorry, I can't offer refunds, discounts, or free delivery. I can help schedule a re-attempt, switch to prepaid, update the address, or mark a return (RTO) instead.",
    hinglish: "Maaf kijiye, main refund, discount ya free delivery ka promise nahi kar sakta. Main re-attempt schedule karne, prepaid switch karne, address update karne ya return (RTO) mark karne mein madad kar sakta hoon.",
    hi: "क्षमा करें, मैं रिफंड, छूट या मुफ़्त डिलीवरी का वादा नहीं कर सकता। मैं री-अटेम्प्ट शेड्यूल करने, प्रीपेड बदलने, पता अपडेट करने या वापसी (RTO) करने में सहायता कर सकता हूँ।",
    ta: "மன்னிக்கவும், என்னால் தள்ளுபடி, ரீஃபண்ட் அல்லது இலவச டெலிவரி வழங்க முடியாது. மறுமுயற்சி தேதி, ப்ரீபெய்ட் மாற்றம், முகவரி புதுப்பிப்பு அல்லது திருப்பி அனுப்புதல் (RTO) ஆகியவற்றில் உதவ முடியும்.",
  },
  handover: {
    en: "I'm handing this over to our NDR support team so an agent can assist you shortly.",
    hinglish: "Main yeh chat hamari NDR support team ko hand over kar raha hoon — jald hi ek agent aapki madad karega.",
    hi: "मैं यह चैट हमारी NDR सहायता टीम को सौंप रहा हूँ — शीघ्र ही एक एजेंट आपकी सहायता करेगा।",
    ta: "இதை எங்கள் NDR ஆதரவு குழுவிற்கு மாற்றுகிறேன் — விரைவில் ஒரு முகவர் உங்களுக்கு உதவுவார்.",
  },
  write_failed_handover: {
    en: "Sorry, I couldn't save this update in our system right now, so it has NOT been confirmed yet. I'm handing your conversation over to our NDR support team to complete it shortly.",
    hinglish: "Maaf kijiye, yeh update abhi hamare system mein save nahi ho paaya, isliye yeh abhi confirm nahi hua hai. Main aapki chat hamari NDR support team ko hand over kar raha hoon taaki woh ise jald complete karein.",
    hi: "क्षमा करें, यह अपडेट अभी हमारे सिस्टम में सेव नहीं हो पाया, इसलिए इसकी पुष्टि अभी नहीं हुई है। मैं आपकी चैट हमारी NDR सहायता टीम को सौंप रहा हूँ ताकि वे इसे शीघ्र पूरा करें।",
    ta: "மன்னிக்கவும், இந்தப் புதுப்பிப்பை இப்போது எங்கள் அமைப்பில் சேமிக்க முடியவில்லை, எனவே இது இன்னும் உறுதிப்படுத்தப்படவில்லை. இதை விரைவில் முடிக்க எங்கள் NDR ஆதரவு குழுவிற்கு மாற்றுகிறேன்.",
  },
  ask_address: {
    en: "Please share your full house/flat number, a nearby landmark, and your 6-digit pincode.",
    hinglish: "Kripya apna poora house/flat number, nearby landmark aur 6-digit pincode bhejein.",
    hi: "कृपया अपना पूरा मकान/फ्लैट नंबर, नजदीकी लैंडमार्क और 6 अंकों का पिनकोड भेजें।",
    ta: "உங்கள் முழு வீடு/ஃபிளாட் எண், அருகிலுள்ள அடையாளம் மற்றும் 6 இலக்க பின்கோடை அனுப்பவும்.",
  },
  ask_landmark: {
    en: "Thanks! Could you also share a nearby landmark so our courier can locate the address easily?",
    hinglish: "Dhanyavaad! Kya aap ek nearby landmark bhi bata sakte hain taaki courier ko address aasani se mil jaaye?",
    hi: "धन्यवाद! क्या आप कोई नजदीकी लैंडमार्क भी बता सकते हैं ताकि कूरियर आसानी से पता ढूंढ सके?",
    ta: "நன்றி! கூரியர் எளிதில் கண்டறிய அருகிலுள்ள ஒரு அடையாளத்தையும் (landmark) தெரிவிக்க முடியுமா?",
  },
  retry_after_no: {
    en: "No problem! What would you prefer instead — a new date/slot, an address update, online prepaid payment, or returning the order?",
    hinglish: "Koi baat nahi! Aap kya prefer karenge — nayi date/slot, address update, online prepaid payment ya order return?",
    hi: "कोई बात नहीं! आप क्या चाहेंगे — नई तारीख/समय, पता अपडेट, ऑनलाइन प्रीपेड भुगतान या ऑर्डर वापसी?",
    ta: "பரவாயில்லை! இதற்குப் பதிலாக புதிய தேதி/நேரம், முகவரி புதுப்பிப்பு, ஆன்லைன் ப்ரீபெய்ட் அல்லது ஆர்டர் திருப்பி அனுப்புதல் எது வேண்டும்?",
  },
  ask_clarification: {
    en: "Could you please share whether you'd like to reschedule (date and slot), update your address, switch to prepaid, or return the order?",
    hinglish: "Kripya batayein ki aap delivery reschedule (date aur slot), address update, prepaid switch ya order return chahte hain?",
    hi: "कृपया बताएं कि आप डिलीवरी रीशेड्यूल (तारीख और समय), पता अपडेट, प्रीपेड भुगतान या ऑर्डर वापसी चाहते हैं?",
    ta: "டெலிவரி தேதி/நேர மாற்றம், முகவரி புதுப்பிப்பு, ப்ரீபெய்ட் கட்டணம் அல்லது ஆர்டர் திருப்பி அனுப்புதல் — இதில் எது வேண்டும்?",
  },
  reminder: {
    en: "Quick reminder about your pending COD delivery: please reply with your preferred date/slot, updated address, prepaid switch, or return preference. Reply STOP to opt out.",
    hinglish: "Aapki pending COD delivery ke liye ek chhota reminder: kripya apni pasand ki date/slot, naya address, prepaid switch ya return batayein. Opt out ke liye STOP likhein.",
    hi: "आपकी लंबित COD डिलीवरी के लिए एक अनुस्मारक: कृपया अपनी पसंदीदा तारीख/समय, नया पता, प्रीपेड भुगतान या वापसी विकल्प बताएं। बंद करने के लिए STOP लिखें।",
    ta: "உங்கள் நிலுவையிலுள்ள COD டெலிவரிக்கான நினைவூட்டல்: விருப்பத் தேதி/நேரம், புதிய முகவரி, ப்ரீபெய்ட் மாற்றம் அல்லது திருப்பி அனுப்புதல் குறித்துப் பதிலளிக்கவும். நிறுத்த STOP என அனுப்பவும்.",
  },
} as const;

export function renderInvalidPincode(language: Language, badPincode: string): string {
  const text: Record<Language, string> = {
    en: `That pincode (${badPincode}) doesn't look valid — Indian pincodes must be 6 digits. Please reply with the correct 6-digit pincode.`,
    hinglish: `Yeh pincode (${badPincode}) sahi nahi lag raha — Indian pincode 6 digits ka hota hai. Kripya sahi 6-digit pincode bhejein.`,
    hi: `यह पिनकोड (${badPincode}) सही नहीं है — पिनकोड 6 अंकों का होना चाहिए। कृपया सही 6 अंकों का पिनकोड भेजें।`,
    ta: `இந்த பின்கோடு (${badPincode}) சரியானது போல் இல்லை — பின்கோடு 6 இலக்கங்கள் இருக்க வேண்டும். சரியான 6 இலக்க பின்கோடை அனுப்பவும்.`,
  };
  return text[language];
}

export function renderUnserviceablePincode(language: Language, pincode: string): string {
  const text: Record<Language, string> = {
    en: `Sorry, we currently don't serve pincode ${pincode}. Please share an alternate serviceable 6-digit pincode, or reply "return" if you'd like to cancel.`,
    hinglish: `Maaf kijiye, filhaal hum pincode ${pincode} par deliver nahi karte. Kripya koi doosra serviceable 6-digit pincode bhejein, ya cancel karne ke liye "return" likhein.`,
    hi: `क्षमा करें, हम वर्तमान में पिनकोड ${pincode} पर डिलीवरी नहीं करते। कृपया कोई अन्य 6 अंकों का पिनकोड भेजें, या रद्द करने के लिए "return" लिखें।`,
    ta: `மன்னிக்கவும், தற்போது பின்கோடு ${pincode} எங்கள் சேவையில் இல்லை. வேறு 6 இலக்க பின்கோடை அனுப்பவும் அல்லது ரத்து செய்ய "return" என அனுப்பவும்.`,
  };
  return text[language];
}

export function renderInvalidDate(
  language: Language,
  allowedDates: string[],
  reason: "past" | "too_far" | "sunday" | "invalid_format",
): string {
  const datesText = allowedDates.join(", ");
  if (reason === "sunday") {
    const text: Record<Language, string> = {
      en: `We don't deliver on Sundays. Please pick one of the nearest available dates (${datesText}) and a slot (morning, afternoon, or evening).`,
      hinglish: `Sunday ko delivery nahi hoti. Kripya nearest available dates (${datesText}) mein se koi date aur slot (subah, dopahar ya shaam) chunein.`,
      hi: `रविवार को डिलीवरी नहीं होती है। कृपया उपलब्ध तारीखों (${datesText}) में से कोई तारीख और समय (सुबह, दोपहर या शाम) चुनें।`,
      ta: `ஞாயிற்றுக்கிழமை டெலிவரி இல்லை. கிடைக்கும் தேதிகளில் (${datesText}) ஒன்றையும் நேரத்தையும் (காலை, மதியம் அல்லது மாலை) தேர்வு செய்யவும்.`,
    };
    return text[language];
  }

  const text: Record<Language, string> = {
    en: `Re-attempts can only be scheduled within the next 3 days (no Sundays). Please pick a date from (${datesText}) and a slot (morning, afternoon, or evening).`,
    hinglish: `Re-attempt sirf agle 3 din (Sunday chhodkar) mein ho sakta hai. Kripya (${datesText}) mein se date aur slot (subah, dopahar ya shaam) batayein.`,
    hi: `दोबारा डिलीवरी केवल अगले 3 दिनों में (रविवार छोड़कर) ही की जा सकती है। कृपया (${datesText}) में से तारीख और समय (सुबह, दोपहर या शाम) बताएं।`,
    ta: `மறுமுயற்சி டெலிவரியை அடுத்த 3 நாட்களுக்குள் (ஞாயிறு தவிர) மட்டுமே அமைக்க முடியும். (${datesText}) இல் ஒரு தேதி மற்றும் நேரத்தைத் (காலை, மதியம் அல்லது மாலை) தேர்வு செய்யவும்.`,
  };
  return text[language];
}

export function renderAskDateAndSlot(
  language: Language,
  allowedDates: string[],
  missing: "date" | "slot" | "both",
): string {
  const datesText = allowedDates.join(", ");
  if (missing === "slot") {
    const text: Record<Language, string> = {
      en: `Which delivery slot works best — morning, afternoon, or evening?`,
      hinglish: `Kaun sa delivery slot theek rahega — subah, dopahar ya shaam?`,
      hi: `कौन सा डिलीवरी समय ठीक रहेगा — सुबह, दोपहर या शाम?`,
      ta: `எந்த டெலிவரி நேரம் வசதியாக இருக்கும் — காலை, மதியம் அல்லது மாலை?`,
    };
    return text[language];
  }
  const text: Record<Language, string> = {
    en: `Please share your preferred date (${datesText}) and slot (morning, afternoon, or evening).`,
    hinglish: `Kripya apni pasand ki date (${datesText}) aur slot (subah, dopahar ya shaam) batayein.`,
    hi: `कृपया अपनी पसंदीदा तारीख (${datesText}) और समय (सुबह, दोपहर या शाम) बताएं।`,
    ta: `உங்கள் விருப்பத் தேதி (${datesText}) மற்றும் நேரத்தை (காலை, மதியம் அல்லது மாலை) தெரிவிக்கவும்.`,
  };
  return text[language];
}
