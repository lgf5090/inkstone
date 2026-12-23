/** Word banks for the extended test profile. None of these values are real. */

export const OCCUPATIONS = [
  'Runner',
  'Cashier',
  'Teacher',
  'Designer',
  'Engineer',
  'Analyst',
  'Consultant',
  'Nurse',
  'Driver',
  'Chef',
  'Photographer',
  'Writer',
  'Accountant',
  'Architect',
  'Barista',
  'Electrician',
  'Librarian',
  'Mechanic',
  'Planner',
  'Researcher',
  'Sales Associate',
  'Social Worker',
  'Technician',
  'Translator',
  'Veterinarian',
] as const

export const COMPANY_NAMES = [
  'Prospa-Pal',
  'Northwind Studio',
  'Blue Harbor Labs',
  'Copperline Goods',
  'Daybreak Logistics',
  'Evergreen Works',
  'Fieldnote Media',
  'Granite Peak',
  'Harbor & Finch',
  'Inkwell Partners',
  'Juniper Supply',
  'Keystone Services',
  'Lighthouse Digital',
  'Maple Street Co.',
  'Nimbus Trading',
  'Oak & Atlas',
  'Pinecrest Foods',
  'Quarry Lane',
  'Riverbend Group',
  'Summit Retail',
  'Thistle & Co.',
  'Union Square Works',
  'Vista Analytics',
  'Willow Creek',
] as const

export const COMPANY_SIZES = [
  '1-10 employees',
  '11-50 employees',
  '51-200 employees',
  '201-500 employees',
  '501-1000 employees',
  '1000+ employees',
] as const

export const EMPLOYMENT_STATUSES = [
  'Employed',
  'Self-employed',
  'Retired',
  'Student',
  'Unemployed',
] as const

export const HAIR_COLORS = ['Black', 'Brown', 'Blonde', 'Red', 'Gray'] as const
export const BLOOD_TYPES = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const

export const OPERATING_SYSTEMS = [
  'Windows 11',
  'Windows 10',
  'macOS 15',
  'Ubuntu 24.04',
  'Android 15',
  'iOS 18',
] as const

export const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_1) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
] as const

export const EDUCATION_LEVELS = [
  'High School',
  "Bachelor's degree",
  "Master's degree",
  'Doctorate',
  'Associate degree',
  'Vocational training',
] as const

export const SECURITY_QUESTIONS = [
  'What was the name of your first pet?',
  'What city were you born in?',
  "What is your mother's maiden name?",
  'What was your first car?',
  'What is the name of your favorite teacher?',
  'What street did you grow up on?',
] as const

export const SECURITY_ANSWERS = [
  'sunrise',
  'bluebird',
  'copper',
  'willow',
  'harbor',
  'maple',
  'silver',
  'orchard',
  'meadow',
  'lantern',
  'pebble',
  'cobalt',
] as const

export const HOMEPAGE_WORDS = [
  'northwind',
  'blueharbor',
  'copperline',
  'daybreak',
  'evergreen',
  'fieldnote',
  'granitepeak',
  'inkwell',
  'juniper',
  'keystone',
  'lighthouse',
  'maplewood',
  'nimbus',
  'oakatlas',
  'pinecrest',
  'riverbend',
  'summit',
  'thistle',
  'vista',
  'willowcreek',
] as const

export const CURRENCY_BY_COUNTRY: Readonly<Record<string, { symbol: string; min: number; max: number }>> = {
  us: { symbol: '$', min: 2600, max: 7800 },
  ca: { symbol: 'C$', min: 2800, max: 8200 },
  gb: { symbol: '£', min: 1800, max: 5600 },
  au: { symbol: 'A$', min: 3200, max: 8600 },
  de: { symbol: '€', min: 2200, max: 6400 },
  fr: { symbol: '€', min: 2100, max: 6100 },
  cn: { symbol: '¥', min: 6000, max: 22000 },
  hk: { symbol: 'HK$', min: 14000, max: 42000 },
  jp: { symbol: '¥', min: 220000, max: 620000 },
  sg: { symbol: 'S$', min: 3200, max: 8800 },
  tr: { symbol: '₺', min: 18000, max: 62000 },
  ru: { symbol: '₽', min: 60000, max: 180000 },
  tw: { symbol: 'NT$', min: 30000, max: 90000 },
  kr: { symbol: '₩', min: 2400000, max: 6200000 },
  it: { symbol: '€', min: 1600, max: 4800 },
  es: { symbol: '€', min: 1500, max: 4500 },
  nl: { symbol: '€', min: 2200, max: 6200 },
  my: { symbol: 'RM', min: 3000, max: 9500 },
  th: { symbol: '฿', min: 18000, max: 65000 },
  ph: { symbol: '₱', min: 18000, max: 65000 },
  ar: { symbol: 'AR$', min: 450000, max: 1500000 },
  vn: { symbol: '₫', min: 8000000, max: 30000000 },
  br: { symbol: 'R$', min: 2500, max: 12000 },
  in: { symbol: '₹', min: 25000, max: 150000 },
  id: { symbol: 'Rp', min: 5000000, max: 25000000 },
  mx: { symbol: 'MX$', min: 12000, max: 60000 },
  za: { symbol: 'R', min: 15000, max: 70000 },
  nz: { symbol: 'NZ$', min: 4500, max: 12000 },
  ie: { symbol: '€', min: 2200, max: 6200 },
  ch: { symbol: 'CHF', min: 4500, max: 11000 },
  se: { symbol: 'kr', min: 28000, max: 65000 },
  no: { symbol: 'kr', min: 32000, max: 75000 },
}
