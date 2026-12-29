// Finishes the Telegram push setup: with TELEGRAM_BOT_TOKEN already in .env, finds the chat you
// opened with the bot, writes TELEGRAM_CHAT_ID and NOTIFY=telegram into .env, and sends a test message.
//   npm run notify:telegram
// The token is read from .env and never printed.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../src/config.ts';
import { say } from '../src/language.ts';

const envFile = join(ROOT, '.env');
const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
if (!token) {
  console.log(say('Add the line TELEGRAM_BOT_TOKEN=<the token BotFather gave you> to .env first, then run this again.', '先在 .env 里加一行 TELEGRAM_BOT_TOKEN=<BotFather 给你的 token>，再运行这个命令。'));
  process.exit(1);
}

const api = async (method: string, body?: object) => {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  return (await res.json()) as { ok: boolean; result?: any; description?: string };
};

const me = await api('getMe');
if (!me.ok) {
  console.log(say(`The token is wrong: ${me.description}. Check TELEGRAM_BOT_TOKEN in .env.`, `token 不对：${me.description}。请检查 .env 里的 TELEGRAM_BOT_TOKEN。`));
  process.exit(1);
}

const updates = await api('getUpdates');
const chats = new Map<number, string>();
for (const u of updates.result ?? []) {
  const chat = (u.message ?? u.edited_message)?.chat;
  if (chat?.type === 'private') chats.set(chat.id, [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username);
}
if (chats.size === 0) {
  console.log(say(`Open @${me.result.username} in Telegram, press Start and send it anything, then run this again.`, `在 Telegram 里打开 @${me.result.username}，点「Start」并随便发一句话，然后再运行这个命令。`));
  process.exit(1);
}
if (chats.size > 1) {
  console.log(say('More than one person has written to this bot. Put your own number into .env as TELEGRAM_CHAT_ID:', '有多个人给这个 bot 发过消息，请把你自己的那个写进 .env 的 TELEGRAM_CHAT_ID：'));
  for (const [id, name] of chats) console.log(`  ${id}  ${name}`);
  process.exit(1);
}

const [[chatId, name]] = [...chats];
let env = readFileSync(envFile, 'utf8');
const set = (key: string, value: string) => {
  const line = `${key}=${value}`;
  env = new RegExp(`^${key}=.*$`, 'm').test(env)
    ? env.replace(new RegExp(`^${key}=.*$`, 'm'), line)
    : `${env.replace(/\s*$/, '')}\n${line}\n`;
};
set('NOTIFY', 'telegram');
set('TELEGRAM_CHAT_ID', String(chatId));
writeFileSync(envFile, env, 'utf8');

const sent = await api('sendMessage', {
  chat_id: chatId,
  text: say('Castores is connected: you will hear from it here when a decision card waits for long or an agent has a problem.', 'Castores 已连接：以后有决策卡长时间没答、或者 Agent 出了问题，会在这里提醒你。'),
});
console.log(
  sent.ok
    ? say(`Connected to ${name} (chat ${chatId}); a test message is on its way. Restart from the dashboard to switch it on.`, `已连接 ${name}（chat ${chatId}），测试消息已发出。到 Dashboard 点「平滑重启」后，推送就生效了。`)
    : say(`Written to .env, but the test message did not get through: ${sent.description}`, `已写入 .env，但测试消息没发出去：${sent.description}`),
);
