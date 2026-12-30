// This edition is for Minecraft only: no story games.
export const isStoryGame = () => false, linkOf = () => "", screenTalkRule = () => "", SCREEN_READ_RULE = "";
export class Tale {
  on = false; live = false; running = false; timer = null; read = [];
  view() { return undefined; }
  start() {} stop() {} reset() {} note() {}
  now() { return ""; }
  screen() { return { said: [], choices: [], open: false }; }
}
