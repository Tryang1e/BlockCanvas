import "dotenv/config";
import { REST, Routes, SlashCommandBuilder } from "discord.js";

const TOKEN = process.env.DISCORD_BOT_TOKEN ?? "";
const CLIENT_ID = process.env.DISCORD_CLIENT_ID ?? "";
const GUILD_ID = process.env.DISCORD_GUILD_ID ?? "";

if (!TOKEN || !CLIENT_ID) {
  console.error("DISCORD_BOT_TOKEN / DISCORD_CLIENT_ID 가 필요합니다. bot/.env 를 확인하세요.");
  process.exit(1);
}

const commands = [
  new SlashCommandBuilder()
    .setName("홍보")
    .setDescription("내 플롯을 이 채널에 홍보합니다.")
    .addStringOption((o) => o.setName("플롯").setDescription("플롯 ID (예: 1;2)").setRequired(true)),
  new SlashCommandBuilder()
    .setName("판매")
    .setDescription("내 플롯을 판매글로 이 채널에 게시합니다.")
    .addStringOption((o) => o.setName("플롯").setDescription("플롯 ID (예: 1;2)").setRequired(true)),
  new SlashCommandBuilder()
    .setName("내정보")
    .setDescription("내 프로필(플롯·월드·코인·클라우드)을 카드로 확인합니다."),
  // 일퀘 — 같은 화면을 세 이름으로 연다. 디스코드 슬래시 명령엔 '별칭' 개념이 없어서 각각 등록해야 한다
  // (봇 쪽 switch 는 세 케이스가 같은 핸들러로 떨어진다).
  new SlashCommandBuilder()
    .setName("일퀘")
    .setDescription("오늘의 일일 퀘스트를 확인하고 보상을 받습니다."),
  new SlashCommandBuilder()
    .setName("quest")
    .setDescription("오늘의 일일 퀘스트를 확인하고 보상을 받습니다. (/일퀘 와 동일)"),
  new SlashCommandBuilder()
    .setName("daily")
    .setDescription("오늘의 일일 퀘스트를 확인하고 보상을 받습니다. (/일퀘 와 동일)"),
  new SlashCommandBuilder()
    .setName("자랑")
    .setDescription("내 연속 출석·누적 건축 기록을 카드로 채널에 자랑합니다."),
].map((c) => c.toJSON());

const rest = new REST({ version: "10" }).setToken(TOKEN);

async function main() {
  try {
    if (GUILD_ID) {
      await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
      console.log(`길드(${GUILD_ID})에 슬래시 명령 ${commands.length}개 등록 완료 (즉시 반영).`);
    } else {
      await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
      console.log(`글로벌 슬래시 명령 ${commands.length}개 등록 완료 (반영까지 최대 1시간).`);
    }
  } catch (err) {
    console.error("명령 등록 실패:", err);
    process.exit(1);
  }
}

main();
