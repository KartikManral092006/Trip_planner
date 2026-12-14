/*
 * A stand-in for the browser's EventSource (jsdom has none), so tests drive a trip's live
 * updates by hand: open the stream, send events, drop the connection. Tests never reach a
 * real server (PLAN.md section 3). Installed for every test by setup.ts.
 */
export class FakeEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;

  /** Every stream opened since the test began, oldest first. */
  static instances: FakeEventSource[] = [];

  /** The stream opened most recently. */
  static latest(): FakeEventSource {
    const latest = FakeEventSource.instances.at(-1);
    if (!latest) throw new Error('The page opened no event stream.');
    return latest;
  }

  readonly url: string;
  readyState: number = FakeEventSource.CONNECTING;

  constructor(url: string | URL) {
    super();
    this.url = String(url);
    FakeEventSource.instances.push(this);
  }

  close() {
    this.readyState = FakeEventSource.CLOSED;
  }

  /** The server accepted the stream. */
  open() {
    this.assertNotClosed();
    this.readyState = FakeEventSource.OPEN;
    this.dispatchEvent(new Event('open'));
  }

  /** One event, with `data` sent as JSON unless it is already a string. */
  emit(type: string, data: unknown) {
    this.assertNotClosed();
    const text = typeof data === 'string' ? data : JSON.stringify(data);
    this.dispatchEvent(new MessageEvent(type, { data: text }));
  }

  /** The connection dropped or the server refused it. */
  fail() {
    this.assertNotClosed();
    this.dispatchEvent(new Event('error'));
  }

  // A closed stream receives nothing, so a test sending to one has lost track of the page.
  private assertNotClosed() {
    if (this.readyState === FakeEventSource.CLOSED) {
      throw new Error('This event stream was closed by the page.');
    }
  }
}
