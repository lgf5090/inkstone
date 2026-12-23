/** Shell and JavaScript HTTP request generators. */
import type { CodegenLanguage } from './codegen-types'
import { buildHeaders, buildUrl, escapeString, hasBody } from './codegen-helpers'

export const SHELL_JS_LANGUAGES: CodegenLanguage[] = [
  // 1. cURL
  {
    id: "curl",
    label: "cURL",
    category: "Shell",
    generate: (req) => {
      const url = buildUrl(req);
      const formFields = req.formFields && req.formFields.length > 0 ? req.formFields : null;
      const headers = buildHeaders(req).filter((header) =>
        !(formFields && header.key.toLowerCase() === "content-type" && /multipart\/form-data/i.test(header.value))
      );
      const method = req.method.toUpperCase();
      const lines: string[] = [];
      lines.push("curl --location " + escapeString(url, "curl"));
      if (method !== "GET") {
        lines.push("  --request " + escapeString(method, "curl"));
      }
      for (const h of headers) {
        lines.push("  --header " + escapeString(h.key + ": " + h.value, "curl"));
      }
      if (formFields) {
        for (const field of formFields) {
          const value = field.isFile ? `${field.key}=@${field.fileName ?? "file"}` : `${field.key}=${field.value}`;
          lines.push("  --form " + escapeString(value, "curl"));
        }
      } else if (hasBody(req)) {
        lines.push("  --data " + escapeString(req.body, "curl"));
      }
      return lines.join(" \\\n");
    },
  },

  // 2. HTTPie
  {
    id: "httpie",
    label: "HTTPie",
    category: "Shell",
    generate: (req) => {
      const url = buildUrl(req);
      const formFields = req.formFields && req.formFields.length > 0 ? req.formFields : null;
      const headers = buildHeaders(req).filter((header) =>
        !(formFields && header.key.toLowerCase() === "content-type" && /multipart\/form-data/i.test(header.value))
      );
      const method = req.method.toUpperCase();
      const lines: string[] = [];
      lines.push("http --follow " + (formFields ? "--form " : "") + method + " " + escapeString(url, "httpie"));
      for (const h of headers) {
        lines.push("  " + escapeString(h.key + ":" + h.value, "httpie"));
      }
      if (formFields) {
        for (const field of formFields) {
          lines.push("  " + escapeString(field.isFile ? `${field.key}@${field.fileName ?? "file"}` : `${field.key}=${field.value}`, "httpie"));
        }
      } else if (hasBody(req)) {
        lines.push("  --raw " + escapeString(req.body, "httpie"));
      }
      return lines.join(" \\\n");
    },
  },

  // 3. Wget
  {
    id: "wget",
    label: "Wget",
    category: "Shell",
    generate: (req) => {
      const url = buildUrl(req);
      const headers = buildHeaders(req);
      const method = req.method.toUpperCase();
      const lines: string[] = [];
      lines.push("wget --method=" + method);
      for (const h of headers) {
        lines.push("  --header=" + escapeString(h.key + ": " + h.value, "wget"));
      }
      if (hasBody(req)) {
        lines.push("  --body-data=" + escapeString(req.body, "wget"));
      }
      lines.push("  -O - " + escapeString(url, "wget"));
      return lines.join(" \\\n");
    },
  },

  // 4. JavaScript - fetch
  {
    id: "javascript-fetch",
    label: "JavaScript - fetch",
    category: "JavaScript",
    generate: (req) => {
      const url = buildUrl(req);
      const headers = buildHeaders(req);
      const method = req.method.toUpperCase();
      const lang = "javascript-fetch";
      const lines: string[] = [];
      lines.push("const headers = new Headers();");
      for (const h of headers) {
        lines.push(
          "headers.append(" +
            escapeString(h.key, lang) +
            ", " +
            escapeString(h.value, lang) +
            ");"
        );
      }
      lines.push("");
      lines.push("fetch(" + escapeString(url, lang) + ", {");
      lines.push("  method: " + escapeString(method, lang) + ",");
      if (headers.length > 0) {
        lines.push("  headers: headers,");
      }
      if (hasBody(req)) {
        lines.push("  body: " + escapeString(req.body, lang));
      }
      lines.push("})");
      lines.push("  .then((response) => response.text())");
      lines.push("  .then((result) => console.log(result))");
      lines.push("  .catch((error) => console.error(error));");
      return lines.join("\n");
    },
  },

  // 5. JavaScript - Axios
  {
    id: "javascript-axios",
    label: "JavaScript - Axios",
    category: "JavaScript",
    generate: (req) => {
      const url = buildUrl(req);
      const headers = buildHeaders(req);
      const method = req.method.toUpperCase();
      const lang = "javascript-axios";
      const lines: string[] = [];
      lines.push("import axios from " + escapeString("axios", lang) + ";");
      lines.push("");
      lines.push("const config = {");
      lines.push("  method: " + escapeString(method, lang) + ",");
      lines.push("  url: " + escapeString(url, lang) + ",");
      if (headers.length > 0) {
        lines.push("  headers: {");
        for (const h of headers) {
          lines.push(
            "    " +
              escapeString(h.key, lang) +
              ": " +
              escapeString(h.value, lang) +
              ","
          );
        }
        lines.push("  },");
      }
      if (hasBody(req)) {
        lines.push("  data: " + escapeString(req.body, lang));
      }
      lines.push("};");
      lines.push("");
      lines.push("axios(config)");
      lines.push("  .then((response) => console.log(JSON.stringify(response.data)))");
      lines.push("  .catch((error) => console.error(error));");
      return lines.join("\n");
    },
  },

  // 6. Node.js - http
  {
    id: "node-http",
    label: "Node.js - http",
    category: "Node.js",
    generate: (req) => {
      const url = buildUrl(req);
      const headers = buildHeaders(req);
      const method = req.method.toUpperCase();
      const lang = "node-http";
      const isHttps = url.startsWith("https://");
      const mod = isHttps ? "https" : "http";
      const lines: string[] = [];
      lines.push("const " + mod + " = require(" + escapeString(mod, lang) + ");");
      lines.push("");
      lines.push("const url = " + escapeString(url, lang) + ";");
      lines.push("const parsedUrl = new URL(url);");
      lines.push("");
      lines.push("const options = {");
      lines.push("  method: " + escapeString(method, lang) + ",");
      lines.push("  hostname: parsedUrl.hostname,");
      // An empty `port` reaches `net.connect` verbatim and fails with ERR_SOCKET_BAD_PORT.
      lines.push('  port: parsedUrl.port || "' + (isHttps ? "443" : "80") + '",');
      lines.push("  path: parsedUrl.pathname + parsedUrl.search,");
      if (headers.length > 0) {
        lines.push("  headers: {");
        for (const h of headers) {
          lines.push(
            "    " + escapeString(h.key, lang) + ": " + escapeString(h.value, lang) + ","
          );
        }
        lines.push("  },");
      }
      lines.push("};");
      lines.push("");
      lines.push("const request = " + mod + ".request(options, (res) => {");
      lines.push("  let data = " + escapeString("", lang) + ";");
      lines.push("  res.on(" + escapeString("data", lang) + ", (chunk) => {");
      lines.push("    data += chunk;");
      lines.push("  });");
      lines.push("  res.on(" + escapeString("end", lang) + ", () => {");
      lines.push("    console.log(data);");
      lines.push("  });");
      lines.push("});");
      lines.push("");
      lines.push("request.on(" + escapeString("error", lang) + ", (error) => {");
      lines.push("  console.error(error);");
      lines.push("});");
      lines.push("");
      if (hasBody(req)) {
        lines.push("request.write(" + escapeString(req.body, lang) + ");");
      }
      lines.push("request.end();");
      return lines.join("\n");
    },
  }
]
