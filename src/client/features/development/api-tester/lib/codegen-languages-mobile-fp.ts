/** Kotlin, Dart and Clojure HTTP request generators. */
import type { CodegenLanguage } from './codegen-types'
import { buildHeaders, buildUrl, escapeString, hasBody, resolveContentType } from './codegen-helpers'

export const MOBILE_FP_LANGUAGES: CodegenLanguage[] = [
  // 18. Kotlin - OkHttp
  {
    id: "kotlin-okhttp",
    label: "Kotlin - OkHttp",
    category: "Kotlin",
    generate: (req) => {
      const url = buildUrl(req);
      const headers = buildHeaders(req);
      const method = req.method.toUpperCase();
      const lang = "kotlin-okhttp";
      const withBody = hasBody(req);
      const lines: string[] = [];
      lines.push("import okhttp3.MediaType.Companion.toMediaTypeOrNull");
      lines.push("import okhttp3.OkHttpClient");
      lines.push("import okhttp3.Request");
      lines.push("import okhttp3.RequestBody.Companion.toRequestBody");
      lines.push("");
      lines.push("val client = OkHttpClient()");
      if (withBody) {
        const ct = resolveContentType(headers, req);
        lines.push("val mediaType = " + escapeString(ct, lang) + ".toMediaTypeOrNull()");
        lines.push(
          "val body = " + escapeString(req.body, lang) + ".toRequestBody(mediaType)"
        );
      }
      lines.push("val request = Request.Builder()");
      lines.push("    .url(" + escapeString(url, lang) + ")");
      if (withBody) {
        lines.push("    .method(" + escapeString(method, lang) + ", body)");
      } else {
        lines.push("    .method(" + escapeString(method, lang) + ", null)");
      }
      for (const h of headers) {
        lines.push(
          "    .addHeader(" +
            escapeString(h.key, lang) +
            ", " +
            escapeString(h.value, lang) +
            ")"
        );
      }
      lines.push("    .build()");
      lines.push("");
      lines.push("client.newCall(request).execute().use { response ->");
      lines.push("    println(response.body?.string())");
      lines.push("}");
      return lines.join("\n");
    },
  },

  // 19. Dart - http
  {
    id: "dart-http",
    label: "Dart - http",
    category: "Dart",
    generate: (req) => {
      const url = buildUrl(req);
      const headers = buildHeaders(req);
      const method = req.method.toUpperCase();
      const lang = "dart-http";
      const lines: string[] = [];
      lines.push("import " + escapeString("package:http/http.dart", lang) + " as http;");
      lines.push("");
      lines.push("void main() async {");
      if (headers.length > 0) {
        lines.push("  var headers = {");
        for (const h of headers) {
          lines.push(
            "    " + escapeString(h.key, lang) + ": " + escapeString(h.value, lang) + ","
          );
        }
        lines.push("  };");
      }
      lines.push("  var request = http.Request(" + escapeString(method, lang) + ", Uri.parse(" + escapeString(url, lang) + "));");
      if (headers.length > 0) {
        lines.push("  request.headers.addAll(headers);");
      }
      if (hasBody(req)) {
        lines.push("  request.body = " + escapeString(req.body, lang) + ";");
      }
      lines.push("");
      lines.push("  var client = http.Client();");
      lines.push("  var streamedResponse = await client.send(request);");
      lines.push("  var response = await http.Response.fromStream(streamedResponse);");
      lines.push("  print(response.body);");
      lines.push("  client.close();");
      lines.push("}");
      return lines.join("\n");
    },
  },

  // 20. Clojure - clj-http
  {
    id: "clojure-cljhttp",
    label: "Clojure - clj-http",
    category: "Clojure",
    generate: (req) => {
      const url = buildUrl(req);
      const headers = buildHeaders(req);
      const method = req.method.toLowerCase();
      const lang = "clojure-cljhttp";
      const lines: string[] = [];
      lines.push("(require '[clj-http.client :as client])");
      lines.push("");
      lines.push("(let [response (client/request {:method :" + method);
      lines.push("                        :url " + escapeString(url, lang));
      if (headers.length > 0) {
        lines.push("                        :headers {");
        for (const h of headers) {
          lines.push(
            "                          " +
              escapeString(h.key, lang) +
              " " +
              escapeString(h.value, lang)
          );
        }
        lines.push("                        }");
      }
      if (hasBody(req)) {
        lines.push("                        :body " + escapeString(req.body, lang));
      }
      lines.push("                        })]");
      lines.push("  (println (:body response)))");
      return lines.join("\n");
    },
  }
]
