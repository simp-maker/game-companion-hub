// Game Companion Hub - start with:  node hub.mjs   (or double-click 시작.bat)
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const major = Number(process.versions.node.split(".")[0]);
if (major < 18) {
  console.error(`\n[컴패니언 허브] Node.js ${process.versions.node} 은(는) 너무 오래됐어요. Node.js 18 이상이 필요해요 (https://nodejs.org 에서 LTS 설치).\n`);
  process.exit(1);
}

const { Store } = await import("./src/store.mjs");
const { createHub } = await import("./src/server.mjs");

const root = path.dirname(fileURLToPath(import.meta.url));
const store = new Store(process.env.HUB_DATA || path.join(root, "data"));
if (store.config.game.mode !== "minecraft" || !store.isMinecraft(store.config.world)) store.switchGame("minecraft", "마인크래프트");
const port = Number(process.env.HUB_PORT) || store.config.port || 4317;
const hub = createHub(store);

hub.server.on("error", (e) => {
  if (e.code === "EADDRINUSE") console.error(`\n[컴패니언 허브] ${port}번 포트를 이미 쓰고 있어요. 허브가 이미 켜져 있는지 확인해 주세요. (브라우저에서 http://127.0.0.1:${port})\n  다른 프로그램이 이 포트를 쓰고 있다면 data\\config.json 의 "port" 값을 바꿔 주세요 (예: 4318).\n`);
  else console.error(e);
  process.exit(1);
});

hub.server.listen(port, "127.0.0.1", () => {
  hub.setPort(port);
  hub.engine.pz.monitor();
  hub.engine.sims.monitor();
  hub.engine.eyes.monitor();
  const url = `http://127.0.0.1:${port}`;
  console.log(`\n  게임 컴패니언 허브가 켜졌어요:  ${url}\n  이 창을 닫으면 허브도 꺼져요.\n`);
  if (!process.argv.includes("--no-open") && process.platform === "win32") {
    spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
  }
});

let closing=false;
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(sig, async () => {
  if (closing) process.exit(0);
  closing=true;
  hub.close();
  const jobs=hub.engine.pendingDigests();
  if (jobs.length) {
    console.log("진행 중인 요약을 최대 60초 기다려요. 다시 Ctrl+C를 누르면 바로 종료해요.");
    const finished=await Promise.race([Promise.allSettled(jobs),new Promise(r=>setTimeout(r,60000))]);
    if (!finished || finished.some(r=>r.status==="rejected")) console.warn("끝나지 않은 요약은 기억의 지난 대화에서 다시 만들 수 있어요.");
  }
  process.exit(0);
});
