
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** A server on this PC or the home network: usually one model on one graphics card. */
export function localAddress(url) {
  return /^(https?:\/\/)?(localhost|127\.|0\.0\.0\.0|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(String(url || "").trim());
}

/**
 * How many requests at once. The smallest plans allow (12-2026): Fish Audio 5, Inworld 5, ElevenLabs 2 (free).
 * One is left free where there are five, for tests and other programs on the same account.
 */
export function voiceSlots(provider) {
  if (localAddress(provider?.baseUrl)) return 1;
  return { fish: 4, inworld: 4 }[provider?.type] || 2;
}

/** Longest wait for one answer: long lines take longer (about 0.1 s a letter was measured on 12-26). */
export function voiceTimeout(provider, text) {
  return localAddress(provider?.baseUrl) ? 120_000 : Math.min(120_000, 30_000 + String(text || "").length * 200);
}

/** Worth asking again: no connection, no answer, too many requests, trouble on their side. Not: wrong key, no credit, wrong voice. */
export const worthRetry = (e) => Boolean(e?.retry);

export class VoicePool {
  constructor({ log = () => {}, tries = 3, pause = 1000, calmMs = 60_000, timeoutFor = voiceTimeout } = {}) {
    this.log = log; this.tries = tries; this.pause = pause; this.calmMs = calmMs; this.timeoutFor = timeoutFor; this.lanes = new Map();
  }
  /** One lane per service: its limit counts all keys of an account together. */
  lane(provider) {
    const key = `${provider?.type || ""}|${String(provider?.baseUrl || "").replace(/\/+$/, "")}`;
    if (!this.lanes.has(key)) this.lanes.set(key, { busy: 0, waiting: [], fewer: 0, fewerAt: 0 });
    return this.lanes.get(key);
  }
  slots(lane, provider) {
    if (lane.fewer && Date.now() - lane.fewerAt > this.calmMs) lane.fewer = 0;
    return Math.max(1, voiceSlots(provider) - lane.fewer);
  }
  /** A line asked for again goes first: the lines after it are waiting for it. */
  enter(lane, provider, first) {
    return new Promise((go) => { lane.waiting[first ? "unshift" : "push"]({ go, provider }); this.pump(lane); });
  }
  pump(lane) {
    while (lane.waiting.length && lane.busy < this.slots(lane, lane.waiting[0].provider)) { lane.busy++; lane.waiting.shift().go(); }
  }
  /** ask(timeoutMs) -> audio. A slot is held only while a request runs, not during the pause before the next try. */
  async make(provider, text, ask, line = "-") {
    const lane = this.lane(provider), limit = this.timeoutFor(provider, text);
    const fish = provider?.type === "fish";
    // A slow free-tier synthesis loses its place when restarted. Spend the
    // existing total budget on one wait. Fast transient errors still retry.
    const slowQueue = fish && /^s3[\w.-]*-free$/i.test(provider.model || "");
    let spent = 0;
    for (let n = 1; ; n++) {
      const queued = Date.now();
      await this.enter(lane, provider, n > 1);
      const at = Date.now();
      let error, result;
      // all tries of one line together take at most one and a half waits, so a dead line does not hold up the next
      const budget = limit * 1.5 - spent;
      try { result = await ask(Math.max(1, slowQueue ? budget : Math.min(limit, budget))); return result; }
      catch (e) { error = e; }
      finally {
        const elapsed = Date.now() - at;
        spent += elapsed; lane.busy--; this.pump(lane);
        if (fish) {
          const t = (error || result)?.voiceTiming;
          const status = !error ? "ok" : error.timedOut ? "timeout" : error.status || "failed";
          this.log(`Fish Audio #${line} try=${n} ${status} queueMs=${at-queued} requestMs=${elapsed} headersMs=${t?.headersMs ?? "-"} bodyMs=${t?.bodyMs ?? "-"}`);
        }
      }
      if (error.status === 429) { lane.fewer = Math.min(voiceSlots(provider) - 1, lane.fewer + 1); lane.fewerAt = Date.now(); }
      const rest = Math.max(this.pause * 2 ** (n - 1), Math.min(10_000, error.retryAfterMs || 0));
      if (!worthRetry(error) || (slowQueue && error.timedOut) || n >= this.tries || spent + rest >= limit * 1.5) { error.voiceTries = n; throw error; }
      this.log(`voice: try ${n} failed (${String(error.message).slice(0, 160)}), again in ${rest} ms`);
      await wait(rest);
      spent += rest;
    }
  }
}
