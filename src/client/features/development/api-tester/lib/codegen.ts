/** Multi-language HTTP request code generator aggregator. */
import type { CodegenRequest, CodegenLanguage } from './codegen-types'
import { authGenerationNotice, binaryNotice, multipartNotice } from './codegen-helpers'
import { SHELL_JS_LANGUAGES } from './codegen-languages-shell-js'
import { PYTHON_GO_LANGUAGES } from './codegen-languages-python-go'
import { JAVA_LANGUAGES } from './codegen-languages-java'
import { PHP_RUBY_LANGUAGES } from './codegen-languages-php-ruby'
import { SYSTEMS_LANGUAGES } from './codegen-languages-systems'
import { MOBILE_FP_LANGUAGES } from './codegen-languages-mobile-fp'

export type { CodegenLanguage, CodegenRequest } from './codegen-types'

export const CODEGEN_LANGUAGES: CodegenLanguage[] = [
  ...SHELL_JS_LANGUAGES,
  ...PYTHON_GO_LANGUAGES,
  ...JAVA_LANGUAGES,
  ...PHP_RUBY_LANGUAGES,
  ...SYSTEMS_LANGUAGES,
  ...MOBILE_FP_LANGUAGES,
]

// Generate code for a language id. Unknown ids return an empty string.
export function generateCode(langId: string, req: CodegenRequest): string {
  const lang = CODEGEN_LANGUAGES.find((l) => l.id === langId);
  if (!lang) {
    return "";
  }
  const code = lang.generate(req);
  if (!code) {
    return "";
  }
  let result = code;
  // cURL, HTTPie and the Python generators emit real file uploads from `formFields`; every other
  // target keeps the multipart text body and gets a comment naming the files the reader still has
  // to attach.
  if (lang.id !== "curl" && lang.id !== "httpie" && lang.id !== "python-requests" && lang.id !== "python-httpx") {
    const notice = multipartNotice(req, lang.id);
    if (notice) result += "\n" + notice;
  }
  const authNote = authGenerationNotice(req, lang.id);
  if (authNote) result += "\n" + authNote;
  return req.bodyType === "binary" ? result + "\n" + binaryNotice(lang.id) : result;
}
