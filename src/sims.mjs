// This edition is for Minecraft only.
export class Sims {
  timer = null; edition = 0; family = false;
  neighbors = { is: () => false, voices: (list) => list };
  view() { return undefined; }
  monitor() {} unmonitor() {} stop() {}
  sims() { return []; }
  roles() { return { locals: [] }; }
  resolveWho() { return ""; }
}
