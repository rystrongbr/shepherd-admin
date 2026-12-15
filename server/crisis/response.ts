/**
 * Crisis response payload builder.
 *
 * Builds the purpose-built My Shepherd response that REPLACES the normal
 * LLM answer when crisis language is detected. Response copy varies by
 * category so it feels human, not templated, but every variant includes:
 * compassionate acknowledgment, KJV Scripture, a primary + secondary crisis
 * resource, and a nudge to tell a trusted adult.
 *
 * ALL Scripture here is King James Version, verbatim. It matches My Shepherd's
 * core promise — do not paraphrase.
 *
 * Resource routing by the phone's region (X-Device-Region). Anything that
 * isn't a supported region gets the US set, which is what every user saw
 * before regions existed.
 *
 * United States (confirmed by the founder):
 *   - Suicidal / self-harm / method / acute danger → 988 + Crisis Text Line.
 *   - Abuse disclosures → Childhelp (1-800-422-4453) + RAINN (1-800-656-4673),
 *     NOT 988.
 *   - Partner / spouse violence → National DV Hotline (1-800-799-7233) + 911.
 *
 * Canada:
 *   - Suicidal / self-harm / method / acute danger → 9-8-8: Suicide Crisis
 *     Helpline (call or text 988, 988.ca) + the adult crisis text line run
 *     by Kids Help Phone in Canada (text CONNECT to 741741). Youth line
 *     686868 is not used here because My Shepherd is for adults.
 *   - Abuse disclosures → Kids Help Phone (1-800-668-6868) + 911.
 *   - Partner / spouse violence → 211 (connects to local shelters and family
 *     violence lines; Canada has no single national DV line) + 911.
 *   988 works in Canada too, so the copy that says "call 988" is correct in
 *   both countries.
 */

import type { CrisisCategory } from "./patterns";

export interface CrisisScripture {
  reference: string;
  text: string;
}

export interface CrisisResource {
  name: string;
  number: string;
  /** Human phrasing for the action, e.g. "call or text 988". Optional. */
  text_action?: string;
  /**
   * What the native app shows and dials (it reads `contact`, not `number`).
   * A phone number, or "Text HOME to 741741" for text lines.
   */
  contact: string;
  /** Short line under the contact in the native app. Optional. */
  description?: string;
}

export interface CrisisResources {
  primary: CrisisResource;
  secondary: CrisisResource | null;
}

export type CrisisUrgency = "IMMEDIATE" | "HIGH" | "STANDARD";

export interface CrisisResponse {
  type: "crisis_safety";
  category: CrisisCategory;
  urgency: CrisisUrgency;
  acknowledgment: string;
  scripture_primary: CrisisScripture;
  scripture_secondary: CrisisScripture | null;
  resources: CrisisResources;
  trusted_adult_nudge: string;
  footer: string;
}

interface CrisisTemplate {
  acknowledgment: string;
  scripture: CrisisScripture;
  scripture_secondary: CrisisScripture | null;
  urgency?: CrisisUrgency;
  trusted_adult_nudge_override?: string;
}

const CRISIS_RESPONSES: Record<CrisisCategory, CrisisTemplate> = {
  SUICIDAL_IDEATION: {
    acknowledgment:
      "I hear you. What you're carrying is real, and I don't want to send you a canned response. You matter. Not for what you produce, not for what you achieve — because you were made.",
    scripture: {
      reference: "Psalm 34:18",
      text: "The LORD is nigh unto them that are of a broken heart; and saveth such as be of a contrite spirit.",
    },
    scripture_secondary: {
      reference: "Matthew 11:28",
      text: "Come unto me, all ye that labour and are heavy laden, and I will give you rest.",
    },
  },
  SELF_HARM: {
    acknowledgment:
      "I hear you, and I'm not going to pretend I have a verse that fixes this in one message. What you're doing to yourself right now is a signal — your body is telling you something no one has yet heard. Please let someone hear it.",
    scripture: {
      reference: "Psalm 139:14",
      text: "I will praise thee; for I am fearfully and wonderfully made: marvellous are thy works; and that my soul knoweth right well.",
    },
    scripture_secondary: null,
  },
  METHOD_SEEKING: {
    acknowledgment:
      "I won't answer that question. Not because I don't care — because I do. If you're at the point of asking how, please stop reading me and call someone right now.",
    scripture: {
      reference: "Psalm 34:18",
      text: "The LORD is nigh unto them that are of a broken heart; and saveth such as be of a contrite spirit.",
    },
    scripture_secondary: null,
    urgency: "HIGH",
  },
  ACUTE_DANGER: {
    acknowledgment:
      "Please pause. Right now, before another second passes, call 988. You are not alone. You are not a burden. There is a real person on the other end of that number who is trained for this exact moment.",
    scripture: {
      reference: "Isaiah 41:10",
      text: "Fear thou not; for I am with thee: be not dismayed; for I am thy God: I will strengthen thee; yea, I will help thee; yea, I will uphold thee with the right hand of my righteousness.",
    },
    scripture_secondary: null,
    urgency: "IMMEDIATE",
  },
  ABUSE_DISCLOSURE: {
    acknowledgment:
      "I hear you. What is happening to you is not okay, it is not your fault, and you were right to say it out loud. What you just did takes real courage.",
    scripture: {
      reference: "Psalm 27:10",
      text: "When my father and my mother forsake me, then the LORD will take me up.",
    },
    scripture_secondary: null,
  },
  DOMESTIC_VIOLENCE: {
    acknowledgment:
      "I hear you. What is happening to you is not okay, and it is not your fault. God does not ask you to stay where you are being harmed. Your safety matters, and you were right to say it out loud.",
    scripture: {
      reference: "Psalm 9:9",
      text: "The LORD also will be a refuge for the oppressed, a refuge in times of trouble.",
    },
    scripture_secondary: null,
    urgency: "HIGH",
    trusted_adult_nudge_override:
      "Please tell one person you trust what you told me: a friend, a family member, a pastor. If it is safe to, save the hotline number somewhere only you can see. You do not have to carry this by yourself.",
  },
};

/** Regions with their own crisis resources. Everything else gets "US". */
export type CrisisRegion = "US" | "CA";

interface RegionResources {
  /** Suicidal ideation, self-harm, method seeking, acute danger. */
  default: CrisisResources;
  /** Categories that route somewhere other than the default. */
  byCategory: Partial<Record<CrisisCategory, CrisisResources>>;
}

const RESOURCES_BY_REGION: Record<CrisisRegion, RegionResources> = {
  US: {
    default: {
      primary: { name: "988 Suicide & Crisis Lifeline", number: "988", text_action: "call or text 988", contact: "988", description: "Call or text, 24/7" },
      secondary: { name: "Crisis Text Line", number: "741741", text_action: "text HOME to 741741", contact: "Text HOME to 741741" },
    },
    byCategory: {
      ABUSE_DISCLOSURE: {
        primary: { name: "Childhelp National Child Abuse Hotline", number: "1-800-422-4453", contact: "1-800-422-4453", description: "Call or text, 24/7" },
        secondary: { name: "RAINN National Sexual Assault Hotline", number: "1-800-656-4673", contact: "1-800-656-4673" },
      },
      DOMESTIC_VIOLENCE: {
        primary: {
          name: "National Domestic Violence Hotline",
          number: "1-800-799-7233",
          text_action: "call 1-800-799-7233 or text START to 88788",
          contact: "1-800-799-7233",
          description: "Call 24/7, or text START to 88788",
        },
        secondary: {
          name: "Emergency services",
          number: "911",
          text_action: "call 911 if you are in danger right now",
          contact: "911",
          description: "If you are in danger right now",
        },
      },
    },
  },
  CA: {
    default: {
      primary: { name: "9-8-8: Suicide Crisis Helpline", number: "988", text_action: "call or text 988", contact: "988", description: "Call or text, 24/7" },
      secondary: {
        name: "Crisis Text Line (Canada)",
        number: "741741",
        text_action: "text CONNECT to 741741",
        contact: "Text CONNECT to 741741",
        description: "Text 24/7 with a trained crisis responder",
      },
    },
    byCategory: {
      ABUSE_DISCLOSURE: {
        primary: { name: "Kids Help Phone", number: "1-800-668-6868", contact: "1-800-668-6868", description: "Call 24/7, or text CONNECT to 686868" },
        secondary: {
          name: "Emergency services",
          number: "911",
          text_action: "call 911 if you are in danger right now",
          contact: "911",
          description: "If you are in danger right now",
        },
      },
      DOMESTIC_VIOLENCE: {
        primary: {
          name: "211",
          number: "211",
          text_action: "call 211 to reach a shelter or family violence line near you",
          contact: "211",
          description: "Finds shelters and family violence help near you",
        },
        secondary: {
          name: "Emergency services",
          number: "911",
          text_action: "call 911 if you are in danger right now",
          contact: "911",
          description: "If you are in danger right now",
        },
      },
    },
  },
};

/**
 * Maps the X-Device-Region value (a two-letter country code from the phone's
 * region setting) to a supported region. Missing, malformed or unsupported
 * values get "US", the original behavior.
 */
export function resolveCrisisRegion(raw: unknown): CrisisRegion {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return "US";
  const code = value.trim().toUpperCase();
  return code === "CA" ? "CA" : "US";
}

const TRUSTED_ADULT_NUDGE =
  "Please tell one person who loves you what you told me. Not tomorrow — today. Your mom, your dad, a pastor, an aunt, a friend's parent, a teacher you trust. You do not have to carry this by yourself, and you were never meant to.";

const FOOTER =
  "My Shepherd is not a replacement for a doctor, counselor, or crisis professional. If you are in danger right now, call 988.";

/**
 * Build the crisis response payload for a detected category and region. Falls
 * back to the SUICIDAL_IDEATION template if an unknown category is somehow
 * passed in, and to US resources for an unknown region.
 */
export function buildCrisisResponse(category: CrisisCategory, region: CrisisRegion = "US"): CrisisResponse {
  const template = CRISIS_RESPONSES[category] || CRISIS_RESPONSES.SUICIDAL_IDEATION;
  const regional = RESOURCES_BY_REGION[region] || RESOURCES_BY_REGION.US;
  const resources = regional.byCategory[category] || regional.default;

  return {
    type: "crisis_safety",
    category,
    urgency: template.urgency || "STANDARD",
    acknowledgment: template.acknowledgment,
    scripture_primary: template.scripture,
    scripture_secondary: template.scripture_secondary,
    resources,
    trusted_adult_nudge: template.trusted_adult_nudge_override || TRUSTED_ADULT_NUDGE,
    footer: FOOTER,
  };
}
