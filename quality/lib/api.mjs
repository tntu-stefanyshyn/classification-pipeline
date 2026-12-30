import { DOCUMENTS } from './documents.mjs';

export const DEFAULT_TIMEOUT_MS = 30_000;

/** A GraphQL client that never throws in `send`: every outcome is described in the answer. */
export class Api {
  constructor({ url, token = null, timeoutMs = DEFAULT_TIMEOUT_MS }) {
    this.url = url;
    this.token = token;
    this.timeoutMs = timeoutMs;
  }

  /**
   * Sends one operation. `check(data)` returns a problem with the data, or nothing.
   * `ms` is the time from sending until the whole answer has arrived; `error` is null or
   * `{ kind, message }` with the kind `network`, `timeout`, `http`, `graphql` or `missing_data`.
   */
  async send(name, variables = {}, { check, timeoutMs = this.timeoutMs } = {}) {
    const { operationName, query } = DOCUMENTS[name];
    const body = JSON.stringify({ operationName, variables, query });
    const startedAt = performance.now();
    let status = null;
    let text;
    try {
      const response = await fetch(this.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = response.status;
      text = await response.text();
    } catch (failure) {
      const ms = performance.now() - startedAt;
      const error =
        failure.name === 'TimeoutError'
          ? { kind: 'timeout', message: `немає відповіді за ${timeoutMs} мс` }
          : { kind: 'network', message: failure.cause?.code ?? failure.message };
      return { startedAt, ms, status, data: null, error };
    }
    const ms = performance.now() - startedAt;
    const { data, error } = readAnswer(status, text, check);
    return { startedAt, ms, status, data, error };
  }

  /** The value of the operation, or an exception. */
  async must(name, variables, options) {
    const { data, error } = await this.send(name, variables, options);
    if (error) throw new Error(`${name}: ${error.kind}: ${error.message}`);
    return data[name];
  }

  as(token) {
    return new Api({ url: this.url, token, timeoutMs: this.timeoutMs });
  }
}

export const readAnswer = (status, text, check) => {
  let answer = null;
  try {
    answer = JSON.parse(text);
  } catch {
    // Not JSON: reported below, as an HTTP error when the status says so.
  }
  const data = answer?.data ?? null;
  const message = answer?.errors?.[0]?.message;
  if (status !== 200)
    return { data, error: { kind: 'http', message: message ?? `HTTP ${status}` } };
  if (message !== undefined) return { data, error: { kind: 'graphql', message } };
  if (!data) return { data, error: { kind: 'missing_data', message: 'відповідь без data' } };
  const problem = check?.(data);
  return { data, error: problem ? { kind: 'missing_data', message: problem } : null };
};
