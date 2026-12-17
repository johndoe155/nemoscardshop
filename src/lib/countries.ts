/**
 * Country list for the checkout / contact forms and Stripe's allowed shipping countries.
 *
 * Names come from `Intl.DisplayNames` (full ICU in Node + every modern browser), so we only carry
 * the codes. Sanctioned / unservable destinations are excluded once, here.
 */

const ALL = `
AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR
GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP
KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT
MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW
SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM
US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW
`.trim().split(/\s+/);

/** Destinations we do not ship to (sanctioned / no carrier service). */
const EXCLUDED = new Set(["CU", "IR", "KP", "SY", "RU", "BY", "SD", "SS"]);

export const SHIPPING_COUNTRY_CODES: readonly string[] = ALL.filter((c) => !EXCLUDED.has(c));

export const DEFAULT_COUNTRY = "US";

const codeSet = new Set(SHIPPING_COUNTRY_CODES);

export function isShippingCountry(code: unknown): code is string {
  return typeof code === "string" && code.length === 2 && codeSet.has(code.toUpperCase());
}

/**
 * `shipping_address_collection.allowed_countries` as Stripe defines it (238 codes in the pinned
 * SDK). The session is restricted to the ONE country the buyer was quoted for, so this table only
 * decides whether that country can be collected at all — the storefront list (`SHIPPING_COUNTRY_CODES`)
 * remains the single list of destinations we sell to.
 *
 * They are not the same set, and the gap was a live bug rather than a Stripe registration issue:
 *
 *   • Stripe does NOT accept eleven small territories our dropdown still offers (AS, CC, CX, FM, HM,
 *     MH, MP, NF, PW, UM, VI). A cart quoted for one of those could never be paid for — `sessions
 *     create` answered 400, which the buyer saw as "We couldn't start checkout" — and the old
 *     hard-coded 106-country list also silently blocked NG, JP and AU, which we DO ship to.
 *   • Stripe accepts destinations we exclude for sanctions / no carrier service (RU, BY, SD, SS).
 *     `isStripeShippingCountry` requires BOTH, so an excluded destination can never reach Stripe.
 */
const STRIPE_SHIPPING_ALLOWED = `
AC AD AE AF AG AI AL AM AO AQ AR AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS
BT BV BW BY BZ CA CD CF CG CH CI CK CL CM CN CO CR CV CW CY CZ DE DJ DK DM DO DZ EC EE EG EH ER
ES ET FI FJ FK FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HN HR HT HU ID
IE IL IM IN IO IQ IS IT JE JM JO JP KE KG KH KI KM KN KR KW KY KZ LA LB LC LI LK LR LS LT LU LV
LY MA MC MD ME MF MG MK ML MM MN MO MQ MR MS MT MU MV MW MX MY MZ NA NC NE NG NI NL NO NP NR NU
NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL
SM SN SO SR SS ST SV SX SZ TA TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA
VC VE VG VN VU WF WS XK YE YT ZA ZM ZW ZZ
`.trim().split(/\s+/);

const stripeAllowedSet = new Set(STRIPE_SHIPPING_ALLOWED);

/**
 * True when this destination is one we sell to AND Stripe Checkout can collect a shipping address
 * for it. This is the gate `POST /api/checkout` uses before anything is held or charged.
 */
export function isStripeShippingCountry(code: unknown): code is string {
  return isShippingCountry(code) && stripeAllowedSet.has(code.toUpperCase());
}

let displayNames: Intl.DisplayNames | null = null;

/** Human-readable country name ("US" → "United States"). Falls back to the code. */
export function countryName(code: string): string {
  try {
    if (!displayNames) displayNames = new Intl.DisplayNames(["en"], { type: "region" });
    return displayNames.of(code.toUpperCase()) ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

export interface CountryOption {
  code: string;
  name: string;
}

/** Sorted options for `<select>` elements; the US is pinned first. */
export function countryOptions(): CountryOption[] {
  const options = SHIPPING_COUNTRY_CODES.map((code) => ({ code, name: countryName(code) }));
  options.sort((a, b) => a.name.localeCompare(b.name));
  const usIndex = options.findIndex((o) => o.code === DEFAULT_COUNTRY);
  if (usIndex > 0) {
    const [us] = options.splice(usIndex, 1);
    options.unshift(us);
  }
  return options;
}

/** Normalises user input into an upper-case alpha-2 code or null. */
export function normalizeCountryCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim().toUpperCase();
  return isShippingCountry(v) ? v : null;
}
