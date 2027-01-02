// Streaming output is plain text until the complete message is rendered once.
// Never rebuild the DOM or parse the full Markdown on every frame.
export class LiveTextBuffer {
  constructor(node, renderMarkdown) {
    this.node = node;
    this.renderMarkdown = renderMarkdown;
    this.chunks = [];
    this.sent = 0;
    this.textNode = null;
    this.finished = false;
  }
  append(value) {
    if (this.finished) return;
    const text = String(value ?? '');
    if (text) this.chunks.push(text);
  }
  flush() {
    if (this.finished || this.sent === this.chunks.length) return false;
    if (!this.textNode) {
      this.textNode = this.node.ownerDocument.createTextNode('');
      this.node.replaceChildren(this.textNode);
      this.node.style.whiteSpace = 'pre-wrap';
    }
    const delta = this.chunks.slice(this.sent).join('');
    this.textNode.appendData(delta);
    this.sent = this.chunks.length;
    return true;
  }
  finish() {
    if (this.finished) return false;
    this.finished = true;
    if (!this.chunks.length) return false;
    this.node.style.whiteSpace = '';
    this.node.innerHTML = this.renderMarkdown(this.chunks.join(''));
    this.chunks = [];
    this.textNode = null;
    return true;
  }
}

// Identical polls share one request. A new key cancels the obsolete request.
export function latestRequest() {
  let active = null;
  function cancel() {
    const old = active;
    active = null;
    old?.controller.abort();
  }
  function run(key, fetcher, apply, timeoutMs) {
    if (active?.key === key) return active.promise;
    cancel();
    const controller = new AbortController();
    const request = { key, controller, promise: null };
    active = request;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    request.promise = Promise.resolve().then(() => fetcher(controller.signal)).then(result => {
      if (active === request && !controller.signal.aborted) apply(result);
      return result;
    }).catch(error => {
      if (controller.signal.aborted) return undefined;
      throw error;
    }).finally(() => {
      clearTimeout(timer);
      if (active === request) active = null;
    });
    return request.promise;
  }
  return { run, cancel };
}
