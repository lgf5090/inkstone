/** Request and generator contracts for HTTP code generation. */
export interface CodegenRequest {
  method: string; // GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS
  url: string; // absolute URL
  headers: Array<{ key: string; value: string; enabled: boolean }>;
  queryParams: Array<{ key: string; value: string; enabled: boolean }>;
  body: string; // request body text (JSON/XML/raw)
  // `binary` is an extension for this port: the bytes live outside the generated text, so the
  // output carries a comment instead of a body literal.
  bodyType: "none" | "json" | "xml" | "raw" | "form-data" | "x-www-form-urlencoded" | "binary";
  auth?: {
    type: "none" | "bearer" | "basic" | "apikey_header" | "apikey_query";
    token?: string; // bearer token
    tokenType?: string; // OAuth2 token type prefix; defaults to Bearer
    username?: string; // basic auth
    password?: string; // basic auth
    keyName?: string; // API key header/query name
    keyValue?: string; // API key value
  };
  /** Structured multipart fields so generators that can upload files natively emit real uploads. */
  formFields?: Array<{ key: string; value: string; isFile?: boolean; fileName?: string }>;
  /** A comment the aggregator adds when credentials need a runtime step or are incomplete. */
  authNotice?: "digest_challenge" | "auth_config";
}

export interface CodegenLanguage {
  id: string; // stable id, e.g. 'curl'
  label: string; // display name, e.g. 'cURL'
  category: string; // grouping in the language picker
  generate: (req: CodegenRequest) => string;
}
