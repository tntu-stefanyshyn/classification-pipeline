import { waitFor } from './options.mjs';

/** A hung page never answers; without a limit the check would wait for it forever. */
const COMMAND_TIMEOUT_MS = 30_000;

/** A page of the running client, driven over the Chrome DevTools Protocol. */
class Page {
  constructor(socket) {
    this.socket = socket;
    this.lastId = 0;
    this.pending = new Map();
    socket.addEventListener('message', ({ data }) => {
      const { id, result, error } = JSON.parse(data);
      const waiting = this.pending.get(id);
      if (!waiting) return;
      this.pending.delete(id);
      if (error) waiting.reject(new Error(error.message));
      else waiting.resolve(result);
    });
    socket.addEventListener('close', () => {
      for (const { reject } of this.pending.values()) reject(new Error('Клієнт закрився'));
      this.pending.clear();
    });
  }

  send(method, params = {}) {
    if (this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Клієнт закрився'));
    }
    this.lastId += 1;
    const id = this.lastId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Клієнт не відповів на ${method}`));
      }, COMMAND_TIMEOUT_MS);
      const settle = (done) => (value) => {
        clearTimeout(timer);
        done(value);
      };
      this.pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Runs a function in the page; its arguments and result travel as JSON. */
  async run(body, ...args) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
      expression: `(${body})(...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) {
      const { exception, text } = exceptionDetails;
      throw new Error((exception?.description ?? text).split('\n')[0].replace(/^Error: /, ''));
    }
    return result.value;
  }

  /** Waits until the function returns something truthy; the error names what was awaited. */
  async waitFor(what, body, args = [], timeoutMs = 30_000) {
    const value = await waitFor(() => this.run(body, ...args), { timeoutMs, intervalMs: 250 });
    if (!value) throw new Error(`Не дочекалися: ${what}`);
    return value;
  }

  /** Types into a field like a user: focuses it and inserts the text. */
  async type(selector, text) {
    await this.waitFor(`поле ${selector}`, (css) => Boolean(document.querySelector(css)), [
      selector,
    ]);
    await this.run((css) => document.querySelector(css).focus(), selector);
    await this.send('Input.insertText', { text });
  }

  /** Clicks the first enabled element that matches the selector and, when given, the text. */
  async click(selector, text, timeoutMs) {
    await this.waitFor(
      `елемент ${selector}${text ? ` «${text}»` : ''}`,
      (css, label) => {
        const element = [...document.querySelectorAll(css)].find(
          (item) => !item.disabled && (!label || item.textContent.trim() === label)
        );
        element?.click();
        return Boolean(element);
      },
      [selector, text ?? null],
      timeoutMs
    );
  }

  text() {
    return this.run(() => document.body.innerText);
  }

  close() {
    this.socket.close();
  }
}

/** Connects to the window of the client; its DevTools window is another target. */
export const connectToClient = async (port, timeoutMs, isRunning) => {
  const target = await waitFor(
    async () => {
      if (!isRunning()) throw new Error('Клієнт завершився одразу після запуску');
      try {
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        return targets.find(({ type, url }) => type === 'page' && url.startsWith('file:'));
      } catch {
        return null;
      }
    },
    { timeoutMs }
  );
  if (!target) throw new Error('Вікно клієнта не відкрилося');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('Немає зʼєднання з вікном')), {
      once: true,
    });
  });
  return new Page(socket);
};
