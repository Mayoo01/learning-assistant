
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // CORS for browser-based setup tools
    const corsHeaders = {
      "Access-Control-Allow-Origin": "https://hoppscotch.io",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers":
        "Content-Type, X-Setup-Secret"
    };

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

    // Temporary protected webhook setup
    if (
      url.pathname === "/setup-webhook" &&
      request.method === "POST"
    ) {
      if (
        request.headers.get("X-Setup-Secret") !==
        env.TELEGRAM_WEBHOOK_SECRET
      ) {
        return Response.json(
          { error: "Unauthorized" },
          { status: 401, headers: corsHeaders }
        );
      }

      if (!env.TELEGRAM_BOT_TOKEN) {
        return Response.json(
          { error: "Bot token missing" },
          { status: 500, headers: corsHeaders }
        );
      }

      const webhookUrl =
        `${url.origin}/telegram/webhook`;

      const response = await fetch(
        `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setWebhook`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            url: webhookUrl,
            secret_token: env.TELEGRAM_WEBHOOK_SECRET,
            allowed_updates: ["message"]
          })
        }
      );

      const result = await response.json();

      return Response.json(result, {
        status: response.ok ? 200 : 502,
        headers: corsHeaders
      });
    }

    // Telegram webhook handler
    if (
      url.pathname === "/telegram/webhook" &&
      request.method === "POST"
    ) {
      const receivedSecret = request.headers.get(
        "X-Telegram-Bot-Api-Secret-Token"
      );

      if (
        receivedSecret !== env.TELEGRAM_WEBHOOK_SECRET
      ) {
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

        const telegramResponse = await fetch(
          `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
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
