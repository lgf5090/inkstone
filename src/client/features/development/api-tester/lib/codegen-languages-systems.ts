/** Rust, C# and Swift HTTP request generators. */
import type { CodegenLanguage } from './codegen-types'
import { buildHeaders, buildUrl, escapeString, hasBody, resolveContentType } from './codegen-helpers'

export const SYSTEMS_LANGUAGES: CodegenLanguage[] = [
  // 15. Rust - reqwest
  {
    id: "rust-reqwest",
    label: "Rust - reqwest",
    category: "Rust",
    generate: (req) => {
      const url = buildUrl(req);
      const headers = buildHeaders(req);
      const method = req.method.toUpperCase();
      const lang = "rust-reqwest";
      const lines: string[] = [];
      lines.push("extern crate reqwest;");
      lines.push("");
      lines.push("fn main() -> Result<(), Box<dyn std::error::Error>> {");
      lines.push("    let client = reqwest::blocking::Client::builder()");
      lines.push("        .build()?;");
      lines.push("");
      lines.push("    let method = reqwest::Method::from_bytes(b\"" + method + "\").unwrap();");
      lines.push("");
      lines.push("    let res = client");
      lines.push("        .request(method, " + escapeString(url, lang) + ")");
      for (const h of headers) {
        lines.push(
          "        .header(" +
            escapeString(h.key, lang) +
            ", " +
            escapeString(h.value, lang) +
            ")"
        );
      }
      if (hasBody(req)) {
        lines.push("        .body(" + escapeString(req.body, lang) + ")");
      }
      lines.push("        .send()?");
      lines.push("        .text()?;");
      lines.push("");
      lines.push("    println!(\"{}\", res);");
      lines.push("    Ok(())");
      lines.push("}");
      return lines.join("\n");
    },
  },

  // 16. C# - HttpClient
  {
    id: "csharp-httpclient",
    label: "C# - HttpClient",
    category: "C#",
    generate: (req) => {
      const url = buildUrl(req);
      const headers = buildHeaders(req);
      const method = req.method.toUpperCase();
      const lang = "csharp-httpclient";
      const withBody = hasBody(req);
      const lines: string[] = [];
      lines.push("using System.Net.Http;");
      lines.push("using System.Threading.Tasks;");
      lines.push("");
      lines.push("var client = new HttpClient();");
      lines.push(
        "var request = new HttpRequestMessage(new HttpMethod(" +
          escapeString(method, lang) +
          "), " +
          escapeString(url, lang) +
          ");"
      );
      // Content-Type and friends belong to `request.Content.Headers`; `request.Headers.Add` throws an
      // ArgumentException for them, which made every generated request with a body fail at run time.
      const contentHeaderKeys = new Set(["content-type", "content-length", "content-encoding"]);
      for (const h of headers) {
        if (withBody && contentHeaderKeys.has(h.key.toLowerCase())) continue;
        lines.push(
          "request.Headers.TryAddWithoutValidation(" +
            escapeString(h.key, lang) +
            ", " +
            escapeString(h.value, lang) +
            ");"
        );
      }
      if (withBody) {
        const ct = resolveContentType(headers, req);
        lines.push(
          "var content = new StringContent(" +
            escapeString(req.body, lang) +
            ", null, " +
            escapeString(ct, lang) +
            ");"
        );
        for (const h of headers) {
          if (!contentHeaderKeys.has(h.key.toLowerCase())) continue;
          lines.push(
            "content.Headers.TryAddWithoutValidation(" +
              escapeString(h.key, lang) +
              ", " +
              escapeString(h.value, lang) +
              ");"
          );
        }
        lines.push("request.Content = content;");
      }
      lines.push("");
      lines.push("var response = await client.SendAsync(request);");
      lines.push("var responseBody = await response.Content.ReadAsStringAsync();");
      lines.push("System.Console.WriteLine(responseBody);");
      return lines.join("\n");
    },
  },

  // 17. Swift - URLSession
  {
    id: "swift-urlsession",
    label: "Swift - URLSession",
    category: "Swift",
    generate: (req) => {
      const url = buildUrl(req);
      const headers = buildHeaders(req);
      const method = req.method.toUpperCase();
      const lang = "swift-urlsession";
      const lines: string[] = [];
      lines.push("let url = URL(string: " + escapeString(url, lang) + ")!");
      lines.push("var request = URLRequest(url: url)");
      lines.push("request.httpMethod = " + escapeString(method, lang));
      for (const h of headers) {
        lines.push(
          "request.addValue(" +
            escapeString(h.value, lang) +
            ", forHTTPHeaderField: " +
            escapeString(h.key, lang) +
            ")"
        );
      }
      if (hasBody(req)) {
        lines.push(
          "request.httpBody = " +
            escapeString(req.body, lang) +
            ".data(using: .utf8)"
        );
      }
      lines.push("");
      lines.push("let task = URLSession.shared.dataTask(with: request) { data, response, error in");
      lines.push("    if let error = error {");
      lines.push("        print(error)");
      lines.push("        return");
      lines.push("    }");
      lines.push("    if let data = data, let string = String(data: data, encoding: .utf8) {");
      lines.push("        print(string)");
      lines.push("    }");
      lines.push("}");
      lines.push("task.resume()");
      return lines.join("\n");
    },
  }
]
