import type { AddressCountryCode, AddressGenerationOptions, GeneratedAddress } from '../types'
import { getCountryData } from '../data'
import type { CityData, CountryData, DistrictData, RegionData } from '../data/types'
import { createRng, pad2, randomSeed, type Rng } from './random'
import {
  formatFullAddress,
  formatStreet,
  resolveCountryName,
  resolveText,
  toTraditionalText,
} from './format'
import { generatePassportNumber, generateIdNumber, resolveIdLabel, type Birthday } from './identity'
import { generatePaymentCard } from './payment-card'
import { generatePostalCode } from './postal'
import { generatePhoneNumber } from './phone'
import { generateEmail, generateTempEmail } from './email'
import { generateExtendedProfile } from './profile'
import { transliteratePersonName } from './transliteration'
import { buildTranslatedAddresses } from './translation'

function pickRegion(rng: Rng, country: CountryData, regionCode?: string | null): RegionData {
  if (regionCode) {
    const region = country.regions[regionCode]
    if (region) return region
  }
  return rng.pick(Object.values(country.regions))
}

function pickCity(rng: Rng, region: RegionData): CityData {
  return rng.pick(region.cities)
}

interface PickedLocation {
  region: RegionData
  city: CityData
  district?: DistrictData
}

function findDistrict(country: CountryData, districtCode: string): PickedLocation | null {
  for (const region of Object.values(country.regions)) {
    for (const city of region.cities) {
      const district = city.districts?.find((item) => item.code === districtCode)
      if (district) return { region, city, district }
    }
  }
  return null
}

function pickLocation(
  rng: Rng,
  country: CountryData,
  regionCode?: string | null,
  districtCode?: string | null,
): PickedLocation {
  const matched = districtCode ? findDistrict(country, districtCode) : null
  if (matched) return matched
  const region = pickRegion(rng, country, regionCode)
  const city = pickCity(rng, region)
  const district = city.districts && city.districts.length > 0 ? rng.pick(city.districts) : undefined
  return { region, city, district }
}

function generateBirthday(rng: Rng): Birthday {
  return {
    year: rng.int(1965, 2004),
    month: rng.int(1, 12),
    day: rng.int(1, 28),
  }
}

function birthdayToIso(birthday: Birthday): string {
  return `${birthday.year}-${pad2(birthday.month)}-${pad2(birthday.day)}`
}

const UNIT_LETTERS = 'ABCDEFGH'

function generateUnit(country: AddressCountryCode, rng: Rng): string {
  if (rng.int(0, 99) >= 40) return ''
  switch (country) {
    case 'gb':
      return `Flat ${rng.int(1, 99)}`
    case 'de':
      return `Whg. ${rng.int(1, 99)}`
    case 'fr':
      return `Bât. ${rng.pick(UNIT_LETTERS.split(''))}, Apt ${rng.int(1, 99)}`
    default:
      return `Apt ${rng.int(1, 999)}${rng.pick(UNIT_LETTERS.split(''))}`
  }
}

export function generateAddress(options: AddressGenerationOptions): GeneratedAddress {
  const country = getCountryData(options.country)
  const seed = options.seed?.trim() || randomSeed()
  const rng = createRng(seed)
  const { region, city, district } = pickLocation(
    rng,
    country,
    options.regionCode,
    options.districtCode,
  )
  const streetName = rng.pick(country.streets)
  const houseNumber = rng.int(1, 999)
  const sexuallyFemale = rng.bool()
  const gender = sexuallyFemale ? 'female' : 'male'
  const birthday = generateBirthday(rng)
  const isoBirthday = birthdayToIso(birthday)
  const zip = generatePostalCode(
    country.postalRule,
    rng,
    district?.postalPrefix ?? city.postalPrefix,
  )
  const firstNameRaw = rng.pick(country.firstNames)
  const lastNameRaw = rng.pick(country.lastNames)

  let firstName = firstNameRaw
  let lastName = lastNameRaw
  const unit = generateUnit(country.code, rng)
  let street = formatStreet(country.code, streetName, houseNumber)
  if (country.code === 'hk' && options.displayMode === 'native') {
    firstName = toTraditionalText(firstName)
    lastName = toTraditionalText(lastName)
    street = toTraditionalText(street)
  }

  const countryName = resolveCountryName(country, options.displayMode, options.locale)
  const regionName = resolveText(region.names, options.displayMode, options.locale, country.code)
  const cityName = resolveText(city.names, options.displayMode, options.locale, country.code)
  const districtName = district
    ? resolveText(district.names, options.displayMode, options.locale, country.code)
    : ''
  const stateFull = region.fullName || regionName
  const addressAlias = city.addressAlias || ''
  const translations = buildTranslatedAddresses({
    country,
    region,
    city,
    district,
    streetName,
    houseNumber,
    zip,
  })

  const fullAddress = formatFullAddress({
    country: country.code,
    street,
    unit,
    city: cityName,
    district: districtName,
    regionCode: region.code,
    regionName,
    zip,
    countryName,
  })

  const profile = generateExtendedProfile(rng, country.code, firstName, lastName, gender)
  const card = generatePaymentCard(rng)

  return {
    country: country.code,
    countryName,
    regionCode: region.code,
    regionName,
    state: regionName,
    stateCode: region.code,
    stateFull,
    city: cityName,
    district: districtName,
    street,
    unit,
    addressAlias,
    zip,
    fullAddress,
    translatedAddress: translations.translatedAddress,
    translatedAddressZh: translations.translatedAddressZh,

    firstName,
    lastName,
    fullNameTransliterated: transliteratePersonName(country.code, firstNameRaw, lastNameRaw),
    gender,
    birthday: isoBirthday,
    title: profile.title,
    hairColor: profile.hairColor,

    phone: generatePhoneNumber(country.phoneRule, rng, country.phoneAreaCodes),
    email: generateEmail(rng, country.code, firstName, lastName),
    fax: generatePhoneNumber(country.phoneRule, rng, country.phoneAreaCodes),
    tempEmail: generateTempEmail(rng),

    idLabel: resolveIdLabel(country.identityRule),
    idNumber: generateIdNumber(country.identityRule, rng, {
      country: country.code,
      regionCode: region.code,
      birthday,
      gender,
    }),
    passportNumber: generatePassportNumber(country.passportRule, rng),

    cardBrand: card.brand,
    cardNumber: card.number,
    cardExpiry: card.expiry,
    cardCvv: card.cvv,

    occupation: profile.occupation,
    companyName: profile.companyName,
    companySize: profile.companySize,
    employmentStatus: profile.employmentStatus,
    monthlySalary: profile.monthlySalary,

    username: profile.username,
    password: profile.password,
    personalHomepage: profile.personalHomepage,
    securityQuestion: profile.securityQuestion,
    securityAnswer: profile.securityAnswer,

    height: profile.height,
    weight: profile.weight,
    bloodType: profile.bloodType,

    os: profile.os,
    guid: profile.guid,
    userAgent: profile.userAgent,

    educationLevel: profile.educationLevel,

    seed,
    generatedAt: Date.now(),
  }
}
