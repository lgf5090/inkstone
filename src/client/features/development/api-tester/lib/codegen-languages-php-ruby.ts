/** PHP and Ruby HTTP request generators. */
import type { CodegenLanguage } from './codegen-types'
import { buildHeaders, buildUrl, escapeString, hasBody } from './codegen-helpers'

export const PHP_RUBY_LANGUAGES: CodegenLanguage[] = [
  // 12. PHP - cURL
  {
    id: "php-curl",
    label: "PHP - cURL",
    category: "PHP",
    generate: (req) => {
      const url = buildUrl(req);
      const headers = buildHeaders(req);
      const method = req.method.toUpperCase();
      const lang = "php-curl";
      const lines: string[] = [];
      lines.push("<?php");
      lines.push("$curl = curl_init();");
      lines.push("");
      lines.push("curl_setopt_array($curl, array(");
      lines.push("  CURLOPT_URL => " + escapeString(url, lang) + ",");
      lines.push("  CURLOPT_RETURNTRANSFER => true,");
      lines.push("  CURLOPT_FOLLOWLOCATION => true,");
      if (method !== "GET") {
        lines.push("  CURLOPT_CUSTOMREQUEST => " + escapeString(method, lang) + ",");
      }
      if (headers.length > 0) {
        lines.push("  CURLOPT_HTTPHEADER => array(");
        for (const h of headers) {
          lines.push("    " + escapeString(h.key + ": " + h.value, lang) + ",");
        }
        lines.push("  ),");
      }
      if (hasBody(req)) {
        lines.push("  CURLOPT_POSTFIELDS => " + escapeString(req.body, lang) + ",");
      }
      lines.push("));");
      lines.push("");
      lines.push("$response = curl_exec($curl);");
      lines.push("curl_close($curl);");
      lines.push("echo $response;");
      return lines.join("\n");
    },
  },

  // 13. PHP - Guzzle
  {
    id: "php-guzzle",
    label: "PHP - Guzzle",
    category: "PHP",
    generate: (req) => {
      const url = buildUrl(req);
      const headers = buildHeaders(req);
      const method = req.method.toUpperCase();
      const lang = "php-guzzle";
      const lines: string[] = [];
      lines.push("<?php");
      lines.push("require " + escapeString("vendor/autoload.php", lang) + ";");
      lines.push("");
      lines.push("$client = new GuzzleHttp\\Client();");
      lines.push("");
      if (headers.length > 0) {
        lines.push("$headers = array(");
        for (const h of headers) {
          lines.push(
            "  " + escapeString(h.key, lang) + " => " + escapeString(h.value, lang) + ","
          );
        }
        lines.push(");");
      }
      if (hasBody(req)) {
        lines.push("$body = " + escapeString(req.body, lang) + ";");
      }
      lines.push("");
      lines.push("$options = array(");
      if (headers.length > 0) {
        lines.push("  " + escapeString("headers", lang) + " => $headers,");
      }
      if (hasBody(req)) {
        lines.push("  " + escapeString("body", lang) + " => $body,");
      }
      lines.push(");");
      lines.push("");
      lines.push(
        "$response = $client->request(" +
          escapeString(method, lang) +
          ", " +
          escapeString(url, lang) +
          ", $options);"
      );
      lines.push("echo $response->getBody();");
      return lines.join("\n");
    },
  },

  // 14. Ruby - Net::HTTP
  {
    id: "ruby-nethttp",
    label: "Ruby - Net::HTTP",
    category: "Ruby",
    generate: (req) => {
      const url = buildUrl(req);
      const headers = buildHeaders(req);
      const method = req.method.toUpperCase();
      const lang = "ruby-nethttp";
      const rubyClassMap: Record<string, string> = {
        GET: "Get",
        POST: "Post",
        PUT: "Put",
        DELETE: "Delete",
        PATCH: "Patch",
        HEAD: "Head",
        OPTIONS: "Options",
      };
      const className = rubyClassMap[method] || "Get";
      const lines: string[] = [];
      lines.push("require " + escapeString("net/http", lang));
      lines.push("require " + escapeString("uri", lang));
      lines.push("");
      lines.push("uri = URI.parse(" + escapeString(url, lang) + ")");
      lines.push("http = Net::HTTP.new(uri.host, uri.port)");
      lines.push("http.use_ssl = uri.scheme == " + escapeString("https", lang));
      lines.push("");
      lines.push("request = Net::HTTP::" + className + ".new(uri.request_uri)");
      for (const h of headers) {
        lines.push(
          "request[" + escapeString(h.key, lang) + "] = " + escapeString(h.value, lang)
        );
      }
      if (hasBody(req)) {
        lines.push("request.body = " + escapeString(req.body, lang));
      }
      lines.push("");
      lines.push("response = http.request(request)");
      lines.push("puts response.body");
      return lines.join("\n");
    },
  }
]
