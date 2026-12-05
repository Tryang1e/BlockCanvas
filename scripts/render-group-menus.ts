// BlockCanvas 그룹 채널용 DeluxeMenus 설정 생성기.
// 디자인 원칙: 바닐라 CHEST 창·슬롯·폰트·아이템을 그대로 사용한다.
// 리소스팩 설정과 관계없이 그룹 메뉴가 깨지지 않도록 그룹 GUI는 바닐라 재질만 사용한다.
// 실행: npx tsx scripts/render-group-menus.ts
import { promises as fs } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const MAIN_DM = path.join(ROOT, "MC_SER/Server/plugins/DeluxeMenus/gui_menus");
const PROJECT_DM = path.join(ROOT, "MC_SER/project_server/plugins/DeluxeMenus/gui_menus");
const DM_TARGETS = [MAIN_DM, PROJECT_DM];

const req = (placeholder: string) => `    view_requirement:\n      requirements:\n        visible:\n          type: '>'\n          input: '${placeholder}'\n          output: '0'\n`;

function lobbyMenu(): string {
  const out: string[] = [
    "# 자동 생성: scripts/render-group-menus.ts",
    "# 1~5행: 열1=공개/비공개, 열2=리더, 열3~9=가입순 멤버. 6행=탐색/관리.",
    "menu_title: '&8그룹 채널 &7(%bcgroup_lobby_page%/%bcgroup_lobby_pages%)'",
    "open_command: bc_groups",
    "register_command: false",
    "bypass_permission: true",
    "update_interval: 1",
    "size: 54",
    "",
    "items:",
  ];
  for (let row = 1; row <= 5; row++) {
    const base = (row - 1) * 9;
    out.push(
      `  'row_${row}_public':`, "    material: LIME_DYE", `    slot: ${base}`, "    priority: 1", "    update_placeholders: true",
      `    display_name: '&a&l○ 공개 · %bcgroup_lobby_${row}_title%'`,
      "    lore:", `      - '&f%bcgroup_lobby_${row}_title%'`, `      - '&7리더 &f%bcgroup_lobby_${row}_leader%'`, `      - '&7인원 &f%bcgroup_lobby_${row}_count%/18'`, "      - ''", "      - '&e▶ 클릭하여 바로 참여'",
      "    view_requirement:", "      requirements:", `        exists: { type: '>', input: '%bcgroup_lobby_${row}_exists%', output: '0' }`, `        public: { type: '>', input: '%bcgroup_lobby_${row}_public%', output: '0' }`,
      "    left_click_commands:", `      - '[player] 그룹 참여 %bcgroup_lobby_${row}_title%'`,
      `  'row_${row}_private':`, "    material: RED_DYE", `    slot: ${base}`, "    priority: 2", "    update_placeholders: true",
      `    display_name: '&c&l○ 비공개 · %bcgroup_lobby_${row}_title%'`,
      "    lore:", `      - '&f%bcgroup_lobby_${row}_title%'`, `      - '&7리더 &f%bcgroup_lobby_${row}_leader%'`, `      - '&7인원 &f%bcgroup_lobby_${row}_count%/18'`, "      - ''", "      - '&e▶ 클릭 후 비밀번호 입력'",
      req(`%bcgroup_lobby_${row}_exists%`).trimEnd(),
      "    left_click_commands:", `      - '[player] 그룹 참여 %bcgroup_lobby_${row}_title%'`,
      `  'row_${row}_empty':`, "    material: LIGHT_GRAY_STAINED_GLASS_PANE", `    slot: ${base}`, "    priority: 3", "    display_name: '&8○ 빈 그룹 행'",
    );
    for (let member = 1; member <= 8; member++) {
      const slot = base + member;
      out.push(
        `  'row_${row}_member_${member}':`, `    material: 'head-%bcgroup_lobby_${row}_member_${member}_account%'`, `    slot: ${slot}`, "    priority: 1", "    update_placeholders: true",
        `    display_name: '&f%bcgroup_lobby_${row}_member_${member}_display%'`,
        "    lore:", `      - '&7역할 &f%bcgroup_lobby_${row}_member_${member}_role%'`, `      - '&7%bcgroup_lobby_${row}_title%'`, `      - '&7%bcgroup_lobby_${row}_visibility% · %bcgroup_lobby_${row}_count%/18'`,
        req(`%bcgroup_lobby_${row}_member_${member}_exists%`).trimEnd(),
        `  'row_${row}_member_${member}_empty':`, "    material: LIGHT_GRAY_STAINED_GLASS_PANE", `    slot: ${slot}`, "    priority: 2", "    display_name: '&8□ 빈 자리'",
      );
    }
  }
  out.push(
    "  'prev':", "    material: ARROW", "    slot: 45", "    display_name: '&e이전 페이지'", "    left_click_commands:", "      - '[player] 그룹 이전'",
    "  'bottom_fill_1':", "    material: GRAY_STAINED_GLASS_PANE", "    slots: [46, 48, 50, 52]", "    display_name: ' '",
    "  'create':", "    material: EMERALD", "    slot: 47", "    display_name: '&a&l새 그룹 만들기'", "    lore:", "      - '&7클릭 후 채팅에 이름을 입력합니다. (최대 15자)'", "      - '&8입력은 공개 채팅/Discord에 표시되지 않습니다.'", "    left_click_commands:", "      - '[player] 그룹 입력 생성'",
    "  'my_room':", "    material: PAPER", "    slot: 49", "    display_name: '&b&l내 그룹 상태'", "    left_click_commands:", "      - '[player] 그룹 상태'",
    "  'next':", "    material: SPECTRAL_ARROW", "    slot: 51", "    display_name: '&e다음 페이지'", "    left_click_commands:", "      - '[player] 그룹 다음'",
    "  'close':", "    material: BARRIER", "    slot: 53", "    display_name: '&c닫기'", "    left_click_commands:", "      - '[close]'", "",
  );
  return out.join("\n");
}

function roomMenu(): string {
  const out: string[] = [
    "# 자동 생성: scripts/render-group-menus.ts",
    "# /월드 정보 관리창과 동일한 구조: 상단 요약, 18명, 구분행, 액션 바, 중앙 뒤로가기.",
    "menu_title: '&8%bcgroup_room_title% | %bcgroup_room_leader%'",
    "open_command: bc_group_room",
    "register_command: false",
    "bypass_permission: true",
    "update_interval: 1",
    "size: 54",
    "",
    "items:",
    "  'frame':", "    material: GRAY_STAINED_GLASS_PANE", "    slots: [0,1,2,3,5,6,7,8,27,28,29,30,31,32,33,34,35,36,43,44,45,46,47,48,50,51,52,53]", "    display_name: ' '",
    "  'info':", "    material: PAPER", "    slot: 4", "    update_placeholders: true", "    display_name: '&b&l%bcgroup_room_title%'", "    lore:", "      - '&7리더 &f%bcgroup_room_leader%'", "      - '&7공개 상태 &f%bcgroup_room_visibility%'", "      - '&7인원 &f%bcgroup_room_count%/18'",
    "  'invite':", "    material: NAME_TAG", "    slot: 37", "    priority: 1", "    display_name: '&a&l멤버 초대'", "    lore:", "      - '&7닉네임을 직접 입력합니다.'", req("%bcgroup_viewer_leader%").trimEnd(), "    left_click_commands:", "      - '[player] 그룹 입력 초대'",
    "  'invite_disabled':", "    material: GRAY_DYE", "    slot: 37", "    priority: 2", "    display_name: '&8멤버 초대 · 리더 전용'",
    "  'transfer':", "    material: LEAD", "    slot: 38", "    priority: 1", "    display_name: '&e&l리더 양도'", "    lore:", "      - '&7대상의 닉네임을 직접 입력합니다.'", "      - '&7대상이 수락해야 양도가 완료됩니다.'", req("%bcgroup_viewer_leader%").trimEnd(), "    left_click_commands:", "      - '[player] 그룹 입력 양도'",
    "  'transfer_disabled':", "    material: GRAY_DYE", "    slot: 38", "    priority: 2", "    display_name: '&8리더 양도 · 리더 전용'",
    "  'chat':", "    material: WRITABLE_BOOK", "    slot: 39", "    display_name: '&b&l그룹 채팅 모드 전환'", "    lore:", "      - '&7현재 값: %bcgroup_chat_mode%'", "      - '&7/채팅 끄기와 무관하게 항상 수신합니다.'", "      - '&7Discord 서버공간에는 전달되지 않습니다.'", "    left_click_commands:", "      - '[player] 그룹챗'",
    "  'public_now':", "    material: LIME_DYE", "    slot: 40", "    priority: 1", "    update_placeholders: true", "    display_name: '&a&l공개방 · 클릭하여 비공개 전환'", "    view_requirement:", "      requirements:", "        leader: { type: '>', input: '%bcgroup_viewer_leader%', output: '0' }", "        public: { type: '>', input: '%bcgroup_room_public%', output: '0' }", "    left_click_commands:", "      - '[player] 그룹 비공개'",
    "  'private_now':", "    material: RED_DYE", "    slot: 40", "    priority: 2", "    update_placeholders: true", "    display_name: '&c&l비공개방 · 클릭하여 공개 전환'", req("%bcgroup_viewer_leader%").trimEnd(), "    left_click_commands:", "      - '[player] 그룹 공개'",
    "  'visibility_disabled':", "    material: GRAY_DYE", "    slot: 40", "    priority: 3", "    display_name: '&8공개 설정 · 리더 전용'",
    "  'password':", "    material: TRIPWIRE_HOOK", "    slot: 41", "    priority: 1", "    display_name: '&e&l비밀번호 설정'", "    lore:", "      - '&7채팅 입력은 외부에 표시되지 않습니다.'", req("%bcgroup_viewer_leader%").trimEnd(), "    left_click_commands:", "      - '[player] 그룹 입력 비밀번호'",
    "  'password_disabled':", "    material: GRAY_DYE", "    slot: 41", "    priority: 2", "    display_name: '&8비밀번호 · 리더 전용'",
    "  'leave':", "    material: BARRIER", "    slot: 42", "    display_name: '&c&l그룹 나가기'", "    lore:", "      - '&7리더가 나가면 가장 먼저 들어온 멤버에게 자동 승계됩니다.'", "    left_click_commands:", "      - '[player] 그룹 나가기'", "      - '[close]'",
  ];
  for (let i = 1; i <= 18; i++) {
    const slot = 8 + i;
    out.push(
      `  'member_${i}':`, `    material: 'head-%bcgroup_member_${i}_account%'`, `    slot: ${slot}`, "    priority: 1", "    update_placeholders: true",
      `    display_name: '&f%bcgroup_member_${i}_display%'`, "    lore:", `      - '&7역할 &f%bcgroup_member_${i}_role%'`, "      - ''", "      - '&c리더: 우클릭하여 추방'",
      req(`%bcgroup_member_${i}_exists%`).trimEnd(),
      "    right_click_commands:", `      - '[player] 그룹 추방 %bcgroup_member_${i}_uuid%'`,
      `  'member_${i}_empty':`, "    material: LIGHT_GRAY_STAINED_GLASS_PANE", `    slot: ${slot}`, "    priority: 2", "    display_name: '&8□ 빈 자리'",
    );
  }
  out.push(
    "  'back':", "    material: ARROW", "    slot: 49", "    display_name: '&e← 그룹 목록으로'", "    lore:", "      - '&7그룹 목록으로 돌아갑니다.'", "    left_click_commands:", "      - '[player] 그룹 목록'", "",
  );
  return out.join("\n");
}

async function main() {
  await Promise.all(DM_TARGETS.map((directory) => fs.mkdir(directory, { recursive: true })));
  await Promise.all(DM_TARGETS.flatMap((directory) => [
    fs.writeFile(path.join(directory, "bc_groups.yml"), lobbyMenu(), "utf8"),
    fs.writeFile(path.join(directory, "bc_group_room.yml"), roomMenu(), "utf8"),
  ]));

  // 프로젝트 서버에는 그룹 메뉴만 필요하다. 기존 설정이 없을 때에만 최소 등록 파일을 만든다.
  const projectConfig = path.join(PROJECT_DM, "..", "config.yml");
  try {
    await fs.access(projectConfig);
  } catch {
    await fs.writeFile(projectConfig, [
      "use_admin_commands_in_menus_list: false",
      "menus_list_page_size: 10",
      "metas_list_page_size: 15",
      "debug: HIGHEST",
      "check_updates: true",
      "gui_menus:",
      "  bc_groups:",
      "    file: bc_groups.yml",
      "  bc_group_room:",
      "    file: bc_group_room.yml",
      "",
    ].join("\n"), "utf8");
  }
  console.log("Generated group menus for main/project (vanilla materials, no resource-pack dependency)");
}
main().catch((error) => { console.error(error); process.exit(1); });
