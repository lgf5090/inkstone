/** Provides typed runtime localization with on-demand locale loading. */
import { useSyncExternalStore } from 'react';
import type { AppLocale } from '@shared/types';
import type { MessageKey } from '@shared/locales/en-US';
import { LOCALE_STORAGE_KEY } from './runtime';
type Params = Record<string, string | number | boolean | null | undefined>;
const STORAGE_KEY = LOCALE_STORAGE_KEY;
const listeners = new Set<() => void>();
const messages: Record<AppLocale, Record<string, string>> = {
    'en-US': {},
    'zh-CN': {},
};
let enMessagesCache: Record<string, string> | null = null;
const apiCodeMessages: Record<string, MessageKey> = {
    unauthenticated: 'api.error.unauthenticated',
    forbidden: 'api.error.forbidden',
    not_found: 'api.error.not_found',
    conflict: 'api.error.conflict',
    bad_request: 'api.error.bad_request',
    payload_too_large: 'api.error.payload_too_large',
    storage_unavailable: 'api.error.storage_unavailable',
    internal: 'api.error.internal',
    invalid_username: 'api.error.invalid_username',
    invalid_profile_name: 'api.error.invalid_profile_name',
    invalid_avatar: 'api.error.invalid_avatar',
    weak_password: 'api.error.weak_password',
    username_taken: 'api.error.username_taken',
    invalid_credentials: 'api.error.invalid_credentials',
    invalid_two_factor_code: 'api.error.invalid_two_factor_code',
    wrong_password: 'api.error.wrong_password',
    too_many_attempts: 'api.error.too_many_attempts',
    registration_closed: 'api.error.registration_closed',
    server_misconfigured: 'api.error.server_misconfigured',
    apitester_blocked_target: 'development.apitester.error.blocked_target',
    database_read_only: 'api.error.database_read_only',
    database_production_confirm: 'api.error.database_production_confirm',
    database_connection_limit: 'api.error.database_connection_limit',
    database_credential_missing: 'api.error.database_credential_missing',
    database_query_timeout: 'api.error.database_query_timeout',
    apitester_upstream_unreachable: 'development.apitester.error.upstream_unreachable',
    apitester_request_timeout: 'development.apitester.error.request_timeout',
    apitester_state_conflict: 'development.apitester.error.state_conflict',
    apitester_workspace_limit: 'development.apitester.error.workspace_limit',
    apitester_last_workspace: 'development.apitester.error.last_workspace',
    apitester_file_too_large: 'development.apitester.error.file_too_large',
    apitester_quota_exceeded: 'development.apitester.error.quota',
    apitester_too_many_sockets: 'development.apitester.error.too_many_sockets',
    apitester_origin_not_trusted: 'development.apitester.error.origin',
    apitester_ticket_not_found: 'development.apitester.error.ticket',
    apitester_ticket_expired: 'development.apitester.error.ticket',
    apitester_upgrade_required: 'development.apitester.error.upgrade',
    apitester_token_redirect: 'development.apitester.error.token_redirect',
    apitester_state_too_large: 'development.apitester.error.too_large',
    apitester_history_too_large: 'development.apitester.error.too_large',
    two_factor_already_enabled: 'api.error.two_factor_already_enabled',
    two_factor_challenge_expired: 'api.error.two_factor_challenge_expired',
    two_factor_not_enabled: 'api.error.two_factor_not_enabled',
    two_factor_setup_expired: 'api.error.two_factor_setup_expired',
    two_factor_unavailable: 'api.error.two_factor_unavailable',
    reader_space_exceeded: 'api.error.reader_space_exceeded',
    reader_book_quota_exceeded: 'api.error.reader_book_quota_exceeded',
    reader_book_too_large: 'api.error.reader_book_too_large',
    reader_fetch_failed: 'api.error.reader_fetch_failed',
    note_quota_exceeded: 'api.error.note_quota_exceeded',
    realtime_refused: 'api.error.realtime_refused',
    credential_unreadable: 'api.error.credential_unreadable',
    music_provider_unavailable: 'api.error.music_provider_unavailable',
    music_provider_auth_required: 'api.error.music_provider_auth_required',
    music_vip_required: 'api.error.music_vip_required',
    music_source_unsupported: 'api.error.music_source_unsupported',
    music_source_disabled: 'api.error.music_source_disabled',
    music_mount_required: 'api.error.music_mount_required',
    music_heart_unavailable: 'api.error.music_heart_unavailable',
    music_source_unavailable: 'api.error.music_source_unavailable',
    music_preview_only: 'api.error.music_preview_only',
    music_storage_unavailable: 'api.error.music_storage_unavailable',
    music_quota_exceeded: 'api.error.music_quota_exceeded',
    music_upload_invalid: 'api.error.music_upload_invalid',
    music_upload_name_conflict: 'api.error.music_upload_name_conflict',
    music_upload_busy: 'api.error.music_upload_busy',
    music_subsonic_test_failed: 'api.error.music_subsonic_test_failed',
    music_lyrics_unavailable: 'api.error.music_lyrics_unavailable',
    music_recognition_disabled: 'api.error.music_recognition_disabled',
    music_recognition_invalid: 'api.error.music_recognition_invalid',
    music_recognition_unavailable: 'api.error.music_recognition_unavailable',
    cloudflare_upstream: 'api.error.cloudflare_upstream',
    cloudflare_not_configured: 'api.error.cloudflare_not_configured',
    cloudflare_credential_refused: 'api.error.cloudflare_credential_refused',
    cloudflare_load_balancing_unavailable: 'api.error.cloudflare_load_balancing_unavailable',
    cloudflare_quota_exceeded: 'api.error.cloudflare_quota_exceeded',
    github_rate_limited: 'development.github.errors.rate_limited',
    github_forbidden: 'development.github.errors.permission_required',
    github_invalid_query: 'development.github.errors.invalid_query',
    github_token_invalid: 'development.github.errors.token_invalid',
    github_token_required: 'development.github.errors.token_required',
    github_not_found: 'development.github.errors.not_found',
    github_upstream: 'development.github.errors.upstream',
    gist_truncated: 'development.github.errors.gist_truncated',
    icons_not_found: 'development.icons.errors.not_found',
    icons_invalid_format: 'development.icons.errors.invalid_format',
    icons_file_too_large: 'development.icons.errors.file_too_large',
    icons_svg_rejected: 'development.icons.errors.svg_rejected',
    icons_quota_exceeded: 'development.icons.errors.quota_exceeded',
    icons_import_incomplete: 'development.icons.errors.import_incomplete',
    icons_import_fetch_failed: 'development.icons.errors.import_fetch_failed',
    icons_export_expired: 'development.icons.errors.export_expired',
    icons_job_not_found: 'development.icons.errors.job_not_found',
    icons_job_conflict: 'development.icons.errors.job_conflict',
    icons_job_canceled: 'development.icons.errors.job_canceled',
    icons_wasm_unavailable: 'development.icons.errors.wasm_unavailable',
    icons_zip_rejected: 'development.icons.errors.zip_rejected',
    icons_settings_invalid: 'development.icons.errors.settings_invalid',
    icons_share_expired: 'development.icons.errors.share_expired',
    icons_share_password_required: 'development.icons.errors.share_password_required',
    icons_share_password_invalid: 'development.icons.errors.share_password_invalid',
    youtube_not_configured: 'youtube.error.not_configured',
    youtube_quota_exceeded: 'youtube.error.quota_exceeded',
    youtube_upstream: 'youtube.error.upstream',
    youtube_not_found: 'youtube.error.not_found',
    youtube_invalid_input: 'youtube.error.invalid_input',
    clouddrive_path_invalid: 'clouddrive.error.path_invalid',
    clouddrive_quota_exceeded: 'clouddrive.error.quota_exceeded',
    clouddrive_read_only: 'clouddrive.error.read_only',
    clouddrive_mount_unavailable: 'clouddrive.error.mount_unavailable',
    clouddrive_upload_expired: 'clouddrive.error.upload_expired',
    clouddrive_share_locked: 'clouddrive.error.share_locked',
    clouddrive_share_expired: 'clouddrive.error.share_expired',
    dns_error: 'development.certhub.error.dns_error',
    acme_error: 'development.certhub.error.acme_error',
    ca_rate_limited: 'development.certhub.error.ca_rate_limited',
    ca_unavailable: 'development.certhub.error.ca_unavailable',
    vault_unavailable: 'development.certhub.error.vault_unavailable',
    clouddrive_share_disabled: 'clouddrive.error.share_disabled',
};
let englishMessageKeys = new Map<string, MessageKey>();
let locale: AppLocale = detectInitialLocale();
let resourcesVersion = 0;
let initPromise: Promise<void> | null = null;
const localeLoaders: Record<AppLocale, () => Promise<Record<string, string>>> = {
    'en-US': () => Promise.all([
        import('@shared/locales/en-US'),
        import('@shared/locales/en-US-imgbed'),
        import('@shared/locales/en-US-nav'),
        import('@shared/locales/en-US-youtube'),
        import('@shared/locales/en-US-clouddrive'),
        import('@shared/locales/en-US-clouddrive-admin'),
        import('@shared/locales/en-US-clouddrive-media'),
        import('@shared/locales/en-US-webssh'),
    ]).then(([m, imgbed, nav, youtube, clouddrive, admin, media, webssh]) => ({ ...m.EN_US_MESSAGES, ...imgbed.EN_US_IMGBED, ...nav.EN_US_NAV, ...youtube.EN_US_YOUTUBE, ...clouddrive.EN_US_CLOUDDRIVE, ...admin.EN_US_CLOUDDRIVE_ADMIN, ...media.EN_US_CLOUDDRIVE_MEDIA, ...webssh.EN_US_WEBSSH }) as unknown as Record<string, string>),
    'zh-CN': () => Promise.all([
        import('@shared/locales/zh-CN'),
        import('@shared/locales/zh-CN-imgbed'),
        import('@shared/locales/zh-CN-nav'),
        import('@shared/locales/zh-CN-youtube'),
        import('@shared/locales/zh-CN-clouddrive'),
        import('@shared/locales/zh-CN-clouddrive-admin'),
        import('@shared/locales/zh-CN-clouddrive-media'),
        import('@shared/locales/zh-CN-webssh'),
    ]).then(([m, imgbed, nav, youtube, clouddrive, admin, media, webssh]) => ({ ...m.ZH_CN_MESSAGES, ...imgbed.ZH_CN_IMGBED, ...nav.ZH_CN_NAV, ...youtube.ZH_CN_YOUTUBE, ...clouddrive.ZH_CN_CLOUDDRIVE, ...admin.ZH_CN_CLOUDDRIVE_ADMIN, ...media.ZH_CN_CLOUDDRIVE_MEDIA, ...webssh.ZH_CN_WEBSSH }) as unknown as Record<string, string>),
};
const loadedLocales = new Set<AppLocale>();
/**
 * The built-in template bodies are the one part of the catalog a reader may never
 * open, so they arrive on demand instead of riding the start-up locale chunk.
 * Registering them mutates the same table `t()` reads, which keeps lookups, the
 * language switch and the `resourcesVersion` signal exactly as they were.
 */
const noteTemplateBodyLoaders: Record<AppLocale, () => Promise<Record<string, string>>> = {
    'en-US': () => import('@shared/locales/en-US-note-template-content').then((m) => m.EN_US_NOTE_TEMPLATE_CONTENT as unknown as Record<string, string>),
    'zh-CN': () => import('@shared/locales/zh-CN-note-template-content').then((m) => m.ZH_CN_NOTE_TEMPLATE_CONTENT as unknown as Record<string, string>),
};
const loadedNoteTemplateBodies = new Set<AppLocale>();
async function ensureNoteTemplateBodiesLoaded(target: AppLocale): Promise<void> {
    if (loadedNoteTemplateBodies.has(target)) return;
    loadedNoteTemplateBodies.add(target);
    const bodies = await noteTemplateBodyLoaders[target]();
    messages[target] = { ...messages[target], ...bodies };
    if (target === 'en-US')
        enMessagesCache = { ...(enMessagesCache ?? {}), ...bodies };
    resourcesVersion += 1;
    listeners.forEach((listener) => listener());
}
export function ensureNoteTemplateContentLoaded(): Promise<void> {
    return Promise.all([ensureNoteTemplateBodiesLoaded('en-US'), ensureNoteTemplateBodiesLoaded(locale)])
        .then(() => undefined);
}
async function ensureLocaleLoaded(target: AppLocale): Promise<void> {
    if (loadedLocales.has(target)) return;
    const data = await localeLoaders[target]();
    messages[target] = data;
    loadedLocales.add(target);
    resourcesVersion += 1;
    if (target === 'en-US') {
        enMessagesCache = data;
        englishMessageKeys = new Map(Object.entries(data).map(([key, value]) => [value as string, key as MessageKey]));
    }
    listeners.forEach((listener) => listener());
}
export async function initI18n(): Promise<void> {
    if (initPromise) return initPromise;
    initPromise = (async () => {
        await ensureLocaleLoaded('en-US');
        if (locale !== 'en-US') await ensureLocaleLoaded(locale);
        // Preload the other locale in background for instant switching, but don't block init
        const other: AppLocale = locale === 'en-US' ? 'zh-CN' : 'en-US';
        if (!loadedLocales.has(other)) void ensureLocaleLoaded(other).catch((error) => {
            console.error('locale preload failed', other, error)
        });
        applyLocaleToDom();
    })();
    return initPromise;
}
/**
 * Locale boot for a surface that renders one language and no switcher.
 *
 * The app's own `initI18n` also preloads the other shipped locale for an instant switch; a public
 * reading surface has no switch, so that background chunk is traffic nobody asked for.
 */
export async function initI18nForReading(target: AppLocale): Promise<void> {
    await ensureLocaleLoaded('en-US');
    if (target !== 'en-US') await ensureLocaleLoaded(target);
    locale = target;
    applyLocaleToDom();
    listeners.forEach((listener) => listener());
}

export type { MessageKey };
export function t(key: MessageKey, params?: Params): string {
    const template = messages[locale][key] ?? enMessagesCache?.[key] ?? key;
    return interpolate(template, params);
}
function interpolate(template: string, params?: Params): string {
    if (!params)
        return template;
    return template.replace(/\{([A-Za-z0-9_]+)\}/g, (whole, name: string) => {
        const value = params[name];
        return value == null ? whole : String(value);
    });
}
/**
 * A count-bearing message in its `_one` / `_other` form.
 *
 * The catalogue has no plural engine, so every site that needed this grew a `count === 1 ? … : …`
 * expression by hand — and the navigation app shipped ten messages that read "1 visits".
 */
export function tCount(baseKey: string, count: number, params?: Params): string {
    const key = `${baseKey}_${count === 1 ? 'one' : 'other'}` as MessageKey;
    return t(key, { ...params, count });
}
export function localizedTexts(key: MessageKey): string[] {
    const order: AppLocale[] = locale === 'zh-CN' ? ['zh-CN', 'en-US'] : ['en-US', 'zh-CN'];
    const out: string[] = [];
    for (const target of order) {
        const value = messages[target][key] ?? (target === 'en-US' ? enMessagesCache?.[key] : undefined);
        if (value && !out.includes(value))
            out.push(value);
    }
    return out;
}
/**
 * `localizedTexts` with its parameters filled in: a value that was written into a note
 * while the interface spoke another language is still the same string, so a lookup keyed
 * on display text has to answer in every shipped language at once.
 */
export function localizedParams(key: MessageKey, params?: Params): string[] {
    return localizedTexts(key).map((template) => interpolate(template, params));
}
export function getLocaleResources(): number {
    return resourcesVersion;
}
export function useLocaleResources(): number {
    return useSyncExternalStore(subscribeLocale, getLocaleResources, getLocaleResources);
}
export function translateApiError(code: string, fallback: string): string {
    const key = apiCodeMessages[code];
    if (key)
        return t(key);
    if (!fallback)
        return t('api.error.unknown');
    // This translator ends by calling anything it cannot place a storage error, which is right for the
    // backup surfaces and wrong here: a DNS failure must not be reported as a storage failure.
    return translateServiceMessage(fallback, true);
}
function outputCapAdvice(message: string): string {
    return message.includes('assistant') ? t('assistant.error.raise_account_cap') : t('assistant.error.raise_model_cap');
}

export function translateAssistantMessage(message: string | null | undefined, knownOnly = false): string {
    if (!message || locale === 'en-US' || /[\u3400-\u9fff]/.test(message)) return message ?? '';
    const exact = translateServiceMessage(message, true);
    if (exact !== message) return exact;
    let match = /^The model was cut off at its (\d+)-token output limit, so the answer above stops where it does\. Raise (.+)$/i.exec(message);
    if (match) return t('assistant.error.output_cutoff', { limit: match[1], advice: outputCapAdvice(match[2]) });
    match = /^The model spent the whole (\d+)-token output allowance thinking and never wrote an answer\. Raise (.+)$/i.exec(message);
    if (match) return t('assistant.error.output_used_all', { limit: match[1], advice: outputCapAdvice(match[2]) });
    match = /^The assistant stopped at (\d+) while it was still working, so the answer above stops where it does\. Ask again to carry on from here\.$/i.exec(message);
    if (match) return t('assistant.error.turn_ceiling', { ceiling: match[1] });
    match = /^The assistant stopped at (\d+) while it was still working, and left no answer written to carry on from\. Ask it again\.$/i.exec(message);
    if (match) return t('assistant.error.turn_ceiling_empty', { ceiling: match[1] });
    match = /^The model wrote only its thinking and no answer\. Raise (.+)$/i.exec(message);
    if (match) return t('assistant.error.thinking_only', { advice: outputCapAdvice(match[1]) });
    if (message === 'The assistant ran its tools, but the model wrote no answer afterwards. Try asking again.') return t('assistant.error.tools_no_answer');
    if (message === 'I could not produce an answer this time. Try rephrasing, or check the model in Assistant settings.') return t('assistant.error.no_answer');
    if (message.startsWith('The model declined to answer,')) return t('assistant.error.refused');
    if (message.startsWith('The provider cut this reply short under its own content rules,')) return t('assistant.error.filtered');
    if (message === 'Nothing to retry.') return t('assistant.error.nothing_to_retry');
    if (message === 'There is no answer to continue.') return t('assistant.error.no_answer_to_continue');
    if (message === 'That answer has nothing to continue from; ask it again instead.') return t('assistant.error.empty_answer_to_continue');
    if (message.startsWith('This account has reached its chat attachment limit')) return t('assistant.error.attachment_quota');
    if (message === 'The current password is incorrect') return t('assistant.error.wrong_password');
    if (message === 'A stored credential could not be decrypted. Enter it again.') return t('assistant.error.credential_unreadable');
    return knownOnly ? message : t('assistant.error.provider_detail');
}

export function translateServiceMessage(message: string | null | undefined, knownOnly = false): string {
    if (!message || locale === 'en-US')
        return message ?? '';
    const exactKey = englishMessageKeys.get(message);
    if (exactKey)
        return t(exactKey);
    let match = /^Write succeeded but read failed:\s*(.+)$/i.exec(message);
    if (match)
        return t('backup.service.read_failed', { details: match[1] });
    match = /^Server returned HTTP\s+(\d{3})$/i.exec(message);
    if (match)
        return t('backup.service.http_error', { status: match[1] });
    match = /^Write test failed:\s*HTTP\s+(\d{3})$/i.exec(message);
    if (match)
        return t('backup.service.write_test_failed', { status: match[1] });
    match = /^Creating folder\s+(.+?)\s+failed:\s*HTTP\s+(\d{3})$/i.exec(message);
    if (match)
        return t('backup.service.create_folder_failed', { path: match[1], status: match[2] });
    match = /^Path not found:\s*(.+)$/i.exec(message);
    if (match)
        return t('backup.service.path_not_found', { path: match[1] });
    match = /^Upload\s+(.+?)\s+failed:\s*HTTP\s+(\d{3})$/i.exec(message);
    if (match)
        return t('backup.service.upload_failed', { path: match[1], status: match[2] });
    match = /^Read and write succeeded, but the test file could not be removed:\s*HTTP\s+(\d{3})$/i.exec(message);
    if (match)
        return t('backup.service.cleanup_failed', { status: match[1] });
    if (message === 'Old backup cleanup will continue after the next successful backup') return t('backup.service.cleanup_pending');
    if (knownOnly) return message;
    const http = /HTTP\s+\d{3}/i.exec(message)?.[0];
    return `${t('backup.error.storage_service')}${http ? ` (${http})` : ''}`;
}
export function getLocale(): AppLocale {
    return locale;
}
export function setLocale(next: AppLocale, persist = true): Promise<void> {
    if (next !== 'zh-CN' && next !== 'en-US')
        return Promise.resolve();
    locale = next;
    if (persist) {
        try {
            localStorage.setItem(STORAGE_KEY, next);
        }
        catch {
            // Persisting the choice is a convenience, not the switch itself: the locale is already
            // set in memory above, so a browser that refuses storage (private mode, a full quota)
            // must not fail the language change.
        }
    }
    if (loadedLocales.has(next)) {
        applyLocaleToDom();
        listeners.forEach((listener) => listener());
        return Promise.resolve();
    }
    return ensureLocaleLoaded(next).then(() => {
        applyLocaleToDom();
        listeners.forEach((listener) => listener());
    }).catch((error) => {
        console.error('locale switch failed', next, error);
    });
}
export async function setLocaleAsync(next: AppLocale, persist = true): Promise<void> {
    setLocale(next, persist);
    if (!loadedLocales.has(next)) await ensureLocaleLoaded(next);
}
export function subscribeLocale(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}
export function useLocale(): AppLocale {
    return useSyncExternalStore(subscribeLocale, getLocale, getLocale);
}
/**
 * Subscribes a component that calls {@link t} during render to the two things that change what `t`
 * answers: the active locale, and the resource version this locale's messages arrive under. A board
 * rendered outside the app's own locale-aware tree would otherwise keep last locale's copy after a
 * language switch, because React has no other reason to run its render again.
 */
export function useLocaleRepaint(): void {
    useLocale();
    useLocaleResources();
}
export function localeTag(): string {
    return locale;
}
function detectInitialLocale(): AppLocale {
    // Reading a choice saved on an earlier visit. A storage this browser refuses to read is the same case
    // as no saved choice, which is the line below: answer from navigator.language. Nothing has been shown
    // yet, so there is no action here to fail.
    try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved === 'zh-CN' || saved === 'en-US')
            return saved;
    }
    catch {
        // Stored language is optional; fall back to the browser language below.
    }
    return navigator.language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}
function applyLocaleToDom(): void {
    // Only a browser has a document to paint, and a caller without one is a test seeding through a
    // client store under the node environment: the locale it reads is the one already in memory, so
    // there is nothing here for such a caller to want.
    if (typeof document === 'undefined')
        return;
    document.documentElement.lang = locale;
    document.title = t('app.document_title');
    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (description)
        description.content = t('app.meta_description');
    const bootLabel = document.querySelector<HTMLElement>('#boot [data-boot-label]');
    if (bootLabel)
        bootLabel.textContent = t('app.boot_label');
}
applyLocaleToDom();
