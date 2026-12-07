// Countries for the search picker, shared by the page and the server. Names come from the platform (Intl),
// so only the codes, a few other spellings and big job-market cities are listed here.
export const CODES = ('AD AE AF AG AL AM AO AR AT AU AZ BA BB BD BE BF BG BH BI BJ BN BO BR BS BT BW BY BZ CA CD CF CG CH CI CL CM CN CO CR CU CV CY CZ '
  + 'DE DJ DK DM DO DZ EC EE EG ER ES ET FI FJ FM FR GA GB GD GE GH GM GN GQ GR GT GW GY HK HN HR HT HU ID IE IL IN IQ IR IS IT JM JO JP KE KG KH KI KM KN KP KR KW KZ '
  + 'LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MG MH MK ML MM MN MR MT MU MV MW MX MY MZ NA NE NG NI NL NO NP NR NZ OM PA PE PG PH PK PL PS PT PW PY QA RO RS RU RW '
  + 'SA SB SC SD SE SG SI SK SL SM SN SO SR SS ST SV SY SZ TD TG TH TJ TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VN VU WS YE ZA ZM ZW').split(' ');

const names = {};
export function countryName(code, language = 'en') {
  names[language] ??= new Intl.DisplayNames([language], { type: 'region' });
  return names[language].of(code);
}

const ALSO = {
  MA: 'maroc casablanca rabat marrakech marrakesh tanger tangier fès fes agadir meknès meknes oujda kénitra kenitra tétouan salé mohammedia',
  FR: 'paris lyon marseille toulouse lille nantes bordeaux nice', DE: 'deutschland berlin munich münchen hamburg frankfurt köln cologne stuttgart düsseldorf leipzig dresden nuremberg hannover',
  GB: 'uk|u.k.|england|scotland|wales|london|manchester|birmingham|edinburgh|bristol|leeds', US: 'usa|u.s.|united states of america|new york|san francisco|seattle|austin|boston|chicago|los angeles|denver|atlanta',
  CA: 'toronto montreal montréal vancouver ottawa calgary', ES: 'madrid barcelona valencia', IT: 'milan milano rome roma turin', NL: 'amsterdam rotterdam utrecht eindhoven holland',
  BE: 'brussels bruxelles antwerp ghent', CH: 'zurich zürich geneva genève lausanne basel', AT: 'vienna wien', PT: 'lisbon lisboa porto', IE: 'dublin cork', SE: 'stockholm gothenburg',
  DK: 'copenhagen', NO: 'oslo', FI: 'helsinki', PL: 'warsaw kraków krakow wrocław', AE: 'uae|dubai|abu dhabi', SA: 'ksa riyadh jeddah', QA: 'doha', EG: 'cairo alexandria', TN: 'tunis sfax',
  DZ: 'alger algiers oran', SN: 'dakar', CI: 'abidjan', IN: 'bangalore bengaluru mumbai delhi hyderabad pune chennai', AU: 'sydney melbourne brisbane', SG: 'singapour', JP: 'tokyo', TR: 'istanbul ankara', BR: 'são paulo sao paulo', MX: 'mexico city',
};
const REGIONS = [
  [/\b(europe|eu|european union|emea)\b/i, 'AT BE BG CH CY CZ DE DK EE ES FI FR GB GR HR HU IE IS IT LT LU LV MT NL NO PL PT RO SE SI SK'],
  [/\b(africa|mena|emea|maghreb)\b/i, 'MA DZ TN EG SN CI NG KE ZA GH'], [/\b(mena|middle east)\b/i, 'MA DZ TN EG AE SA QA KW BH OM JO LB'],
  [/\b(north america|americas)\b/i, 'US CA MX'], [/\b(latam|latin america|americas|south america)\b/i, 'AR BR CL CO MX PE UY'], [/\b(asia|apac)\b/i, 'IN SG JP CN HK KR MY PH TH VN ID AU NZ'],
];
const has = (text, word) => new RegExp(`(?<![\\p{L}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'iu').test(text);

// Is a posting's stated location open to one of these countries? No location, or "anywhere", counts as yes.
export function inCountries(location, codes) {
  const text = String(location ?? '').trim();
  if (!codes?.length || !text) return true;
  const rest = text.replace(/\b(fully|100%|remote|télétravail|worldwide|anywhere|global)\b/gi, '').replace(/[^\p{L}]/gu, '');
  if (!rest || /\b(worldwide|anywhere|global)\b/i.test(text)) return true;
  return codes.some((code) => {
    const also = ALSO[code] ?? '';
    const words = [...['en', 'fr', 'ar'].map((l) => countryName(code, l)), ...(also.includes('|') ? also.split('|') : also.split(' '))];
    return words.some((w) => w && has(text, w)) || (code === 'US' && /\bUS\b/.test(text))
      || REGIONS.some(([re, list]) => re.test(text) && list.split(' ').includes(code));
  });
}
