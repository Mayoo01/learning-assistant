// Learning Assistant Core — src/index.js

const BUILD_ID = "2026-12-01-c";

// Satu sumber kebenaran: dipakai untuk setWebhook DAN untuk route penerima update
const WEBHOOK_PATH = "/telegram/webhook";

// Diagnostik dianggap nonaktif bila DIAG_TOKEN lebih pendek dari ini
const MIN_DIAG_TOKEN_LENGTH = 16;

const clean = (v) => (typeof v === "string" ? v.trim() : "");

// Perbandingan waktu-konstan; string kosong tidak pernah dianggap cocok
async function safeEqual(a, b) {
  if (!a || !b) return false;
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b))
  ]);
  const ax = new Uint8Array(x);
  const ay = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < ax.length; i++) diff |= ax[i] ^ ay[i];
  return diff === 0;
}

// Pagar terakhir: teks dari pihak luar tidak boleh membawa token/secret,
// dan panjangnya dibatasi.
function redact(text, secrets) {
  let out = String(text ?? "");
  for (const s of secrets) {
    if (s && s.length >= 6) out = out.split(s).join("[redacted]");
  }
  return out.slice(0, 200);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // CORS for browser-based setup tools
    const corsHeaders = {
      "Access-Control-Allow-Origin": "https://hoppscotch.io",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers":
        "Content-Type, X-Setup-Secret, X-Diag-Token"
    };

    // Secret dibersihkan dari spasi/newline tak sengaja (umum saat paste di HP)
    const webhookSecret = clean(env.TELEGRAM_WEBHOOK_SECRET);
    const botToken = clean(env.TELEGRAM_BOT_TOKEN);
    const diagToken = clean(env.DIAG_TOKEN);

    // Diagnostik hanya hidup bila DIAG_TOKEN ada dan cukup panjang
    const diagEnabled = diagToken.length >= MIN_DIAG_TOKEN_LENGTH;

    // Satu-satunya pintu masuk ke segala hal yang bersifat diagnostik
    const isDiagAuthorized = async () =>
      diagEnabled &&
      (await safeEqual(clean(request.headers.get("X-Diag-Token")), diagToken));

    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: corsHeaders
      });
    }

    // Health check
    if (url.pathname === "/health") {
      return Response.json({
        status: "online",
        project: "Learning Assistant",
        version: "1.0.0"
      });
    }

    // Diagnostik terkunci: 404 jika nonaktif, 401 tanpa X-Diag-Token yang benar.
    // Hanya boolean/angka/path — tidak pernah nilai secret atau token.
    if (
      diagEnabled &&
      url.pathname === "/diag" &&
      request.method === "GET"
    ) {
      if (!(await isDiagAuthorized())) {
        return Response.json(
          { error: "Unauthorized" },
          { status: 401, headers: corsHeaders }
        );
      }

      const rawSecret =
        typeof env.TELEGRAM_WEBHOOK_SECRET === "string"
          ? env.TELEGRAM_WEBHOOK_SECRET
          : null;
      const rawHeader = request.headers.get("X-Setup-Secret");

      const report = {
        build: BUILD_ID,
        webhookPath: WEBHOOK_PATH,
        secret: {
          configured: webhookSecret.length > 0,
          length: rawSecret ? rawSecret.length : 0,
          hasEdgeWhitespace:
            rawSecret !== null && rawSecret !== rawSecret.trim(),
          telegramSafeCharset: /^[A-Za-z0-9_-]{1,256}$/.test(webhookSecret)
        },
        header: {
          present: rawHeader !== null,
          length: rawHeader ? rawHeader.length : 0
        },
        comparison: {
          exactMatch:
            rawSecret !== null && rawHeader !== null && rawSecret === rawHeader,
          trimmedMatch:
            webhookSecret.length > 0 && webhookSecret === clean(rawHeader)
        },
        botTokenConfigured: botToken.length > 0
      };

      // Opsional: /diag?webhook=1 → status webhook di Telegram.
      // Ada di dalam blok terkunci ini; hanya path & status yang dikembalikan.
      if (url.searchParams.get("webhook") === "1") {
        try {
          const infoRes = await fetch(
            `https://api.telegram.org/bot${botToken}/getWebhookInfo`
          );
          const info = (await infoRes.json()).result || {};
          let registeredPath = null;
          try {
            registeredPath = new URL(info.url).pathname;
          } catch {}

          report.webhook = {
            registered: !!info.url,
            path: registeredPath,
            pathMatchesRoute: registeredPath === WEBHOOK_PATH,
            urlMatchesThisWorker: info.url === `${url.origin}${WEBHOOK_PATH}`,
            pendingUpdates: info.pending_update_count ?? null,
            lastErrorDate: info.last_error_date ?? null,
            lastErrorMessage: info.last_error_message
              ? redact(info.last_error_message, [botToken, webhookSecret])
              : null
          };
        } catch {
          report.webhook = { error: "gagal menghubungi Telegram" };
        }
      }

      return Response.json(report, { headers: corsHeaders });
    }

    // Temporary protected webhook setup
    if (
      url.pathname === "/setup-webhook" &&
      request.method === "POST"
    ) {
      if (!webhookSecret) {
        return Response.json(
          { error: "Webhook secret missing" },
          { status: 500, headers: corsHeaders }
        );
      }

      const providedSecret = clean(request.headers.get("X-Setup-Secret"));

      if (!(await safeEqual(providedSecret, webhookSecret))) {
        // "reason" hanya diberikan kepada pemegang X-Diag-Token yang valid
        const body = (await isDiagAuthorized())
          ? {
              error: "Unauthorized",
              reason: providedSecret
                ? "value_mismatch"
                : "header_missing_or_empty"
            }
          : { error: "Unauthorized" };

        return Response.json(body, { status: 401, headers: corsHeaders });
      }

      if (!botToken) {
        return Response.json(
          { error: "Bot token missing" },
          { status: 500, headers: corsHeaders }
        );
      }

      // Telegram hanya menerima A-Z a-z 0-9 _ - untuk secret_token
      if (!/^[A-Za-z0-9_-]{1,256}$/.test(webhookSecret)) {
        return Response.json(
          { error: "Webhook secret has unsupported characters" },
          { status: 500, headers: corsHeaders }
        );
      }

      const webhookUrl =
        `${url.origin}${WEBHOOK_PATH}`;

      let telegramOk = false;
      let result = {};

      try {
        const response = await fetch(
          `https://api.telegram.org/bot${botToken}/setWebhook`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              url: webhookUrl,
              secret_token: webhookSecret,
              allowed_updates: ["message"]
            })
          }
        );

        telegramOk = response.ok;
        result = await response.json();
      } catch {
        return Response.json(
          { ok: false, error: "Failed to reach Telegram" },
          { status: 502, headers: corsHeaders }
        );
      }

      // Hanya informasi yang diperlukan, bukan seluruh respons Telegram
      return Response.json(
        {
          ok: result.ok === true,
          description: result.description
            ? redact(result.description, [botToken, webhookSecret])
            : null,
          webhook_path: WEBHOOK_PATH
        },
        {
          status: telegramOk ? 200 : 502,
          headers: corsHeaders
        }
      );
    }

    // Telegram webhook handler
    if (
      url.pathname === WEBHOOK_PATH &&
      request.method === "POST"
    ) {
      if (!webhookSecret) {
        return new Response("Server misconfigured", {
          status: 500
        });
      }

      const receivedSecret = clean(
        request.headers.get("X-Telegram-Bot-Api-Secret-Token")
      );

      if (!(await safeEqual(receivedSecret, webhookSecret))) {
        return new Response("Unauthorized", {
          status: 401
        });
      }

      const update = await request.json();
      const message = update.message;

      if (message?.text && message?.chat?.id) {
        let reply;

        if (message.text === "/start") {
          reply =
            "Welcome to Learning Assistant!\n\n" +
            "Your learning assistant is now online.";
        } else {
          reply =
            "Pesan diterima!\n\n" +
            "Learning Assistant sedang dalam tahap pengembangan.\n\n" +
            "Pesan kamu: " + message.text;
        }

        let telegramResponse;

        try {
          telegramResponse = await fetch(
            `https://api.telegram.org/bot${botToken}/sendMessage`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json"
              },
              body: JSON.stringify({
                chat_id: message.chat.id,
                text: reply
              })
            }
          );
        } catch {
          return new Response("Telegram API error", {
            status: 502
          });
        }

        if (!telegramResponse.ok) {
          return new Response("Telegram API error", {
            status: 502
          });
        }
      }

      return Response.json({ ok: true });
    }

    // Root endpoint
    if (url.pathname === "/") {
      return new Response(
        "Learning Assistant Core is running."
      );
    }

    return Response.json(
      { error: "Endpoint not found" },
      { status: 404 }
    );
  }
};
