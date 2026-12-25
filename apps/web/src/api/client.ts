import { apiErrorMessage } from "../lib/apiErrors";
import { MAX_RATE_LIMIT_WAITS, waitForRateLimit } from "../lib/rateLimitWait";
import { userMessage } from "../lib/userMessage";
import { noteAnswer, taggedAnswer } from "./answers";
import type { paths } from "./schema.gen";
import { withViewMode } from "./viewMode";

const BASE = "/api";

// `message` is what to show: the translation of `code` in the active language when there is one,
// otherwise the server's English `error` (see lib/apiErrors.ts). `serverMessage` is always the latter.
export class ApiError extends Error {
  status: number;
  code?: string;
  serverMessage: string;
  // Set on disk_full (507): the sizes in bytes.
  needed?: number;
  free?: number;
  // Set on a name clash the server can resolve: a distinct name to offer for editing.
  suggestion?: string;
  constructor(status: number, message: string, code?: string) {
    super(code ? apiErrorMessage(code, message) || message : message);
    this.status = status;
    this.code = code;
    this.serverMessage = message;
  }
}

// The API rejects non-GET cookie requests without this header (a simple CSRF guard: a
// cross-site form post can't set custom headers). Exported for the few raw fetch() callers.
export const CLIENT_HEADER = { "x-lifer-client": "1" } as const;

// Set by AuthProvider: a 401 from a signed-in route means the session ended (it expired, or was
// signed out elsewhere). /auth/* and the public /share/* routes answer 401 for other reasons.
let unauthorizedHandler: (() => void) | null = null;

// Fired on window when a save failed because the library folder is gone (LibraryFolderBanner).
export const LIBRARY_FOLDER_UNAVAILABLE = "lifer:library-folder-unavailable";
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

// Browsers refuse keepalive once bodies in flight pass 64 KB in all; past that a request goes as a
// plain one, which may not outlive the page.
const KEEPALIVE_BYTES = 64 * 1024;
let keepaliveInFlight = 0;
// A GET that never answers (a server stalled on a dead drive) fails instead of spinning forever.
// Generous, since some answers are big; never on writes, which may legitimately run long.
export const GET_TIMEOUT_MS = 60_000;

// The caller's own abort still reaches it as its abort. AbortSignal.any is missing in older WebKit.
function withTimeout(caller: AbortSignal | null | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(GET_TIMEOUT_MS);
  if (!caller) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([caller, timeout]);
  const both = new AbortController();
  for (const s of [caller, timeout]) {
    if (s.aborted) both.abort(s.reason);
    else s.addEventListener("abort", () => both.abort(s.reason), { once: true });
  }
  return both.signal;
}

async function request<T>(asked: string, options: RequestInit = {}): Promise<T> {
  const isGet = (options.method ?? "GET") === "GET";
  const path = isGet ? withViewMode(asked) : asked;
  // Only claim JSON when there is a body: Fastify rejects an empty body with a JSON content-type.
  const isJsonBody = typeof options.body === "string";
  const headers = new Headers(options.headers);
  headers.set("x-lifer-client", CLIENT_HEADER["x-lifer-client"]);
  if (isJsonBody && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const kept = isGet && !headers.has("If-None-Match") ? taggedAnswer(path) : null;
  if (kept) headers.set("If-None-Match", kept.etag);
  const signal = isGet ? withTimeout(options.signal) : options.signal;
  const bytes = options.keepalive && isJsonBody ? new TextEncoder().encode(options.body as string).length : 0;
  const keepalive = !!options.keepalive && keepaliveInFlight + bytes <= KEEPALIVE_BYTES;
  if (keepalive) keepaliveInFlight += bytes;
  const send = () =>
    fetch(`${BASE}${path}`, {
      // BASE is relative, so requests are always same-origin. "include" adds heavy per-request overhead
      // in WKWebView.
      credentials: "same-origin",
      ...options,
      signal,
      keepalive,
      headers,
    });
  let res: Response;
  try {
    res = await send();
  } finally {
    if (keepalive) keepaliveInFlight -= bytes;
  }
  // An import's checks and imports wait out the server's rate limit instead of failing. Only under
  // /uploads, whose only 429 is that limit (refused before handling, so resending is safe).
  for (let waits = 0; res.status === 429 && path.startsWith("/uploads") && waits < MAX_RATE_LIMIT_WAITS; waits++) {
    await waitForRateLimit(res.headers.get("Retry-After"), options.signal ?? undefined);
    if (options.signal?.aborted) break;
    res = await send();
  }
  if (res.status === 304 && kept) return kept.data as T;
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith("/auth/") && !path.startsWith("/share/")) unauthorizedHandler?.();
    const body = await res.json().catch(() => ({}));
    const code = typeof body.code === "string" ? body.code : undefined;
    // An uncoded 5xx, or an answer with no JSON error (a proxy's 502, a 413), would show raw server
    // or HTTP status text, so it gets a plain sentence instead (ux-rules S1).
    const message =
      (res.status >= 500 && !code) || typeof body.error !== "string" ? userMessage({ status: res.status }) : body.error;
    const apiErr = new ApiError(res.status, message, code);
    if (typeof body.needed === "number") apiErr.needed = body.needed;
    if (typeof body.free === "number") apiErr.free = body.free;
    if (typeof body.suggestion === "string") apiErr.suggestion = body.suggestion;
    if (apiErr.code === "library_folder_unavailable") window.dispatchEvent(new Event(LIBRARY_FOLDER_UNAVAILABLE));
    throw apiErr;
  }
  // 204 and other empty bodies resolve to undefined instead of a JSON parse error.
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data: unknown = text ? JSON.parse(text) : undefined;
  if (data && typeof data === "object") noteAnswer(path, data, text.length, isGet ? res.headers.get("ETag") : null);
  return data as T;
}

function encodeBody(body: unknown): BodyInit | undefined {
  if (body === undefined) return undefined;
  return body instanceof FormData ? body : JSON.stringify(body);
}

// --- Types from the API's own route schemas (schema.gen.ts, `npm run gen:api-types`) ---

type Method = "get" | "post" | "patch" | "put" | "delete";
type Operation<P extends keyof paths, M extends Method> = Exclude<paths[P][M], undefined>;
type JsonOf<R> = R extends { content: { "application/json": infer B } } ? B : never;
type SuccessOf<Op> = Op extends { responses: infer R }
  ? { [S in keyof R]: S extends 200 | 201 | 202 ? JsonOf<R[S]> : never }[keyof R]
  : never;

/** A route path (as in schema.gen.ts, with `{name}` parameters) whose `M` answer is described. */
export type ApiRoute<M extends Method> = {
  [P in keyof paths]: [SuccessOf<Operation<P, M>>] extends [never] ? never : P;
}[keyof paths];

/** What route `P` answers to `M`, from its response schema. */
export type ApiResponse<P extends keyof paths, M extends Method = "get"> = SuccessOf<Operation<P, M>>;

/** The JSON body route `P` accepts for `M`. */
export type ApiBody<P extends keyof paths, M extends Method> =
  Operation<P, M> extends { requestBody: { content: { "application/json": infer B } } } ? B : undefined;

type ParamsOf<P> = P extends `${string}{${infer Name}}${infer Rest}`
  ? { [K in Name]: string | number } & ParamsOf<Rest>
  : unknown;
type QueryOf<P extends keyof paths> = {
  [M in Method]: Operation<P, M> extends { parameters: { query?: infer Q } } ? Exclude<Q, undefined> : never;
}[Method];
type StaticRoute<M extends Method> = Exclude<ApiRoute<M>, `${string}{${string}`>;

declare const route: unique symbol;
/** A concrete URL for route `P`, built by apiPath, so the client knows which route it calls. */
export type ApiPath<P extends keyof paths> = string & { readonly [route]: P };

/** Fills in a route's `{name}` parameters (and an optional query) and keeps the route for typing:
 *  `api.get(apiPath("/trips/{id}", { id }))` answers what GET /trips/:id's schema describes.
 *  Empty, null and undefined query values are left out, as the API treats them as not given. */
export function apiPath<P extends keyof paths>(
  template: P,
  params: ParamsOf<P>,
  query?: QueryOf<P> | URLSearchParams,
): ApiPath<P> {
  const filled = template.replace(/\{(\w+)\}/g, (_, name: string) =>
    encodeURIComponent(String((params as Record<string, string | number>)[name])),
  );
  const search =
    query instanceof URLSearchParams
      ? query
      : new URLSearchParams(
          Object.entries((query ?? {}) as Record<string, unknown>).flatMap(([k, v]) =>
            v === undefined || v === null || v === "" ? [] : [[k, String(v)]],
          ),
        );
  const qs = search.toString();
  return (qs ? `${filled}?${qs}` : filled) as ApiPath<P>;
}

// A literal path of a described route never reaches the untyped form: a body that doesn't match
// the route's schema is an error instead of quietly losing the types.
type Untyped<S extends string, M extends Method> = S extends StaticRoute<M> ? never : S;

// Each method is typed from the route's schemas when it's called with an apiPath() or a literal
// path without parameters, and falls back to the caller's `<T>` for anything else.
interface Api {
  // `signal` lets as-you-type searches cancel a stale request so it can't overwrite newer results.
  get<P extends StaticRoute<"get">>(path: P, options?: RequestInit): Promise<ApiResponse<P>>;
  get<P extends ApiRoute<"get">>(path: ApiPath<P>, options?: RequestInit): Promise<ApiResponse<P>>;
  get<T, S extends string = string>(path: Untyped<S, "get">, options?: RequestInit): Promise<T>;
  post<P extends StaticRoute<"post">>(
    path: P,
    body?: ApiBody<P, "post"> | FormData,
    options?: RequestInit,
  ): Promise<ApiResponse<P, "post">>;
  post<P extends ApiRoute<"post">>(
    path: ApiPath<P>,
    body?: ApiBody<P, "post"> | FormData,
    options?: RequestInit,
  ): Promise<ApiResponse<P, "post">>;
  post<T, S extends string = string>(path: Untyped<S, "post">, body?: unknown, options?: RequestInit): Promise<T>;
  patch<P extends StaticRoute<"patch">>(
    path: P,
    body?: ApiBody<P, "patch">,
    options?: RequestInit,
  ): Promise<ApiResponse<P, "patch">>;
  patch<P extends ApiRoute<"patch">>(
    path: ApiPath<P>,
    body?: ApiBody<P, "patch">,
    options?: RequestInit,
  ): Promise<ApiResponse<P, "patch">>;
  patch<T, S extends string = string>(path: Untyped<S, "patch">, body?: unknown, options?: RequestInit): Promise<T>;
  put<P extends StaticRoute<"put">>(
    path: P,
    body?: ApiBody<P, "put">,
    options?: RequestInit,
  ): Promise<ApiResponse<P, "put">>;
  put<P extends ApiRoute<"put">>(
    path: ApiPath<P>,
    body?: ApiBody<P, "put">,
    options?: RequestInit,
  ): Promise<ApiResponse<P, "put">>;
  put<T, S extends string = string>(path: Untyped<S, "put">, body?: unknown, options?: RequestInit): Promise<T>;
  // Most DELETEs have no body, but bulk actions (e.g. /archive/bulk) send the ids to act on.
  delete<P extends StaticRoute<"delete">>(
    path: P,
    body?: ApiBody<P, "delete">,
    options?: RequestInit,
  ): Promise<ApiResponse<P, "delete">>;
  delete<P extends ApiRoute<"delete">>(
    path: ApiPath<P>,
    body?: ApiBody<P, "delete">,
    options?: RequestInit,
  ): Promise<ApiResponse<P, "delete">>;
  delete<T, S extends string = string>(path: Untyped<S, "delete">, body?: unknown, options?: RequestInit): Promise<T>;
}

// The overloads above are the types; the calls themselves are the same untyped request.
const withBody = (method: string) => (path: string, body?: unknown, options?: RequestInit) =>
  request(path, { ...options, method, body: encodeBody(body) });

export const api = {
  get: (path: string, options?: RequestInit) => request(path, options),
  post: withBody("POST"),
  patch: withBody("PATCH"),
  put: withBody("PUT"),
  delete: withBody("DELETE"),
} as Api;
