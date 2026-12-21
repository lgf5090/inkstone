/** Java HTTP client request generators. */
import type { CodegenLanguage } from './codegen-types'
import { buildHeaders, buildUrl, escapeString, hasBody, resolveContentType } from './codegen-helpers'

export const JAVA_LANGUAGES: CodegenLanguage[] = [
  // 10. Java - OkHttp
  {
    id: "java-okhttp",
    label: "Java - OkHttp",
    category: "Java",
    generate: (req) => {
      const url = buildUrl(req);
      const headers = buildHeaders(req);
      const method = req.method.toUpperCase();
      const lang = "java-okhttp";
      const withBody = hasBody(req);
      const lines: string[] = [];
      lines.push("import okhttp3.MediaType;");
      lines.push("import okhttp3.OkHttpClient;");
      lines.push("import okhttp3.Request;");
      lines.push("import okhttp3.RequestBody;");
      lines.push("import okhttp3.Response;");
      lines.push("import java.io.IOException;");
      lines.push("");
      lines.push("public class Main {");
      lines.push("    public static void main(String[] args) {");
      lines.push("        OkHttpClient client = new OkHttpClient().newBuilder().build();");
      if (withBody) {
        const ct = resolveContentType(headers, req);
        lines.push("        MediaType mediaType = MediaType.parse(" + escapeString(ct, lang) + ");");
        lines.push(
          "        RequestBody body = RequestBody.create(mediaType, " +
            escapeString(req.body, lang) +
            ");"
        );
      }
      lines.push("        Request request = new Request.Builder()");
      lines.push("            .url(" + escapeString(url, lang) + ")");
      if (withBody) {
        lines.push("            .method(" + escapeString(method, lang) + ", body)");
      } else {
        lines.push("            .method(" + escapeString(method, lang) + ", null)");
      }
      for (const h of headers) {
        lines.push(
          "            .addHeader(" +
            escapeString(h.key, lang) +
            ", " +
            escapeString(h.value, lang) +
            ")"
        );
      }
      lines.push("            .build();");
      lines.push("");
      lines.push("        try {");
      lines.push("            Response response = client.newCall(request).execute();");
      lines.push("            System.out.println(response.body().string());");
      lines.push("        } catch (IOException e) {");
      lines.push("            e.printStackTrace();");
      lines.push("        }");
      lines.push("    }");
      lines.push("}");
      return lines.join("\n");
    },
  },

  // 11. Java - HttpClient (Java 11+)
  {
    id: "java-httpclient",
    label: "Java - HttpClient",
    category: "Java",
    generate: (req) => {
      const url = buildUrl(req);
      const headers = buildHeaders(req);
      const method = req.method.toUpperCase();
      const lang = "java-httpclient";
      const withBody = hasBody(req);
      const lines: string[] = [];
      lines.push("import java.net.URI;");
      lines.push("import java.net.http.HttpClient;");
      lines.push("import java.net.http.HttpRequest;");
      lines.push("import java.net.http.HttpResponse;");
      lines.push("import java.io.IOException;");
      lines.push("");
      lines.push("public class Main {");
      lines.push(
        "    public static void main(String[] args) throws IOException, InterruptedException {"
      );
      lines.push("        HttpClient client = HttpClient.newHttpClient();");
      lines.push("        HttpRequest request = HttpRequest.newBuilder()");
      lines.push("            .uri(URI.create(" + escapeString(url, lang) + "))");
      for (const h of headers) {
        lines.push(
          "            .header(" +
            escapeString(h.key, lang) +
            ", " +
            escapeString(h.value, lang) +
            ")"
        );
      }
      if (withBody) {
        lines.push(
          "            .method(" +
            escapeString(method, lang) +
            ", HttpRequest.BodyPublishers.ofString(" +
            escapeString(req.body, lang) +
            "))"
        );
      } else if (method === "GET") {
        lines.push("            .GET()");
      } else if (method === "DELETE") {
        lines.push("            .DELETE()");
      } else {
        lines.push(
          "            .method(" +
            escapeString(method, lang) +
            ", HttpRequest.BodyPublishers.noBody())"
        );
      }
      lines.push("            .build();");
      lines.push("");
      lines.push(
        "        HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());"
      );
      lines.push("        System.out.println(response.body());");
      lines.push("    }");
      lines.push("}");
      return lines.join("\n");
    },
  }
]
