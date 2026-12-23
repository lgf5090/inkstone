/** Pure request normalization and escaping helpers shared by code generators. */
import type { CodegenRequest } from './codegen-types'

export function base64Encode(s: string): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const bytes = new TextEncoder().encode(s);
  let result = "";
  let i = 0;
  while (i < bytes.length) {
    const b1 = bytes[i++];
    const b2 = i < bytes.length ? bytes[i++] : -1;
    const b3 = i < bytes.length ? bytes[i++] : -1;
    result += chars[b1 >> 2];
    result += chars[((b1 & 0x03) << 4) | (b2 >= 0 ? b2 >> 4 : 0)];
    result += b2 >= 0 ? chars[((b2 & 0x0f) << 2) | (b3 >= 0 ? b3 >> 6 : 0)] : "=";
    result += b3 >= 0 ? chars[b3 & 0x3f] : "=";
  }
  return result;
}

export function buildUrl(req: CodegenRequest): string {
  const params: Array<{ key: string; value: string }> = [];
  for (const p of req.queryParams) {
    if (p.enabled) {
      params.push({ key: p.key, value: p.value });
    }
  }
  if (req.auth && req.auth.type === "apikey_query" && req.auth.keyName && req.auth.keyValue) {
    params.push({ key: req.auth.keyName, value: req.auth.keyValue });
  }
  if (params.length === 0) {
    return req.url;
  }
  const query = params
    .map((p) => encodeURIComponent(p.key) + "=" + encodeURIComponent(p.value))
    .join("&");
  // A fragment is not part of what the server receives: `?a=1#frag` appending after `#` would turn the
  // parameters into fragment text and send none of them.
  const hashIndex = req.url.indexOf("#");
  const base = hashIndex === -1 ? req.url : req.url.slice(0, hashIndex);
  const fragment = hashIndex === -1 ? "" : req.url.slice(hashIndex);
  const separator = base.includes("?") ? (base.endsWith("?") ? "" : "&") : "?";
  return base + separator + query + fragment;
}

export function buildHeaders(req: CodegenRequest): Array<{ key: string; value: string }> {
  const map = new Map<string, { key: string; value: string }>();
  for (const h of req.headers) {
    if (h.enabled) {
      map.set(h.key.toLowerCase(), { key: h.key, value: h.value });
    }
  }
  if (req.auth) {
    if (req.auth.type === "bearer" && req.auth.token) {
      map.set("authorization", { key: "Authorization", value: (req.auth.tokenType || "Bearer") + " " + req.auth.token });
    } else if (req.auth.type === "basic" && req.auth.username !== undefined) {
      const encoded = base64Encode(req.auth.username + ":" + (req.auth.password || ""));
      map.set("authorization", { key: "Authorization", value: "Basic " + encoded });
    } else if (req.auth.type === "apikey_header" && req.auth.keyName && req.auth.keyValue) {
      map.set(req.auth.keyName.toLowerCase(), { key: req.auth.keyName, value: req.auth.keyValue });
    }
  }
  if (req.bodyType === "json" && req.body && !map.has("content-type")) {
    map.set("content-type", { key: "Content-Type", value: "application/json" });
  }
  return Array.from(map.values());
}

// C0 controls other than \n \r \t; those are handled by the escape table above.
const C0_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g

export function escapeDoubleQuoted(s: string, lang: string): string {
  const escaped = s
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
  // Kotlin and Dart interpolate `$` inside a double-quoted literal, so an unescaped one turns the
  // next word into an identifier lookup. Every other target reads `$` as text.
  const withDollar =
    lang === "kotlin-okhttp" || lang === "dart-http" ? escaped.replace(/\$/g, "\\$") : escaped;
  if (withDollar.search(C0_CONTROL) === -1) {
    return withDollar;
  }
  // Rust and Swift spell a Unicode escape with braces; the rest accept `\uXXXX`.
  const braced = lang === "rust-reqwest" || lang === "swift-urlsession";
  return withDollar.replace(C0_CONTROL, (char) => {
    const hex = char.charCodeAt(0).toString(16);
    return braced ? "\\u{" + hex + "}" : "\\u" + hex.padStart(4, "0");
  });
}

export function escapeString(s: string, lang: string): string {
  switch (lang) {
    case "curl":
    case "httpie":
    case "wget":
      // Shell single quotes: escape ' as '\''.
      return "'" + s.replace(/'/g, "'\\''") + "'";
    case "php-curl":
    case "php-guzzle":
      // PHP single quotes: escape \ as \\ and ' as \'.
      return "'" + s.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
    case "ruby-nethttp":
      // Ruby single quotes: escape \ as \\ and ' as \'.
      return "'" + s.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
    case "go":
      // Go prefers raw backtick strings; fall back to a double-quoted string when it contains one.
      if (s.indexOf("`") === -1) {
        return "`" + s + "`";
      }
      return '"' + escapeDoubleQuoted(s, lang) + '"';
    case "python-requests":
    case "python-httpx":
      return '"' + escapeDoubleQuoted(s, lang) + '"';
    default:
      // javascript-fetch / javascript-axios / node-http / java-* / rust-reqwest
      // csharp-httpclient / swift-urlsession / kotlin-okhttp / dart-http / clojure-cljhttp
      return '"' + escapeDoubleQuoted(s, lang) + '"';
  }
}

export function resolveContentType(
  headers: Array<{ key: string; value: string }>,
  req: CodegenRequest
): string {
  for (const h of headers) {
    if (h.key.toLowerCase() === "content-type") {
      return h.value;
    }
  }
  switch (req.bodyType) {
    case "json":
      return "application/json";
    case "xml":
      return "application/xml";
    case "x-www-form-urlencoded":
      return "application/x-www-form-urlencoded";
    case "form-data":
      return "multipart/form-data";
    case "raw":
      return "text/plain";
    case "binary":
      return "application/octet-stream";
    default:
      return "text/plain";
  }
}

export function hasBody(req: CodegenRequest): boolean {
  return req.bodyType !== "none" && req.bodyType !== "binary" && !!req.body;
}

export function commentPrefix(langId: string): string {
  return langId === "clojure-cljhttp"
    ? ";;"
    : langId === "curl" ||
        langId === "httpie" ||
        langId === "wget" ||
        langId === "python-requests" ||
        langId === "python-httpx" ||
        langId === "ruby-nethttp" ||
        langId === "php-curl" ||
        langId === "php-guzzle"
      ? "#"
      : "//";
}

/** Names the file parts a generated snippet still has to attach by hand. */
export function multipartNotice(req: CodegenRequest, langId: string): string {
  const files = (req.formFields ?? []).filter((field) => field.isFile);
  if (files.length === 0) return "";
  const list = files.map((field) => `${field.key} <- ${field.fileName ?? "file"}`).join(", ");
  return commentPrefix(langId) + " Attach the multipart file field(s), replacing each placeholder path with the real file: " + list;
}

export function authGenerationNotice(req: CodegenRequest, langId: string): string {
  if (req.authNotice === "digest_challenge") {
    return commentPrefix(langId) + " Digest authentication answers the server's 401 WWW-Authenticate challenge at runtime; add the Authorization header after reading it.";
  }
  if (req.authNotice === "auth_config") {
    return commentPrefix(langId) + " Authentication credentials are incomplete, so no signature or Authorization header was generated.";
  }
  return "";
}

export function binaryNotice(langId: string): string {
  const prefix =
    langId === "clojure-cljhttp"
      ? ";;"
      : langId === "curl" ||
          langId === "httpie" ||
          langId === "wget" ||
          langId === "python-requests" ||
          langId === "python-httpx" ||
          langId === "ruby-nethttp" ||
          langId === "php-curl" ||
          langId === "php-guzzle"
        ? "#"
        : "//";
  return prefix + " Binary request body is not included in the generated code.";
}
