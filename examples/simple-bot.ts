import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface WeixinMessage {
  seq?: number;
  message_id?: number;
  from_user_id?: string;
  to_user_id?: string;
  client_id?: string;
  create_time_ms?: number;
  update_time_ms?: number;
  session_id?: string;
  group_id?: string;
  message_type?: number;
  message_state?: number;
  item_list?: MessageItem[];
  context_token?: string;
}

interface MessageItem {
  type?: number;
  text_item?: { text?: string };
  voice_item?: { text?: string };
  image_item?: unknown;
  video_item?: unknown;
  file_item?: unknown;
}

interface GetUpdatesResp {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  msgs?: WeixinMessage[];
  get_updates_buf?: string;
  longpolling_timeout_ms?: number;
}

const MessageItemType = {
  TEXT: 1,
  IMAGE: 2,
  VOICE: 3,
  FILE: 4,
  VIDEO: 5,
};

function readPackageJson(): { version?: string; ilink_appid?: string } {
  try {
    const candidate = path.join(__dirname, "package.json");
    if (fs.existsSync(candidate)) {
      return JSON.parse(fs.readFileSync(candidate, "utf-8"));
    }
  } catch {}
  return {};
}

const pkg = readPackageJson();
const CHANNEL_VERSION = pkg.version ?? "2.4.3";
const ILINK_APP_ID: string = pkg.ilink_appid ?? "bot";

function buildClientVersion(version: string): number {
  const parts = version.split(".").map((p) => parseInt(p, 10));
  return ((parts[0] ?? 0) << 16) | ((parts[1] ?? 0) << 8) | (parts[2] ?? 0);
}

const ILINK_APP_CLIENT_VERSION: number = buildClientVersion(pkg.version ?? "0.0.0");

function randomWechatUin(): string {
  const uint32 = crypto.randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(uint32), "utf-8").toString("base64");
}

function buildBaseInfo() {
  return {
    channel_version: CHANNEL_VERSION,
    bot_agent: "OpenClaw",
  };
}

async function apiPost(
  baseUrl: string,
  endpoint: string,
  body: object,
  token?: string
): Promise<string> {
  const base = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
  const url = new URL(endpoint, base);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "AuthorizationType": "ilink_bot_token",
    "iLink-App-Id": ILINK_APP_ID,
    "iLink-App-ClientVersion": String(ILINK_APP_CLIENT_VERSION),
    "X-WECHAT-UIN": randomWechatUin(),
  };
  if (token?.trim()) {
    headers["Authorization"] = `Bearer ${token.trim()}`;
  }
  const res = await fetch(url.toString(), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(`${endpoint} ${res.status}: ${rawText}`);
  }
  return rawText;
}

async function getUpdates(params: {
  baseUrl: string;
  token: string;
  get_updates_buf?: string;
  timeoutMs?: number;
}): Promise<GetUpdatesResp> {
  const timeout = params.timeoutMs ?? 35000;
  try {
    const rawText = await apiPost(
      params.baseUrl,
      "ilink/bot/getupdates",
      {
        get_updates_buf: params.get_updates_buf ?? "",
        base_info: buildBaseInfo(),
      },
      params.token
    );
    return JSON.parse(rawText);
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      return { ret: 0, msgs: [], get_updates_buf: params.get_updates_buf };
    }
    throw err;
  }
}

async function sendMessage(params: {
  baseUrl: string;
  token: string;
  to: string;
  text: string;
  contextToken?: string;
}): Promise<void> {
  await apiPost(
    params.baseUrl,
    "ilink/bot/sendmessage",
    {
      msg: {
        to_user_id: params.to,
        context_token: params.contextToken,
        item_list: [
          {
            type: MessageItemType.TEXT,
            text_item: { text: params.text },
          },
        ],
      },
      base_info: buildBaseInfo(),
    },
    params.token
  );
}

function extractTextBody(itemList?: MessageItem[]): string {
  if (!itemList?.length) return "";
  for (const item of itemList) {
    if (item.type === MessageItemType.TEXT && item.text_item?.text != null) {
      return String(item.text_item.text);
    }
    if (item.type === MessageItemType.VOICE && item.voice_item?.text) {
      return item.voice_item.text;
    }
  }
  return "";
}

export async function runWeixinBot(params: { baseUrl: string; token: string }) {
  let getUpdatesBuf = "";
  console.log(`[Bot] Starting weixin bot (${params.baseUrl})`);
  console.log("[Bot] Press Ctrl+C to stop\n");

  while (true) {
    try {
      const resp = await getUpdates({
        baseUrl: params.baseUrl,
        token: params.token,
        get_updates_buf: getUpdatesBuf,
        timeoutMs: 35000,
      });

      if (resp.get_updates_buf != null && resp.get_updates_buf !== "") {
        getUpdatesBuf = resp.get_updates_buf;
      }

      const list = resp.msgs ?? [];
      if (list.length > 0) {
        console.log(`[Bot] Received ${list.length} message(s)`);
      }

      for (const msg of list) {
        const fromUserId = msg.from_user_id ?? "";
        const textBody = extractTextBody(msg.item_list);
        const contextToken = msg.context_token;
        const msgId = msg.message_id ?? msg.seq ?? "?";

        console.log(`[Bot] Message from=${fromUserId} msgId=${msgId}`);
        console.log(`[Bot]   Body: "${textBody}"`);
        console.log(`[Bot]   ContextToken: ${contextToken ? "present" : "none"}`);

        if (textBody) {
          console.log(`[Bot] Sending "helloworld" to ${fromUserId}`);
          try {
            await sendMessage({
              baseUrl: params.baseUrl,
              token: params.token,
              to: fromUserId,
              text: "helloworld",
              contextToken,
            });
            console.log(`[Bot] Response sent successfully`);
          } catch (sendErr) {
            console.error(`[Bot] Failed to send response: ${sendErr}`);
          }
        }
        console.log();
      }

      if (list.length === 0) {
        process.stdout.write(".");
      }
    } catch (err) {
      console.error(`\n[Bot] Error: ${err}`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const baseUrl = process.env.WEIXIN_BASE_URL;
  const token = process.env.WEIXIN_TOKEN;

  if (!baseUrl || !token) {
    console.error("Error: Missing required environment variables:");
    console.error("  WEIXIN_BASE_URL - e.g., https://api.example.com");
    console.error("  WEIXIN_TOKEN    - Bot token from login");
    console.error("\nUsage:");
    console.error("  WEIXIN_BASE_URL=https://api.example.com WEIXIN_TOKEN=xxx node dist/examples/simple-bot.js");
    console.error("  Or with tsx:");
    console.error("  WEIXIN_BASE_URL=https://api.example.com WEIXIN_TOKEN=xxx npx tsx examples/simple-bot.ts");
    process.exit(1);
  }

  runWeixinBot({ baseUrl, token }).catch(console.error);
}
