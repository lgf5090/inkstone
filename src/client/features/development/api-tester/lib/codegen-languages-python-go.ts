/** Python and Go HTTP request generators. */
import type { CodegenLanguage } from './codegen-types'
import { buildHeaders, buildUrl, escapeString, hasBody } from './codegen-helpers'

export const PYTHON_GO_LANGUAGES: CodegenLanguage[] = [
  // 7. Python - requests
  {
    id: "python-requests",
    label: "Python - requests",
    category: "Python",
    generate: (req) => {
      const url = buildUrl(req);
      const formFields = req.formFields && req.formFields.length > 0 ? req.formFields : null;
      const headers = buildHeaders(req).filter(
        (header) => !(formFields && header.key.toLowerCase() === "content-type" && /multipart\/form-data/i.test(header.value))
      );
      const method = req.method.toUpperCase();
      const lang = "python-requests";
      const lines: string[] = [];
      lines.push("import requests");
      lines.push("");
      lines.push("url = " + escapeString(url, lang));
      lines.push("headers = {");
      for (const h of headers) {
        lines.push(
          "    " + escapeString(h.key, lang) + ": " + escapeString(h.value, lang) + ","
        );
      }
      lines.push("}");
      lines.push("");
      if (formFields) {
        const textFields = formFields.filter((field) => !field.isFile);
        const fileFields = formFields.filter((field) => field.isFile);
        if (textFields.length > 0) {
          lines.push("data = {");
          for (const field of textFields) {
            lines.push("    " + escapeString(field.key, lang) + ": " + escapeString(field.value, lang) + ",");
          }
          lines.push("}");
          lines.push("");
        }
        if (fileFields.length > 0) {
          lines.push("files = {");
          for (const field of fileFields) {
            lines.push("    " + escapeString(field.key, lang) + ": open(" + escapeString(field.fileName ?? "file", lang) + ", \"rb\"),");
          }
          lines.push("}");
          lines.push("");
        }
        const extras =
          (textFields.length > 0 ? ", data=data" : "") + (fileFields.length > 0 ? ", files=files" : "");
        lines.push(
          "response = requests.request(method=" +
            escapeString(method, lang) +
            ", url=url, headers=headers" +
            extras +
            ")"
        );
      } else if (hasBody(req)) {
        lines.push(
          "response = requests.request(method=" +
            escapeString(method, lang) +
            ", url=url, headers=headers, data=" +
            escapeString(req.body, lang) +
            ")"
        );
      } else {
        lines.push(
          "response = requests.request(method=" +
            escapeString(method, lang) +
            ", url=url, headers=headers)"
        );
      }
      lines.push("");
      lines.push("print(response.text)");
      return lines.join("\n");
    },
  },

  // 8. Python - httpx
  {
    id: "python-httpx",
    label: "Python - httpx",
    category: "Python",
    generate: (req) => {
      const url = buildUrl(req);
      const formFields = req.formFields && req.formFields.length > 0 ? req.formFields : null;
      const headers = buildHeaders(req).filter(
        (header) => !(formFields && header.key.toLowerCase() === "content-type" && /multipart\/form-data/i.test(header.value))
      );
      const method = req.method.toUpperCase();
      const lang = "python-httpx";
      const lines: string[] = [];
      lines.push("import httpx");
      lines.push("");
      lines.push("url = " + escapeString(url, lang));
      lines.push("headers = {");
      for (const h of headers) {
        lines.push(
          "    " + escapeString(h.key, lang) + ": " + escapeString(h.value, lang) + ","
        );
      }
      lines.push("}");
      lines.push("");
      if (formFields) {
        const textFields = formFields.filter((field) => !field.isFile);
        const fileFields = formFields.filter((field) => field.isFile);
        if (textFields.length > 0) {
          lines.push("data = {");
          for (const field of textFields) {
            lines.push("    " + escapeString(field.key, lang) + ": " + escapeString(field.value, lang) + ",");
          }
          lines.push("}");
          lines.push("");
        }
        if (fileFields.length > 0) {
          lines.push("files = {");
          for (const field of fileFields) {
            lines.push("    " + escapeString(field.key, lang) + ": open(" + escapeString(field.fileName ?? "file", lang) + ", \"rb\"),");
          }
          lines.push("}");
          lines.push("");
        }
      }
      lines.push("with httpx.Client() as client:");
      if (formFields) {
        const extras =
          (formFields.some((field) => !field.isFile) ? ", data=data" : "") +
          (formFields.some((field) => field.isFile) ? ", files=files" : "");
        lines.push(
          "    response = client.request(method=" +
            escapeString(method, lang) +
            ", url=url, headers=headers" +
            extras +
            ")"
        );
      } else if (hasBody(req)) {
        lines.push(
          "    response = client.request(method=" +
            escapeString(method, lang) +
            ", url=url, headers=headers, content=" +
            escapeString(req.body, lang) +
            ")"
        );
      } else {
        lines.push(
          "    response = client.request(method=" +
            escapeString(method, lang) +
            ", url=url, headers=headers)"
        );
      }
      lines.push("    print(response.text)");
      return lines.join("\n");
    },
  },

  // 9. Go - net/http
  {
    id: "go-nethttp",
    label: "Go - net/http",
    category: "Go",
    generate: (req) => {
      const url = buildUrl(req);
      const headers = buildHeaders(req);
      const method = req.method.toUpperCase();
      const lang = "go";
      const lines: string[] = [];
      lines.push("package main");
      lines.push("");
      if (hasBody(req)) {
        lines.push("import (");
        lines.push('\t"fmt"');
        lines.push('\t"io"');
        lines.push('\t"net/http"');
        lines.push('\t"strings"');
        lines.push(")");
      } else {
        lines.push("import (");
        lines.push('\t"fmt"');
        lines.push('\t"io"');
        lines.push('\t"net/http"');
        lines.push(")");
      }
      lines.push("");
      lines.push("func main() {");
      lines.push("\turl := " + escapeString(url, lang));
      lines.push("\tmethod := " + escapeString(method, lang));
      if (hasBody(req)) {
        lines.push("\tpayload := strings.NewReader(" + escapeString(req.body, lang) + ")");
        lines.push("");
        lines.push("\treq, err := http.NewRequest(method, url, payload)");
      } else {
        lines.push("");
        lines.push("\treq, err := http.NewRequest(method, url, nil)");
      }
      lines.push("\tif err != nil {");
      lines.push("\t\tpanic(err)");
      lines.push("\t}");
      for (const h of headers) {
        lines.push(
          "\treq.Header.Add(" +
            escapeString(h.key, lang) +
            ", " +
            escapeString(h.value, lang) +
            ")"
        );
      }
      lines.push("");
      lines.push("\tclient := &http.Client{}");
      lines.push("\tresp, err := client.Do(req)");
      lines.push("\tif err != nil {");
      lines.push("\t\tpanic(err)");
      lines.push("\t}");
      lines.push("\tdefer resp.Body.Close()");
      lines.push("");
      lines.push("\tbody, err := io.ReadAll(resp.Body)");
      lines.push("\tif err != nil {");
      lines.push("\t\tpanic(err)");
      lines.push("\t}");
      lines.push("\tfmt.Println(string(body))");
      lines.push("}");
      return lines.join("\n");
    },
  }
]
