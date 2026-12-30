// This edition is for Minecraft only: films are always off. The names below are what the shared parts of the hub ask for.
export const EXTENSION_ORIGIN = "none";
export const FILM_ROLE = "", FILM_CONTEXT = "", FILM_TALK = "", FILM_SPOILERS = "";
export const FILM_READ = () => "", FILM_LOOK = () => "", FILM_SERIES = () => "";
export class Film {
  on = false; linked = false; ended = false; timer = null; title = ""; name = ""; n = 0; length = 0; pos = 0; seen = [];
  view() { return undefined; }
  start() {} stop() {} heard() {} answered() {} leave() {} saw() {} unseen() {}
  asksScene() { return false; }
  canLook() { return false; }
  few() { return false; }
  mayTalk() { return false; }
  data() { return {}; }
  save() { return ""; }
  async fromPage() { return {}; }
  pick() { throw new Error("이 배포판은 마인크래프트만 지원해요."); }
  turn() { this.pick(); }
}
