window.SwaggerUIBundle({
  url: "/openapi.json",
  dom_id: "#swagger-ui",
  validatorUrl: null,
  persistAuthorization: false,
  deepLinking: true,
  docExpansion: "list",
  requestInterceptor(req) {
    if (!["GET", "HEAD"].includes((req.method ?? "GET").toUpperCase()))
      req.headers["X-GateFlow"] = "1";
    return req;
  },
});
