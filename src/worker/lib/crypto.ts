/**
 * Credential encryption helpers, grouped by domain.
 *
 * The vault transport lives in `crypto-vault.ts`; each domain file owns its scope, validation rules
 * and encryption wrappers so a change to one credential kind does not touch the others.
 */
export { CryptoUnavailableError, vaultRequest } from './crypto-vault'
export { encryptSecret, decryptSecret, encryptCloudDriveCredentials, decryptCloudDriveCredentials, encryptWebsshSecret, decryptWebsshSecret, YOUTUBE_SETTINGS_SECRET_SCOPE, encryptYoutubeApiKey, decryptYoutubeApiKey, encryptTotpSecret, decryptTotpSecret, encryptAssistantKey, decryptAssistantKey, encryptNavSecret, decryptNavSecret } from './crypto-app-secrets'
export type { WebsshSecretRecord } from './crypto-app-secrets'
export { IMGBED_SETTINGS_SECRET_SCOPE, encryptImgbedSecret, decryptImgbedSecret, encryptEmailSecret, decryptEmailSecret, encryptMusicMountToken, decryptMusicMountToken, encryptMusicMountSecret, decryptMusicMountSecret, encryptMusicSubsonicToken, decryptMusicSubsonicToken, encryptMusicScrobbleToken, decryptMusicScrobbleToken, encryptMusicCookie, decryptMusicCookie, encryptDatabaseSecret, decryptDatabaseSecret, encryptGithubToken, decryptGithubToken } from './crypto-service-secrets'
export { encryptApiTesterState, decryptApiTesterState, encryptApiTesterHistory, decryptApiTesterHistory, encryptApiTesterFileKey, decryptApiTesterFileKey, encryptApiTesterWsTicket, decryptApiTesterWsTicket } from './crypto-apitester-secrets'
export { encryptCloudflareAccountSecret, decryptCloudflareAccountSecret, encryptMcpOAuth, decryptMcpOAuth, encryptChannelConfig, decryptChannelConfig, encryptMemoWebhookSecret, decryptMemoWebhookSecret, encryptNoteWebhookSecret, decryptNoteWebhookSecret, encryptProjectIntegrationConfig, decryptProjectIntegrationConfig, encryptProjectWebhookSecret, decryptProjectWebhookSecret, encryptCerthubAccountKey, decryptCerthubAccountKey, encryptCerthubOrderKey, decryptCerthubOrderKey, encryptCerthubDeploySecret, decryptCerthubDeploySecret, encryptCerthubDnsCredential, decryptCerthubDnsCredential } from './crypto-platform-secrets'
export { encryptCalendarCredential, decryptCalendarCredential, encryptCalendarOAuthVerifier, encryptCloudflareOAuthVerifier, decryptCloudflareOAuthVerifier, decryptCalendarOAuthVerifier } from './crypto-calendar-secrets'

export type { ImgbedSecretRecord } from './crypto-service-secrets'
export type { CalendarCredentialPayload } from './crypto-calendar-secrets'
