// v0.53.0: Sunlit Valley's skill books (society:<id>) as the companions can read them. `effect` = what the hub really
// does for a companion that read it (its own felling / farm hand, the same numbers as Sunlit's scripts give a player);
// books without `effect` are kept in its list but do nothing for a companion yet (they act on player-only things:
// prices, pets, fish ponds, debt …).
export const BOOK_INFO = {
  alias_moss: { en: "Alias Moss", ko: "앨리어스 모스", effect: "felling trees gives mossberries (8% per log) in every season", ko2: "나무 벨 때 이끼열매 8%" },
  animal_fancy: { en: "Animal Fancy", ko: "애니멀 팬시" },
  banana_karenina: { en: "Banana Karenina", ko: "바나나 카레니나", effect: "3 more bananas from every banana tree you pick (pick_fruit)", ko2: "바나나 딸 때 +3개" },
  brine_and_punishment: { en: "Brine and Punishment", ko: "죄와 절임" },
  bluegill_meridian: { en: "Bluegill Meridian", ko: "블루길빛 자오선" },
  bullfish_jobs: { en: "Bullfish Jobs", ko: "불피시잡" },
  canadian_and_famous: { en: "Canadian and Famous", ko: "커네이디언앤페이머스" },
  debt_caverns: { en: "Debt Caverns", ko: "부채 그 첫 5000 동굴" },
  first_aid_guide: { en: "First Aid Guide", ko: "응급 처치 안내서" },
  frogs_bounty_bazaar: { en: "Frog's Bounty Bazaar", ko: "프로그의 현상금 마켓" },
  hitting_hard_and_soft: { en: "Hitting Hard and Soft", ko: "타격에 관한 타격" },
  intro_to_algorithms: { en: "Intro to Algorithms", ko: "알고리즘 입문" },
  no_name_for_the_sheep: { en: "No Name for the Sheep", ko: "이름 없는 양" },
  paradise_crop: { en: "Paradise Crop", ko: "농낙원", effect: "1 more of every crop you harvest (harvest)", ko2: "수확할 때 작물 +1" },
  pond_house_five: { en: "Pond House Five", ko: "제5연못" },
  the_quality_of_the_earth: { en: "The Quality of the Earth", ko: "대지의 사랑받은 사람들" },
  the_red_and_the_black: { en: "The Red and the Black", ko: "적과 흑" },
  phenomenology_of_treasure: { en: "Phenomenology of Treasure", ko: "보물 현상학" },
  slime_contain_protect: { en: "Slime, Contain, Protect.", ko: "슬라임, 격리, 보호." },
  slouching_towards_artistry: { en: "Slouching Towards Artistry", ko: "장인 정신을 향해 웅크리다" },
  the_spark_also_rises: { en: "The Spark Also Rises", ko: "스파크는 다시 떠오른다" },
  universal_methods_of_farming: { en: "Universal Methods of Farming", ko: "농사 방법론" },
  wuthering_logs: { en: "Wuthering Logs", ko: "폭풍의 통나무", effect: "felling trees gives fire logs (15% per log)", ko2: "나무 벨 때 불통나무 15%" },
  women_who_run_with_the_plushies: { en: "Women Who Run with the Plushies", ko: "인형과 함께 달리는 여인들" },
  the_metamorphosize: { en: "The Metamorphosize", ko: "대변신" },
};

/** "Banana Karenina (3 more bananas …); Wuthering Logs (…)" for a companion's own prompt. */
export function skillsText(list) {
  if (!Array.isArray(list) || !list.length) return "";
  return list.map((id) => { const b = BOOK_INFO[id]; return b ? `${b.en}${b.effect ? ` (${b.effect})` : " (no effect for you yet)"}` : id; }).join("; ");
}
