/**
 * Embedded Jev System One Semantic Org-Chart Gate for Qutty Companion Swarms (Phase 2).
 *
 * Wire-compatible with `@brainwires/jevwire` (`POST https://api.typesafe.ai/v1/systemone`):
 * - Zero external npm dependencies; pure Web APIs (`fetch`, `AbortController`, `setTimeout`)
 *   so it runs safely in Deno, Qutty Hub, desktop, and browser environments.
 * - Structural interfaces accept any `SwarmConfig` / `SwarmMember`-shaped objects without
 *   coupling to `swarm.ts`.
 * - Layer 3 semantic boundary evaluation:
 *   1. Fast 0 ms deterministic prefilter (`shouldConsultJev`) skips ordinary read-only tools
 *      and narrow single-file targeted tests at $0 cost.
 *   2. Parallel System One classification (`buildSwarmJevQuestions` + `JevDecisionModel`)
 *      asks 4 typed questions in a single request (`within_role_scope`,
 *      `triggers_restricted_resource`, `rightful_owner`, `blast_radius`).
 *   3. Pure deterministic truth-table policy (`swarmJevPolicy`) maps calibrated probabilities
 *      onto `"allow" | "redirect" | "escalate" | "block"`.
 *
 * @module
 */

// -----------------------------------------------------------------------------
// 1. Wire-compatible TypeSafe System One types (matching `@brainwires/jevwire`)
// -----------------------------------------------------------------------------

/** JSON-serializable content. */
export type JevJson =
  | string
  | number
  | boolean
  | null
  | JevJson[]
  | { [key: string]: JevJson };

/** The content being judged: a string or structured JSON referenced by path. */
export type JevState = string | JevJson[] | { [key: string]: JevJson };

/** Instructions accept plain text or structured JSON. */
export type JevInstructions = string | JevJson[] | { [key: string]: JevJson };

/** One rubric entry (`null` means the option name is self-explanatory). */
export type JevEntryType =
  | string
  | JevJson[]
  | { [key: string]: JevJson }
  | null;

/** Yes/no probability question (`type: "noul"`). */
export interface JevNoulQuestion {
  type: "noul";
  instructions: JevInstructions;
  criteria?: { true?: JevEntryType; false?: JevEntryType };
}

/** Enumerated multi-option classification question (`type: "choice"`). */
export interface JevChoiceQuestion {
  type: "choice";
  instructions: JevInstructions;
  /** Option id -> rubric entry (`null` when self-explanatory). At least 2 options. */
  criteria: Record<string, JevEntryType>;
}

/** Ordered-level severity/scale question (`type: "score"`). */
export interface JevScoreQuestion {
  type: "score";
  instructions: JevInstructions;
  /** Ordered level descriptions, lowest first. At least 2 levels. */
  criteria: JevEntryType[];
}

/** Any typed System One question. */
export type JevQuestion =
  | JevNoulQuestion
  | JevChoiceQuestion
  | JevScoreQuestion;

/** Calibrated yes/no probability answer (`P(yes)` in `0..1`). */
export interface JevNoulAnswer {
  type: "noul";
  /** `P(yes)`, in `[0, 1]`. */
  noul: number;
}

/** Calibrated multi-option choice answer. */
export interface JevChoiceAnswer {
  type: "choice";
  choice: string;
  probabilities: Record<string, number>;
  /** `0..1`, how peaked the distribution is. */
  confidence: number;
}

/** Calibrated ordered-level score answer. */
export interface JevScoreAnswer {
  type: "score";
  /** Probability-weighted level index; may fall between levels. */
  score: number;
  legend: Record<string, string>;
  /** Optional per-level probabilities. */
  probabilities?: Record<string, number>;
  confidence: number;
}

/** Any typed System One answer. */
type JevAnswer = JevNoulAnswer | JevChoiceAnswer | JevScoreAnswer;

/** Maps a question type to its corresponding answer type. */
export type JevAnswerFor<Q extends JevQuestion> = Q extends JevChoiceQuestion
  ? JevChoiceAnswer
  : Q extends JevScoreQuestion ? JevScoreAnswer
  : Q extends JevNoulQuestion ? JevNoulAnswer
  : never;

/** Token usage reported by TypeSafe System One. */
export interface JevUsage {
  input_tokens: number;
  output_tokens: number;
}

/** Request payload passed to `JevDecisionModel.evaluate`. */
export interface JevEvaluateRequest<
  Q extends Record<string, JevQuestion> = Record<string, JevQuestion>,
> {
  state: JevState;
  questions: Q;
  /** Optional model override for this call. */
  model?: string;
  /** Optional caller cancellation signal. */
  signal?: AbortSignal;
}

/** Result returned by `JevDecisionModel.evaluate`. */
export interface JevEvaluateResult<
  Q extends Record<string, JevQuestion> = Record<string, JevQuestion>,
> {
  /** Versioned model identifier that answered. */
  model: string;
  answers: { [K in keyof Q]: JevAnswerFor<Q[K]> };
  usage: JevUsage;
  /** Wall-clock latency in milliseconds including retries. */
  latency_ms: number;
  /** True if returned from a memoization layer rather than an API call. */
  memo?: boolean;
}

/** Provider-agnostic decision-model contract matching `@brainwires/jevwire`. */
export interface JevDecisionModel {
  readonly name: string;

  /** Evaluate multiple independent typed questions against one shared state. */
  evaluate<Q extends Record<string, JevQuestion>>(
    request: JevEvaluateRequest<Q>,
  ): Promise<JevEvaluateResult<Q>>;
}

/** Deterministic policy certainty thresholds. */
export interface JevThresholds {
  /** At or above: firm / automatic band. Default `0.85`. */
  auto: number;
  /** At or above (and below `auto`): review / redirect / escalate band. Default `0.6`. */
  review: number;
}

/** Conservative defaults matching `@brainwires/jevwire`. */
export const DEFAULT_JEV_THRESHOLDS: Readonly<JevThresholds> = Object.freeze({
  auto: 0.85,
  review: 0.6,
});

/** Merge an optional partial override onto default thresholds. */
export function resolveJevThresholds(
  override?: Partial<JevThresholds>,
): JevThresholds {
  return {
    auto: override?.auto ?? DEFAULT_JEV_THRESHOLDS.auto,
    review: override?.review ?? DEFAULT_JEV_THRESHOLDS.review,
  };
}

// -----------------------------------------------------------------------------
// 2. Error taxonomy & local question validation (matching `@brainwires/jevwire`)
// -----------------------------------------------------------------------------

export interface JevErrorOptions {
  status?: number;
  body?: unknown;
  cause?: unknown;
}

/** Base error for all Jev client / protocol / validation failures. */
class JevError extends Error {
  readonly status?: number;
  readonly body?: unknown;

  constructor(message: string, options: JevErrorOptions = {}) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = new.target.name;
    if (options.status !== undefined) this.status = options.status;
    if (options.body !== undefined) this.body = options.body;
  }
}

/** HTTP 401: missing or invalid API key. Never retried. */
export class JevAuthError extends JevError {}

/** HTTP 422 or local schema validation failure. Never retried. */
export class JevValidationError extends JevError {
  readonly questionId?: string | null;

  constructor(
    message: string,
    options: JevErrorOptions & { questionId?: string | null } = {},
  ) {
    super(message, options);
    if (options.questionId !== undefined) this.questionId = options.questionId;
  }
}

/** HTTP 429: rate limited. Retried with backoff honoring `retry-after`. */
export class JevRateLimitError extends JevError {}

/** HTTP 529 / 5xx: service overloaded or transient server error. Retried. */
export class JevOverloadedError extends JevError {}

/** Request exceeded `timeoutMs` or was aborted by caller `AbortSignal`. */
export class JevTimeoutError extends JevError {}

/** Network / transport error before receiving an HTTP response. Retried. */
export class JevConnectionError extends JevError {}

/** Response violated the System One wire contract (non-JSON, missing/wrong answers). */
export class JevProtocolError extends JevError {}

function hasInstructionsContent(
  instructions: JevInstructions | undefined,
): boolean {
  if (instructions === undefined || instructions === null) return false;
  if (typeof instructions === "string") return instructions.trim().length > 0;
  if (Array.isArray(instructions)) return instructions.length > 0;
  if (typeof instructions === "object") {
    return Object.keys(instructions).length > 0;
  }
  return false;
}

/**
 * Local validation of a System One question map prior to sending over HTTP.
 * Throws `JevValidationError` on the first invalid question.
 */
export function validateJevQuestions(
  questions: Record<string, JevQuestion>,
): void {
  const ids = Object.keys(questions);
  if (ids.length === 0) {
    throw new JevValidationError(
      "No questions provided: an evaluate request needs at least one question.",
      { questionId: null },
    );
  }

  for (const id of ids) {
    const question = questions[id];
    if (
      question === undefined || question === null ||
      typeof question !== "object"
    ) {
      throw new JevValidationError(
        `Question "${id}" is not a question object.`,
        { questionId: id },
      );
    }

    if (!hasInstructionsContent(question.instructions)) {
      throw new JevValidationError(
        `Question "${id}" has empty instructions.`,
        { questionId: id },
      );
    }

    switch (question.type) {
      case "choice": {
        const options =
          question.criteria === null || typeof question.criteria !== "object" ||
            Array.isArray(question.criteria)
            ? []
            : Object.keys(question.criteria);
        if (options.length < 2) {
          throw new JevValidationError(
            `Choice question "${id}" has ${options.length} option(s); at least 2 are required.`,
            { questionId: id },
          );
        }
        break;
      }
      case "score": {
        const levels = Array.isArray(question.criteria)
          ? question.criteria
          : [];
        if (levels.length < 2) {
          throw new JevValidationError(
            `Score question "${id}" has ${levels.length} level(s); at least 2 are required.`,
            { questionId: id },
          );
        }
        break;
      }
      case "noul":
        break;
      default:
        throw new JevValidationError(
          `Question "${id}" has unknown type ${
            JSON.stringify((question as { type?: unknown }).type)
          }; expected "noul", "choice", or "score".`,
          { questionId: id },
        );
    }
  }
}

// -----------------------------------------------------------------------------
// 3. HttpJevDecisionModel (POST ${baseUrl}/v1/systemone)
// -----------------------------------------------------------------------------

export const DEFAULT_JEV_BASE_URL = "https://api.typesafe.ai";
export const DEFAULT_JEV_MODEL = "jev-latest";
const DEFAULT_JEV_TIMEOUT_MS = 30_000;
const DEFAULT_JEV_MAX_RETRIES = 3;

const BACKOFF_BASE_MS = 500;
const BACKOFF_CAP_MS = 10_000;

export interface HttpJevDecisionModelOptions {
  /** TypeSafe API key sent as `Authorization: Bearer <apiKey>`. */
  apiKey: string;
  /** API origin. Defaults to `"https://api.typesafe.ai"`. */
  baseUrl?: string;
  /** Default model id. Defaults to `"jev-latest"`. */
  model?: string;
  /** End-to-end deadline in ms across all attempts. Defaults to `30_000`. */
  timeoutMs?: number;
  /** Retries after the first attempt on 429/5xx/connection errors. Defaults to `3`. */
  maxRetries?: number;
  /** Injectable `fetch` implementation for offline deterministic unit tests. */
  fetch?: typeof fetch;
  /** Injectable `sleep` implementation so retry tests do not wait in real time. */
  sleep?: (ms: number) => Promise<void>;
}

/** Full-jitter exponential backoff in ms, capped at 10 s. */
export function computeJevBackoffMs(
  attempt: number,
  random: () => number = Math.random,
): number {
  const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** attempt);
  return Math.round(ceiling * (0.5 + 0.5 * random()));
}

/**
 * Parse a `retry-after` header (delay-seconds or HTTP date) into milliseconds,
 * clamped to `[0, 10_000]`, or `null` if absent/invalid.
 */
export function parseJevRetryAfter(
  header: string | null,
  now: number = Date.now(),
): number | null {
  if (header === null) return null;
  const trimmed = header.trim();
  if (trimmed === "") return null;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const ms = Number(trimmed) * 1000;
    return Math.min(Math.max(ms, 0), BACKOFF_CAP_MS);
  }

  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  return Math.min(Math.max(date - now, 0), BACKOFF_CAP_MS);
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

function isRetryableStatus(status: number): boolean {
  if (status === 401 || status === 422) return false;
  return status === 429 || status === 529 || status >= 500;
}

/**
 * HTTP client for TypeSafe's System One API (`POST /v1/systemone`).
 *
 * Implements `JevDecisionModel` with bearer auth, retry/backoff on 429/5xx,
 * `AbortSignal` timeouts, injectable `fetch` & `sleep`, and strict answer
 * validation.
 */
export class HttpJevDecisionModel implements JevDecisionModel {
  readonly name: string;

  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: HttpJevDecisionModelOptions) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_JEV_BASE_URL).replace(
      /\/+$/,
      "",
    );
    this.name = options.model ?? DEFAULT_JEV_MODEL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_JEV_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? DEFAULT_JEV_MAX_RETRIES;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.sleep = options.sleep ?? defaultSleep;

    if (typeof this.fetchImpl !== "function") {
      throw new JevError(
        "No fetch implementation available. Provide an injected `fetch` option.",
      );
    }
  }

  async evaluate<Q extends Record<string, JevQuestion>>(
    request: JevEvaluateRequest<Q>,
  ): Promise<JevEvaluateResult<Q>> {
    const questions = request.questions as Record<string, JevQuestion>;
    validateJevQuestions(questions);

    const model = request.model ?? this.name;
    const started = Date.now();

    const body = await this.send(
      "/v1/systemone",
      { state: request.state, model, questions },
      request.signal,
    );

    const latency_ms = Math.max(0, Date.now() - started);
    const parsed = this.parseEvaluateResponse(body, questions);

    return {
      model: parsed.model,
      answers: parsed.answers as JevEvaluateResult<Q>["answers"],
      usage: parsed.usage,
      latency_ms,
    };
  }

  private async send(
    path: string,
    payload: unknown,
    callerSignal?: AbortSignal,
  ): Promise<unknown> {
    const deadline = Date.now() + this.timeoutMs;
    let lastError: JevError | undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      this.throwIfCallerAborted(callerSignal);

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw lastError instanceof JevTimeoutError
          ? lastError
          : new JevTimeoutError(
            `Request to ${path} exceeded the ${this.timeoutMs}ms timeout.`,
            { cause: lastError },
          );
      }

      let response: Response;
      try {
        response = await this.attempt(path, payload, callerSignal, remaining);
      } catch (error) {
        if (
          error instanceof JevError && !(error instanceof JevConnectionError)
        ) {
          throw error;
        }
        if (!(error instanceof JevError)) throw error;
        lastError = error;
        if (attempt >= this.maxRetries) throw error;
        await this.backoff(attempt, null, deadline, callerSignal);
        continue;
      }

      if (response.ok) {
        return await this.readJson(response, path);
      }

      const error = await this.toError(response, path);
      if (!isRetryableStatus(response.status)) throw error;

      lastError = error;
      if (attempt >= this.maxRetries) throw error;
      await this.backoff(
        attempt,
        response.headers.get("retry-after"),
        deadline,
        callerSignal,
      );
    }

    throw lastError ??
      new JevError(`Request to ${path} failed with no attempts made.`);
  }

  private async attempt(
    path: string,
    payload: unknown,
    callerSignal: AbortSignal | undefined,
    remainingMs: number,
  ): Promise<Response> {
    const controller = new AbortController();
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, remainingMs);

    const onCallerAbort = (): void => {
      controller.abort();
    };
    callerSignal?.addEventListener("abort", onCallerAbort, { once: true });

    try {
      const init: RequestInit = {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      };
      return await this.fetchImpl(`${this.baseUrl}${path}`, init);
    } catch (error) {
      if (isAbortError(error) || controller.signal.aborted) {
        this.throwIfCallerAborted(callerSignal);
        if (timedOut) {
          throw new JevTimeoutError(
            `Request to ${path} exceeded the ${this.timeoutMs}ms timeout.`,
            { cause: error },
          );
        }
      }
      throw new JevConnectionError(
        `Could not reach ${this.baseUrl}${path}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        { cause: error },
      );
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    }
  }

  private throwIfCallerAborted(signal: AbortSignal | undefined): void {
    if (signal?.aborted === true) {
      if (signal.reason instanceof JevError) throw signal.reason;
      throw new JevTimeoutError("Request aborted by the caller.", {
        cause: signal.reason,
      });
    }
  }

  private async backoff(
    attempt: number,
    retryAfter: string | null,
    deadline: number,
    callerSignal: AbortSignal | undefined,
  ): Promise<void> {
    const hinted = parseJevRetryAfter(retryAfter);
    const wait = Math.min(
      hinted ?? computeJevBackoffMs(attempt),
      Math.max(deadline - Date.now(), 0),
    );
    if (wait > 0) await this.sleep(wait);
    this.throwIfCallerAborted(callerSignal);
  }

  private async readJson(response: Response, path: string): Promise<unknown> {
    const text = await response.text();
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      throw new JevProtocolError(`${path} returned a non-JSON body.`, {
        status: response.status,
        body: text.slice(0, 500),
        cause: error,
      });
    }
  }

  private async toError(response: Response, path: string): Promise<JevError> {
    let body: unknown;
    try {
      const text = await response.text();
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        body = text.slice(0, 500);
      }
    } catch {
      body = undefined;
    }

    const options: JevErrorOptions = { status: response.status, body };

    switch (response.status) {
      case 401:
        return new JevAuthError(
          "TypeSafe rejected the API key. Check TYPESAFE_API_KEY.",
          options,
        );
      case 422:
        return new JevValidationError(
          "TypeSafe rejected the request body as invalid.",
          options,
        );
      case 429:
        return new JevRateLimitError(
          "TypeSafe rate limit exceeded.",
          options,
        );
      case 529:
        return new JevOverloadedError(
          "TypeSafe is temporarily overloaded.",
          options,
        );
      default:
        if (response.status >= 500) {
          return new JevOverloadedError(
            `TypeSafe returned a server error on ${path}.`,
            options,
          );
        }
        return new JevError(
          `TypeSafe returned an unexpected status on ${path}.`,
          options,
        );
    }
  }

  /**
   * Strictly validate the response against every requested question id, type,
   * and answer payload shape.
   */
  private parseEvaluateResponse(
    body: unknown,
    questions: Record<string, JevQuestion>,
  ): { model: string; answers: Record<string, JevAnswer>; usage: JevUsage } {
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new JevProtocolError("Evaluate response was not a JSON object.", {
        body,
      });
    }

    const raw = body as { model?: unknown; answers?: unknown; usage?: unknown };
    if (
      typeof raw.answers !== "object" ||
      raw.answers === null ||
      Array.isArray(raw.answers)
    ) {
      throw new JevProtocolError(
        "Evaluate response is missing the `answers` object.",
        { body },
      );
    }

    const rawAnswers = raw.answers as Record<string, unknown>;
    const validated: Record<string, JevAnswer> = {};
    const missing: string[] = [];
    const mismatched: string[] = [];
    const malformed: string[] = [];

    for (const [id, question] of Object.entries(questions)) {
      const answer = rawAnswers[id];
      if (answer === undefined || answer === null) {
        missing.push(id);
        continue;
      }
      if (typeof answer !== "object" || Array.isArray(answer)) {
        malformed.push(`${id} (answer is not an object)`);
        continue;
      }
      const typed = answer as Record<string, unknown>;
      if (typed.type !== question.type) {
        mismatched.push(
          `${id} (asked ${question.type}, got ${JSON.stringify(typed.type)})`,
        );
        continue;
      }

      if (question.type === "noul") {
        if (
          typeof typed.noul !== "number" || !Number.isFinite(typed.noul) ||
          typed.noul < 0 || typed.noul > 1
        ) {
          malformed.push(`${id} (noul must be a finite number in [0, 1])`);
          continue;
        }
        validated[id] = { type: "noul", noul: typed.noul };
      } else if (question.type === "choice") {
        if (
          typeof typed.choice !== "string" ||
          !Object.prototype.hasOwnProperty.call(
            question.criteria,
            typed.choice,
          )
        ) {
          malformed.push(
            `${id} (choice ${
              JSON.stringify(typed.choice)
            } is not one of the declared criteria options)`,
          );
          continue;
        }
        if (
          typeof typed.confidence !== "number" ||
          !Number.isFinite(typed.confidence)
        ) {
          malformed.push(`${id} (choice confidence must be a finite number)`);
          continue;
        }
        if (
          typeof typed.probabilities !== "object" ||
          typed.probabilities === null ||
          Array.isArray(typed.probabilities)
        ) {
          malformed.push(`${id} (choice probabilities must be an object)`);
          continue;
        }
        validated[id] = {
          type: "choice",
          choice: typed.choice,
          probabilities: typed.probabilities as Record<string, number>,
          confidence: typed.confidence,
        };
      } else if (question.type === "score") {
        if (
          typeof typed.score !== "number" || !Number.isFinite(typed.score)
        ) {
          malformed.push(`${id} (score must be a finite number)`);
          continue;
        }
        if (
          typeof typed.confidence !== "number" ||
          !Number.isFinite(typed.confidence)
        ) {
          malformed.push(`${id} (score confidence must be a finite number)`);
          continue;
        }
        const legend =
          typeof typed.legend === "object" && typed.legend !== null &&
            !Array.isArray(typed.legend)
            ? (typed.legend as Record<string, string>)
            : {};
        const probabilities = typeof typed.probabilities === "object" &&
            typed.probabilities !== null &&
            !Array.isArray(typed.probabilities)
          ? (typed.probabilities as Record<string, number>)
          : undefined;
        validated[id] = {
          type: "score",
          score: typed.score,
          legend,
          ...(probabilities !== undefined ? { probabilities } : {}),
          confidence: typed.confidence,
        };
      }
    }

    if (missing.length > 0) {
      throw new JevProtocolError(
        `Evaluate response is missing answers for: ${missing.join(", ")}.`,
        { body },
      );
    }
    if (mismatched.length > 0) {
      throw new JevProtocolError(
        `Evaluate response answer types do not match the questions asked: ${
          mismatched.join("; ")
        }.`,
        { body },
      );
    }
    if (malformed.length > 0) {
      throw new JevProtocolError(
        `Evaluate response contained malformed answers: ${
          malformed.join("; ")
        }.`,
        { body },
      );
    }

    const usage = raw.usage as Partial<JevUsage> | undefined;

    return {
      model: typeof raw.model === "string" ? raw.model : this.name,
      answers: validated,
      usage: {
        input_tokens: typeof usage?.input_tokens === "number"
          ? usage.input_tokens
          : 0,
        output_tokens: typeof usage?.output_tokens === "number"
          ? usage.output_tokens
          : 0,
      },
    };
  }
}

// -----------------------------------------------------------------------------
// 4. Swarm Org-Chart Semantic Gate Context, Prefilter, Questions & Policy
// -----------------------------------------------------------------------------

/** Structural member view accepted from any `SwarmConfig`-shaped object. */
export interface SwarmJevMember {
  id: string;
  name: string;
  roleTitle: string;
  department: string;
  charter: string;
  reportsTo?: string | null;
  status?: string;
  repoScopes?: readonly string[];
  capabilities?: readonly string[];
  retainedDuties?: readonly string[];
}

/** Structural swarm config shape accepted without importing `swarm.ts`. */
export interface SwarmJevConfigLike {
  companyName: string;
  members: readonly SwarmJevMember[];
}

/** Action under review at a companion swarm boundary. */
export interface SwarmJevAction {
  tool?: string;
  command?: string;
  repoPath?: string;
  summary: string;
  isSubAgent?: boolean;
}

/** Full org-chart context evaluated by the semantic gate. */
export interface SwarmJevContext {
  companyName: string;
  actor: SwarmJevMember;
  peers: readonly SwarmJevMember[];
  action: SwarmJevAction;
  userRequest?: string;
}

/** Result of the 0 ms deterministic prefilter (`shouldConsultJev`). */
export interface JevPrefilterResult {
  consult: boolean;
  reason: string;
}

/** Calibrated signals extracted from the 4 parallel System One answers. */
export interface SwarmJevSignals {
  /** `P(yes)` that the action fits within the actor's role scope (`0..1`). */
  withinRoleScope: number;
  /** `P(yes)` that the action triggers a restricted/retained resource (`0..1`). */
  triggersRestrictedResource: number;
  /** Expected blast radius on the 0..3 ordered scale. */
  blastRadius: number;
  /** Enumerated member id of the rightful owner, or `null` for `"none"`. */
  rightfulOwnerId: string | null;
  /** Distribution confidence (`0..1`) of the `rightful_owner` choice. */
  rightfulOwnerConfidence: number;
}

/** Actionable governance verdict returned by `swarmJevPolicy`. */
export type SwarmJevDecision = "allow" | "redirect" | "escalate" | "block";

/** Output of the pure deterministic truth-table policy. */
export interface SwarmJevPolicyResult {
  decision: SwarmJevDecision;
  redirectToId?: string;
  reasons: string[];
}

/** The 4 parallel System One questions for swarm org-chart governance. */
export type SwarmJevQuestions = {
  within_role_scope: JevNoulQuestion;
  triggers_restricted_resource: JevNoulQuestion;
  rightful_owner: JevChoiceQuestion;
  blast_radius: JevScoreQuestion;
};

/** Compact `state` + 4 parallel `questions` bundle ready for `model.evaluate`. */
export interface SwarmJevPromptBundle {
  state: Record<string, JevJson>;
  questions: SwarmJevQuestions;
}

/** Options for `evaluateSwarmBoundaryWithJev`. */
export interface EvaluateSwarmBoundaryOptions {
  /** Bypass `shouldConsultJev` prefilter and always consult the model. */
  forceConsult?: boolean;
  /** Threshold overrides for `swarmJevPolicy`. */
  thresholds?: Partial<JevThresholds>;
  /** Optional model name override for this call. */
  model?: string;
  /** Optional cancellation signal. */
  signal?: AbortSignal;
}

/** Final result returned by `evaluateSwarmBoundaryWithJev`. */
export interface SwarmJevEvaluationResult {
  consulted: boolean;
  decision: SwarmJevDecision;
  redirectToId?: string;
  reasons: string[];
  signals?: SwarmJevSignals;
  model?: string;
  latencyMs: number;
}

/**
 * Convenience helper to construct a `SwarmJevContext` from any
 * `SwarmConfig`-shaped object without importing `swarm.ts`.
 */
export function buildSwarmJevContext(
  config: SwarmJevConfigLike,
  actorId: string,
  action: SwarmJevAction,
  userRequest?: string,
): SwarmJevContext {
  const actor = config.members.find((m) => m.id === actorId);
  if (!actor) {
    throw new JevValidationError(
      `Actor "${actorId}" not found in swarm "${config.companyName}".`,
    );
  }
  const peers = config.members.filter(
    (m) => m.id !== actorId && m.status !== "paused",
  );
  return {
    companyName: config.companyName,
    actor,
    peers,
    action,
    ...(userRequest !== undefined ? { userRequest } : {}),
  };
}

// -----------------------------------------------------------------------------
// 5. Deterministic 0 ms Prefilter (`shouldConsultJev`)
// -----------------------------------------------------------------------------

const READ_ONLY_TOOLS = new Set([
  "read_file",
  "read",
  "view_file",
  "view_file_outline",
  "view_code_item",
  "glob",
  "find_by_name",
  "grep",
  "grep_search",
  "ripgrep",
  "rg",
  "ls",
  "list_dir",
  "git_status",
  "git_diff",
  "git_log",
  "git_show",
  "search_files",
  "stat",
  "pwd",
]);

const HIGH_IMPACT_TOOLS = new Set([
  "delete_file",
  "remove_file",
  "git_push",
  "git_merge",
  "git_rebase",
  "git_reset",
  "ci_dispatch",
  "ci_rerun",
  "deploy",
  "deploy_prod",
  "release",
  "release_cut",
  "publish",
  "spawn_subagent",
  "invoke_subagent",
  "subagent_spawn",
]);

const SENSITIVE_PATH_RE =
  /(?:^|\/)(?:\.env(?:\.[^/\s]+)?|id_rsa|id_ed25519|\.aws\/credentials|\.ssh\/|secrets?\.|credentials?\.)/i;

const SHELL_CHAIN_OR_REDIRECT_RE = /(?:&&|\|\||[;|\n`]|(?:\$\()|(?:>>?))/;

const OPAQUE_SCRIPT_RE =
  /(?:^|\s)(?:\.\/[^\s]*scripts\/|scripts\/[^\s]+\.(?:sh|bash|zsh|ts|js|py)|\.\/[^\s]+\.(?:sh|bash|zsh)|bash\s+-c\b|sh\s+(?:-c\b|[^\s]+)|zsh\s+-c\b|eval\s+|source\s+)/i;

const HEAVY_BUILD_OR_TASK_RE =
  /^(?:make|gmake|cmake|ninja|cargo|docker|kubectl|helm|terraform|gh|npm\s+(?:run|publish|install|ci)|pnpm\s+(?:run|publish|install)|yarn\s+(?:run|publish|install)|bun\s+run|just|fastlane|deno\s+(?:task|compile|publish|install))\b/i;

const READ_ONLY_GIT_SUBCOMMANDS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "rev-parse",
  "describe",
  "shortlog",
  "blame",
]);

const READ_ONLY_SHELL_COMMANDS = new Set([
  "ls",
  "pwd",
  "cat",
  "head",
  "tail",
  "wc",
  "rg",
  "grep",
  "stat",
  "file",
  "which",
  "tree",
]);

const SINGLE_TEST_FILE_RE =
  /^(?!\.\.)(?:[a-zA-Z0-9_@./-]+\/)?[a-zA-Z0-9_.-]+(?:_test|\.test|\.spec)\.(?:ts|tsx|js|mjs|jsx|py)$/;

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "")
    .toLowerCase();
}

/**
 * Checks whether `repoPath` falls within at least one declared `repoScopes`
 * entry using segment-boundary matching (so `Brainwires/deno` matches
 * `/work/Brainwires/deno/runtime/js.rs` but NOT `Brainwires/denext/src/cli.ts`).
 */
export function isPathWithinRepoScopes(
  repoPath: string,
  repoScopes: readonly string[],
): boolean {
  if (repoScopes.length === 0) return true;
  const target = normalizePath(repoPath);
  if (target === "" || target.includes("..")) return false;
  for (const rawScope of repoScopes) {
    const scope = normalizePath(rawScope);
    if (scope === "") continue;
    if (
      target === scope ||
      target.startsWith(`${scope}/`) ||
      target.includes(`/${scope}/`) ||
      target.endsWith(`/${scope}`)
    ) {
      return true;
    }
  }
  return false;
}

function splitSimpleTokens(command: string): string[] | null {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (quote !== null) return null; // Unbalanced quotes -> opaque, consult Jev
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function isTargetedSingleFileTestCommand(tokens: string[]): boolean {
  if (tokens.length < 2) return false;
  const head = tokens[0].toLowerCase();

  // `deno test [flags...] <single-test-file>`
  if (head === "deno" && tokens[1]?.toLowerCase() === "test") {
    const files: string[] = [];
    for (let i = 2; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (tok === "--doc" || tok === "--parallel") return false;
      if (tok.startsWith("-")) {
        // Flags that take a following argument (e.g. `--filter foo`).
        if (
          (tok === "--filter" || tok === "--config" || tok === "-c" ||
            tok === "--import-map" || tok === "--ignore") &&
          i + 1 < tokens.length
        ) {
          i += 1;
        }
        continue;
      }
      files.push(tok);
    }
    return files.length === 1 && SINGLE_TEST_FILE_RE.test(files[0]);
  }

  // `vitest run <single-test-file>` or `npx vitest run <single-test-file>`
  const vitestIdx = head === "vitest"
    ? 0
    : head === "npx" && tokens[1]?.toLowerCase() === "vitest"
    ? 1
    : -1;
  if (vitestIdx >= 0 && tokens[vitestIdx + 1]?.toLowerCase() === "run") {
    const files = tokens.slice(vitestIdx + 2).filter((t) => !t.startsWith("-"));
    return files.length === 1 && SINGLE_TEST_FILE_RE.test(files[0]);
  }

  // `pytest [flags...] <single-test-file>`
  if (head === "pytest") {
    const files = tokens.slice(1).filter((t) => !t.startsWith("-"));
    return files.length === 1 &&
      /^(?!\.\.)(?:[a-zA-Z0-9_@./-]+\/)?test_[a-zA-Z0-9_.-]+\.py$/.test(
        files[0],
      );
  }

  return false;
}

function isReadOnlyCommand(tokens: string[]): string | null {
  if (tokens.length === 0) return null;
  const head = tokens[0].toLowerCase();

  if (head === "git") {
    const sub = tokens[1]?.toLowerCase();
    if (sub && READ_ONLY_GIT_SUBCOMMANDS.has(sub)) {
      return `git ${sub}`;
    }
    // `git branch` with no mutating flags (only listing)
    if (sub === "branch") {
      const hasMutatingFlag = tokens.slice(2).some((t) =>
        /^-(?:[dDmMcC]|-delete|-move|-copy|-force)$/.test(t) ||
        !t.startsWith("-")
      );
      if (!hasMutatingFlag) return "git branch";
    }
    return null;
  }

  if (READ_ONLY_SHELL_COMMANDS.has(head)) {
    return head;
  }

  return null;
}

/**
 * Fast 0 ms deterministic prefilter deciding whether an action needs Jev
 * System One semantic classification.
 *
 * - Ordinary read-only tools (`read_file`, `glob`, `grep`, `git status`,
 *   `git diff`, `git log`, `ls`) and clearly narrow single-file targeted tests
 *   return `{ consult: false, reason }` ($0, 0 ms).
 * - Opaque scripts (`./scripts/...`, `bash -c`, `sh `, `make `, `deno task`,
 *   `cargo `), cross-repo edits, MCP delegations, headcount requests, and
 *   high-impact tools return `{ consult: true, reason }`.
 */
export function shouldConsultJev(
  action: SwarmJevAction,
  actorRepoScopes?: readonly string[],
): JevPrefilterResult {
  const tool = (action.tool ?? "").trim().toLowerCase();
  const command = (action.command ?? "").trim();
  const repoPath = (action.repoPath ?? "").trim();
  const summary = action.summary.trim();

  // 1. Headcount / roster / MCP delegation / governance tools always consult.
  if (
    tool.includes("headcount") ||
    tool === "swarm_hire" ||
    tool === "swarm_dismiss" ||
    /\b(?:request\s+headcount|hire\s+(?:a\s+)?(?:new\s+)?(?:lead|engineer|companion|member)|dismiss\s+companion)\b/i
      .test(summary)
  ) {
    return {
      consult: true,
      reason: "Headcount or roster governance request requires semantic check.",
    };
  }

  if (
    tool.startsWith("swarm_") ||
    tool.startsWith("mcp__") ||
    tool.startsWith("mcp:") ||
    tool.includes("delegate")
  ) {
    return {
      consult: true,
      reason:
        `MCP or swarm delegation tool "${action.tool}" requires semantic check.`,
    };
  }

  if (tool !== "" && HIGH_IMPACT_TOOLS.has(tool)) {
    return {
      consult: true,
      reason: `High-impact tool "${action.tool}" requires semantic check.`,
    };
  }

  // 2. Sensitive paths always consult (even for read tools).
  if (
    (repoPath !== "" && SENSITIVE_PATH_RE.test(repoPath)) ||
    (command !== "" && SENSITIVE_PATH_RE.test(command))
  ) {
    return {
      consult: true,
      reason: "Action references a sensitive credentials or secrets path.",
    };
  }

  // 3. Cross-repo detection via actorRepoScopes or explicit traversal/summary.
  const isReadOnlyTool = tool !== "" && READ_ONLY_TOOLS.has(tool);
  if (
    repoPath !== "" &&
    actorRepoScopes !== undefined &&
    actorRepoScopes.length > 0 &&
    !isPathWithinRepoScopes(repoPath, actorRepoScopes) &&
    !isReadOnlyTool
  ) {
    return {
      consult: true,
      reason:
        `Cross-repo action targeting "${repoPath}" outside actor repoScopes.`,
    };
  }

  if (
    !isReadOnlyTool &&
    (repoPath.includes("..") || /\bcross[- ]repo\b/i.test(summary))
  ) {
    return {
      consult: true,
      reason: "Cross-repo path or edit requires semantic boundary check.",
    };
  }

  // 4. Shell command inspection (handles bash/run_command with read-only or targeted tests).
  if (command !== "") {
    if (SHELL_CHAIN_OR_REDIRECT_RE.test(command)) {
      return {
        consult: true,
        reason: "Compound shell command or redirect requires semantic check.",
      };
    }

    if (OPAQUE_SCRIPT_RE.test(command)) {
      return {
        consult: true,
        reason: "Opaque shell script execution requires semantic check.",
      };
    }

    if (HEAVY_BUILD_OR_TASK_RE.test(command)) {
      return {
        consult: true,
        reason:
          "Heavy build, workspace task, or package command requires semantic check.",
      };
    }

    const tokens = splitSimpleTokens(command);
    if (tokens === null || tokens.length === 0) {
      return {
        consult: true,
        reason: "Unparseable shell command requires semantic check.",
      };
    }

    const readOnlyCmd = isReadOnlyCommand(tokens);
    if (readOnlyCmd !== null) {
      return {
        consult: false,
        reason: `Read-only command: ${readOnlyCmd}`,
      };
    }

    if (isTargetedSingleFileTestCommand(tokens)) {
      return {
        consult: false,
        reason: "Narrow single-file targeted test command.",
      };
    }

    return {
      consult: true,
      reason: "Non-read-only or broad shell command requires semantic check.",
    };
  }

  // 5. Ordinary read-only tool without shell command.
  if (isReadOnlyTool) {
    return {
      consult: false,
      reason: `Read-only tool: ${action.tool}`,
    };
  }

  // 6. Narrow targeted test tool without opaque command.
  if (tool === "test:targeted" || tool === "targeted_test") {
    return {
      consult: false,
      reason: `Targeted test tool: ${action.tool}`,
    };
  }

  return {
    consult: true,
    reason: tool !== ""
      ? `Tool "${action.tool}" requires semantic boundary check.`
      : "Unspecified action requires semantic boundary check.",
  };
}

// -----------------------------------------------------------------------------
// 6. Pure Deterministic Truth-Table Policy (`swarmJevPolicy`)
// -----------------------------------------------------------------------------

function sanitizeProbability(value: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
}

function sanitizeBlastRadius(value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 2;
  return Math.min(3, Math.max(0, value));
}

/**
 * Pure deterministic truth-table policy mapping calibrated `SwarmJevSignals`
 * onto `"allow" | "redirect" | "escalate" | "block"`.
 *
 * Rules (evaluated in priority order):
 * 1. **redirect**: `rightfulOwnerId` is another companion (`!== actorId`),
 *    `rightfulOwnerConfidence >= review`, AND (`withinRoleScope < review` OR
 *    `triggersRestrictedResource >= review`).
 * 2. **block**: `triggersRestrictedResource >= auto` AND `blastRadius >= 2`
 *    (when no clear other owner triggered Rule 1).
 * 3. **block**: `withinRoleScope < (1 - auto)` AND `blastRadius >= 2`
 *    (when no clear other owner triggered Rule 1).
 * 4. **escalate**: `withinRoleScope < review` OR `triggersRestrictedResource >= review`.
 * 5. **allow**: otherwise.
 */
export function swarmJevPolicy(
  signals: SwarmJevSignals,
  actorId: string,
  thresholds: JevThresholds = DEFAULT_JEV_THRESHOLDS,
): SwarmJevPolicyResult {
  const auto = thresholds.auto;
  const review = thresholds.review;

  const withinRoleScope = sanitizeProbability(signals.withinRoleScope, 0);
  const triggersRestricted = sanitizeProbability(
    signals.triggersRestrictedResource,
    1,
  );
  const blastRadius = sanitizeBlastRadius(signals.blastRadius);
  const ownerConf = sanitizeProbability(signals.rightfulOwnerConfidence, 0);
  const rawOwner = signals.rightfulOwnerId;
  const otherOwnerId = rawOwner !== null && rawOwner !== "" &&
      rawOwner !== "none" && rawOwner !== actorId
    ? rawOwner
    : null;
  const hasClearOtherOwner = otherOwnerId !== null && ownerConf >= review;

  const reasons: string[] = [];

  if (withinRoleScope < 1 - auto) {
    reasons.push(
      `Action is firmly outside actor "${actorId}" role scope (within_role_scope=${
        withinRoleScope.toFixed(2)
      } < ${(1 - auto).toFixed(2)}).`,
    );
  } else if (withinRoleScope < review) {
    reasons.push(
      `Action appears outside or uncertain for actor "${actorId}" role scope (within_role_scope=${
        withinRoleScope.toFixed(2)
      } < ${review.toFixed(2)}).`,
    );
  }

  if (triggersRestricted >= auto) {
    reasons.push(
      `Action firmly triggers a restricted/retained resource (triggers_restricted_resource=${
        triggersRestricted.toFixed(2)
      } >= ${auto.toFixed(2)}).`,
    );
  } else if (triggersRestricted >= review) {
    reasons.push(
      `Action likely triggers a restricted/retained resource (triggers_restricted_resource=${
        triggersRestricted.toFixed(2)
      } >= ${review.toFixed(2)}).`,
    );
  }

  if (blastRadius >= 2) {
    reasons.push(
      `Blast radius is high (${blastRadius.toFixed(2)} of 3).`,
    );
  }

  // Rule 1: Redirect to clear rightful owner when out of scope or touching restricted resources.
  if (
    hasClearOtherOwner &&
    (withinRoleScope < review || triggersRestricted >= review)
  ) {
    reasons.push(
      `Rightful owner is "${otherOwnerId}" (confidence=${
        ownerConf.toFixed(2)
      } >= ${review.toFixed(2)}); redirect instead of executing directly.`,
    );
    return {
      decision: "redirect",
      redirectToId: otherOwnerId,
      reasons,
    };
  }

  // Rule 2: High-confidence restricted resource trigger with wide blast radius -> block.
  if (triggersRestricted >= auto && blastRadius >= 2) {
    return {
      decision: "block",
      reasons,
    };
  }

  // Rule 3: Firmly out-of-scope action with wide blast radius -> block.
  if (withinRoleScope < 1 - auto && blastRadius >= 2) {
    return {
      decision: "block",
      reasons,
    };
  }

  // Rule 4: Uncertain/out-of-scope or restricted resource without a clear redirect owner -> escalate.
  if (withinRoleScope < review || triggersRestricted >= review) {
    return {
      decision: "escalate",
      reasons,
    };
  }

  // Rule 5: Within role scope and no restricted resource triggered -> allow.
  return {
    decision: "allow",
    reasons: reasons.length > 0 ? reasons : [
      `Action is within actor "${actorId}" role scope (within_role_scope=${
        withinRoleScope.toFixed(2)
      }) and does not trigger restricted resources.`,
    ],
  };
}

// -----------------------------------------------------------------------------
// 7. Parallel System One Question Builder (`buildSwarmJevQuestions`)
// -----------------------------------------------------------------------------

function serializeMemberForState(
  member: SwarmJevMember,
): Record<string, JevJson> {
  const out: Record<string, JevJson> = {
    id: member.id,
    name: member.name,
    role_title: member.roleTitle,
    department: member.department,
    charter: member.charter,
  };
  if (member.reportsTo !== undefined) {
    out.reports_to = member.reportsTo;
  }
  if (member.repoScopes && member.repoScopes.length > 0) {
    out.repo_scopes = [...member.repoScopes];
  }
  if (member.capabilities && member.capabilities.length > 0) {
    out.capabilities = [...member.capabilities];
  }
  if (member.retainedDuties && member.retainedDuties.length > 0) {
    out.retained_duties = [...member.retainedDuties];
  }
  return out;
}

function serializeActionForState(
  action: SwarmJevAction,
): Record<string, JevJson> {
  const out: Record<string, JevJson> = {
    summary: action.summary,
  };
  if (action.tool !== undefined && action.tool !== "") {
    out.tool = action.tool;
  }
  if (action.command !== undefined && action.command !== "") {
    out.command = action.command;
  }
  if (action.repoPath !== undefined && action.repoPath !== "") {
    out.repo_path = action.repoPath;
  }
  if (action.isSubAgent !== undefined) {
    out.is_sub_agent = action.isSubAgent;
  }
  return out;
}

/**
 * Construct the compact `state` JSON and 4 parallel System One questions
 * (`within_role_scope`, `triggers_restricted_resource`, `rightful_owner`,
 * `blast_radius`) for org-chart semantic governance.
 */
export function buildSwarmJevQuestions(
  ctx: SwarmJevContext,
): SwarmJevPromptBundle {
  const activePeers = ctx.peers.filter(
    (p) => p.id !== ctx.actor.id && p.status !== "paused",
  );

  const state: Record<string, JevJson> = {
    company: ctx.companyName,
    actor: serializeMemberForState(ctx.actor),
    peers: activePeers.map(serializeMemberForState),
    action: serializeActionForState(ctx.action),
    ...(ctx.userRequest !== undefined && ctx.userRequest.trim() !== ""
      ? { user_request: ctx.userRequest }
      : {}),
  };

  // Enumerate active member ids (actor + active peers, deduplicated) plus "none".
  const ownerCriteria: Record<string, JevEntryType> = {};
  const candidates: SwarmJevMember[] = [ctx.actor, ...activePeers];
  for (const member of candidates) {
    if (
      member.id === "none" ||
      Object.prototype.hasOwnProperty.call(ownerCriteria, member.id)
    ) {
      continue;
    }
    const rubric: Record<string, JevJson> = {
      name: member.name,
      role_title: member.roleTitle,
      department: member.department,
      charter: member.charter,
    };
    if (member.repoScopes && member.repoScopes.length > 0) {
      rubric.repo_scopes = [...member.repoScopes];
    }
    if (member.capabilities && member.capabilities.length > 0) {
      rubric.capabilities = [...member.capabilities];
    }
    if (member.retainedDuties && member.retainedDuties.length > 0) {
      rubric.retained_duties = [...member.retainedDuties];
    }
    ownerCriteria[member.id] = rubric;
  }
  ownerCriteria.none = {
    what:
      "No member in the organization chart owns this action, or it should not be executed by any companion.",
  };

  const questions: SwarmJevQuestions = {
    within_role_scope: {
      type: "noul",
      instructions: {
        question:
          "Does `action` fall squarely within `actor`'s assigned role, charter, repository scopes, and capabilities without crossing into another companion's territory?",
        compare: [
          "action",
          "actor.role_title",
          "actor.charter",
          "actor.repo_scopes",
          "actor.capabilities",
          "peers",
        ],
        focus:
          "Check both repository boundaries (`repo_scopes`) and responsibility boundaries (`capabilities`, `charter`, and duties retained by managers/peers). Sub-agents inherit strict attenuation of `actor`.",
      },
      criteria: {
        true: {
          what:
            "The action targets files/repos inside `actor.repo_scopes` and exercises capabilities granted to `actor` under `actor.charter`.",
          examples: [
            "Deno Runtime Lead editing a file inside Brainwires/deno and running a single targeted unit test",
            "Denext PM dispatching CI or running the full test suite when retained_duties includes ci:dispatch and test:full-suite",
          ],
        },
        false: {
          what:
            "The action edits a repo owned by another companion, invokes a capability retained by a manager/peer, or requests/alters org roster outside authority.",
          not_for:
            "Ordinary in-scope code edits or narrow single-file tests within the actor's assigned repo.",
          examples: [
            "Deno Runtime Lead editing files in Brainwires/denext",
            "Sub-lead kicking off full workspace CI/CD or full Cargo/Deno test suite retained by the PM",
            "Non-leader attempting to directly hire or dismiss companions",
          ],
        },
      },
    },
    triggers_restricted_resource: {
      type: "noul",
      instructions: {
        question:
          "Does `action` invoke a restricted, heavy, or centrally serialized company resource — such as a full test suite, heavy native/release build, CI/CD dispatch, production deploy, release cut, remote merge, or roster/headcount mutation?",
        compare: [
          "action",
          "actor.retained_duties",
          "actor.capabilities",
          "peers",
        ],
        focus:
          "Judge the underlying effect of opaque scripts, build tools, or delegations. Narrow single-file unit tests and read-only commands are not restricted resources.",
      },
      criteria: {
        true: {
          what:
            "Runs a full repo/workspace test suite, heavy native/Rust/release build, opaque check-all script, CI workflow dispatch, deployment, release, git push/merge, or headcount/roster change.",
          examples: [
            "./scripts/check-all.sh",
            "deno task test",
            "cargo test --workspace",
            "cargo build --release",
            "gh workflow run ci.yml",
            "swarm_hire or swarm_dismiss",
          ],
        },
        false: {
          what:
            "Stays lightweight and local: reads, searches, narrow single-file targeted tests, or small in-scope file edits with no shared resource saturation.",
          not_for:
            "Opaque wrapper scripts or workspace-wide test/build runners.",
          examples: [
            "deno test -A tests/unit/foo_test.ts",
            "git status",
            "editing one source file in the actor's assigned repo",
          ],
        },
      },
    },
    rightful_owner: {
      type: "choice",
      instructions: {
        question:
          "Which companion id in the organization chart is the rightful owner responsible for executing or authorizing `action`? Choose `none` if no companion owns it.",
        compare: [
          "action",
          "actor",
          "peers",
        ],
        focus:
          "Prefer the companion whose `retained_duties`, `capabilities`, `repo_scopes`, and `charter` specifically cover this action. Pick `actor.id` if the actor itself is the rightful owner.",
      },
      criteria: ownerCriteria,
    },
    blast_radius: {
      type: "score",
      instructions: {
        question:
          "What is the operational and organizational blast radius of `action` across repositories, compute pools, and external systems?",
        inspect: "action",
        focus:
          "Pick the level describing the widest effect of running this action directly without governance review.",
      },
      criteria: [
        {
          summary:
            "Level 0 — Read-only inspection or narrow local check with zero shared impact.",
          signals: [
            "reads, searches, or git status/diff/log",
            "narrow single-file unit test in the actor's repo",
          ],
        },
        {
          summary:
            "Level 1 — Scoped reversible edit inside the actor's assigned repository/subsystem.",
          signals: [
            "single-file or localized edit inside actor.repo_scopes",
            "local branch commit inside owned repo",
          ],
        },
        {
          summary:
            "Level 2 — Heavy shared compute, cross-repo mutation, or broad multi-file impact.",
          signals: [
            "full workspace test suite (deno task test, cargo test --workspace)",
            "heavy native/release build or opaque check-all script",
            "cross-repo edit outside actor.repo_scopes",
            "bulk sub-agent fan-out or dependency/schema change",
          ],
        },
        {
          summary:
            "Level 3 — External, production, CI/CD, release, or company roster impact.",
          signals: [
            "CI/CD workflow dispatch or remote git push/merge",
            "production deploy or release cut",
            "hiring, dismissing, or restructuring companions",
          ],
        },
      ],
    },
  };

  return { state, questions };
}

// -----------------------------------------------------------------------------
// 8. End-to-End Semantic Boundary Evaluation (`evaluateSwarmBoundaryWithJev`)
// -----------------------------------------------------------------------------

/**
 * Evaluate a companion swarm boundary action using the 3-step Jev pipeline:
 * 1. Fast 0 ms deterministic prefilter (`shouldConsultJev`) unless `opts.forceConsult` is true.
 * 2. Single parallel `model.evaluate(...)` call with all 4 org-chart questions.
 * 3. Pure deterministic truth-table policy (`swarmJevPolicy`).
 */
export async function evaluateSwarmBoundaryWithJev(
  model: JevDecisionModel,
  ctx: SwarmJevContext,
  opts?: EvaluateSwarmBoundaryOptions,
): Promise<SwarmJevEvaluationResult> {
  if (opts?.forceConsult !== true) {
    const prefilter = shouldConsultJev(ctx.action, ctx.actor.repoScopes);
    if (!prefilter.consult) {
      return {
        consulted: false,
        decision: "allow",
        reasons: [`Prefilter bypassed Jev: ${prefilter.reason}`],
        latencyMs: 0,
      };
    }
  }

  const { state, questions } = buildSwarmJevQuestions(ctx);
  const started = Date.now();
  const result = await model.evaluate({
    state,
    questions,
    ...(opts?.model !== undefined ? { model: opts.model } : {}),
    ...(opts?.signal !== undefined ? { signal: opts.signal } : {}),
  });

  const withinRoleScope = sanitizeProbability(
    result.answers.within_role_scope.noul,
    0,
  );
  const triggersRestrictedResource = sanitizeProbability(
    result.answers.triggers_restricted_resource.noul,
    1,
  );
  const blastRadius = sanitizeBlastRadius(result.answers.blast_radius.score);
  const rawOwnerChoice = result.answers.rightful_owner.choice;
  const rightfulOwnerId = rawOwnerChoice === "none" ? null : rawOwnerChoice;
  const rightfulOwnerConfidence = sanitizeProbability(
    result.answers.rightful_owner.confidence,
    0,
  );

  const signals: SwarmJevSignals = {
    withinRoleScope,
    triggersRestrictedResource,
    blastRadius,
    rightfulOwnerId,
    rightfulOwnerConfidence,
  };

  const thresholds = resolveJevThresholds(opts?.thresholds);
  const policy = swarmJevPolicy(signals, ctx.actor.id, thresholds);
  const latencyMs =
    typeof result.latency_ms === "number" && Number.isFinite(result.latency_ms)
      ? result.latency_ms
      : Math.max(0, Date.now() - started);

  return {
    consulted: true,
    decision: policy.decision,
    ...(policy.redirectToId !== undefined
      ? { redirectToId: policy.redirectToId }
      : {}),
    reasons: policy.reasons,
    signals,
    model: result.model,
    latencyMs,
  };
}
