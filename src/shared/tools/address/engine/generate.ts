import { tify } from 'chinese-conv/phrase'
import type { AddressGenerationOptions, GeneratedAddress } from '../types'
import { getCountryData } from '../data'
import type { CityData, CountryData, RegionData } from '../data/types'
import { createRng, pad2, randomSeed, type Rng } from './random'
import {
  formatFullAddress,
  formatStreet,
  resolveCountryName,
  resolveText,
} from './format'
import { generatePassportNumber, generateIdNumber, resolveIdLabel, type Birthday } from './identity'
import { generatePaymentCard } from './payment-card'
import { generatePostalCode } from './postal'
import { generatePhoneNumber } from './phone'
import { generateEmail, generateTempEmail } from './email'
import { generateExtendedProfile } from './profile'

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

export function generateAddress(options: AddressGenerationOptions): GeneratedAddress {
  const country = getCountryData(options.country)
  const seed = options.seed?.trim() || randomSeed()
  const rng = createRng(seed)
  const region = pickRegion(rng, country, options.regionCode)
  const city = pickCity(rng, region)
  const streetName = rng.pick(country.streets)
  const houseNumber = rng.int(1, 999)
  const sexuallyFemale = rng.bool()
  const gender = sexuallyFemale ? 'female' : 'male'
  const birthday = generateBirthday(rng)
  const isoBirthday = birthdayToIso(birthday)
  const zip = generatePostalCode(country.postalRule, rng, city.postalPrefix)
  const firstNameRaw = rng.pick(country.firstNames)
  const lastNameRaw = rng.pick(country.lastNames)

  let firstName = firstNameRaw
  let lastName = lastNameRaw
  let street = formatStreet(country.code, streetName, houseNumber)
  if (country.code === 'hk' && options.displayMode === 'native') {
    firstName = tify(firstName)
    lastName = tify(lastName)
    street = tify(street)
  }

  const countryName = resolveCountryName(country, options.displayMode, options.locale)
  const regionName = resolveText(region.names, options.displayMode, options.locale, country.code)
  const cityName = resolveText(city.names, options.displayMode, options.locale, country.code)

  const fullAddress = formatFullAddress({
    country: country.code,
    street,
    city: cityName,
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
    city: cityName,
    street,
    zip,
    fullAddress,

    firstName,
    lastName,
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
