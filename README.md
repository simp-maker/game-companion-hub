# 마인크래프트 컴패니언 허브 (v0.175.0)

AI 캐릭터 친구들과 마인크래프트를 같이 하는 허브예요. 친구들이 몸을 가지고 월드에 들어와 캐고, 짓고, 농사짓고, 수다를 떨어요. **Society: Sunlit Valley** 모드팩을 따로 지원하고, 원하면 **Marinara Engine** 대화와도 이어져요.

내 PC에서만 돌아가고(`127.0.0.1`), 대화 모델과 목소리는 내가 연결한 서비스를 써요. 모델 사용 요금은 그 서비스에서 나와요.

## 필요한 것

| | 버전 | |
|---|---|---|
| Windows | 10 이상 | |
| [Node.js](https://nodejs.org) | 18 이상 (LTS) | 허브를 켜요 |
| [Git](https://git-scm.com) | | 업데이트를 받아요 |
| 마인크래프트 | 1.20.1 + Forge 47.2 이상 | Fabric과 Quilt는 안 돼요 |
| KubeJS, Rhino, Architectury API | 1.20.1용 | 게임과 허브를 이어요 |
| [PlayerEngine](https://www.curseforge.com/minecraft/mc-mods/playerengine), [Player2NPC](https://www.curseforge.com/minecraft/mc-mods/player2npc) | 1.4.0 | 친구들의 몸 |

모드는 이 저장소에 들어 있지 않아요. CurseForge나 Modrinth에서 직접 받아 주세요. 싱글 월드 기준이에요.

## 설치

```
git clone https://github.com/simp-maker/game-companion-hub
```

1. 받은 폴더의 `start.bat`을 더블클릭해요. 검은 창과 브라우저(`http://127.0.0.1:4317`)가 열려요. 검은 창을 닫으면 허브가 꺼져요.
2. **시작 안내**를 따라 게임, 대화 모델, 목소리, 캐릭터를 정해요.
3. **게임 연결**에서 연결 스크립트를 설치하고 마인크래프트를 다시 켜요.
4. 월드에 들어가서 T를 누르고 말을 걸어 보세요. `!`를 치면 쓸 수 있는 명령이 나와요.

## 업데이트

1. 마인크래프트와 허브를 꺼요.
2. 허브 폴더에서 `git pull`을 실행해요.
3. 허브를 다시 켜요.
4. **게임 연결**에 "스크립트 업데이트 필요"가 보이면 누르고, 마인크래프트를 켜요.

설정, API 키, 캐릭터, 기억은 `data` 폴더에만 있고 업데이트가 건드리지 않아요. ZIP으로 받았다면 `git pull`은 안 돼요. 프로그램 파일을 직접 고쳤다면 `git pull`이 멈출 수 있어요.

> `data` 폴더에는 API 키와 대화가 들어 있어요. 다른 사람에게 보내지 마세요.

## Society: Sunlit Valley

팩을 알아보면 저절로 켜져요. 수확, 심기, 물 주기, 축사 돌보기, 기계 수거와 투입, 낚시, 출하, 광산을 팩의 규칙에 맞춰 해요. 채팅에서 `!농장`을 쳐 보세요. 팩은 따로 설치해 주세요.

## Marinara Engine과 잇기 (실험 기능)

캐릭터에게 마인크래프트를 신청하고, 같이 논 기록을 대화에 남겨요. 안 쓰면 연결하지 않아도 돼요. Marinara 2.5.4를 기준으로 만들었고, 다른 버전에서는 안 맞을 수 있어요.

1. Marinara의 설정 → Addons → External Extensions → Import에서 `marinara-extension/game-together.json`을 골라요.
2. Review and Run을 누르고 새로고침해요.
3. 허브의 **채팅 앱 연결**에서 Marinara 주소를 적고 대화를 골라요.
4. 대화 입력창 😊 → Tools → **게임 신청**에서 신청해요.

`git pull`은 허브만 업데이트해요. 확장이 바뀌었다면 파일을 다시 Import해 주세요.

## 알아 둘 점

- 대화 내용과 게임 상황은 내가 연결한 모델 서비스로 보내져요.
- "PlayerEngine 물 탈출 멈춤 방지" 수정은 내 PC에 있는 모드 파일로 만들어요. 버튼을 눌렀을 때만 바뀌고 되돌릴 수 있어요.
- Mojang, Microsoft, 각 모드와 모드팩 제작자와는 관계없는 팬 프로젝트예요.
