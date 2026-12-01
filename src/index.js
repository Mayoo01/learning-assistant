export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({
        status: "online",
        project: "Learning Assistant",
        version: "1.0.0"
      });
    }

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
