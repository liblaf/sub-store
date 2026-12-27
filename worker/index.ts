import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";

import { MAX_UPLOAD_BYTES } from "@/lib/core/snapshot";

import { serveProvider } from "./routes/provider";
import { serveSubscription } from "./routes/subscribe";
import { uploadArtifacts, uploadProvider } from "./routes/upload";

const app = new Hono<{ Bindings: Env }>();
app.onError((error, c) =>
  error instanceof HTTPException
    ? error.getResponse()
    : c.text("Internal Server Error", 500),
);
app.get("/proxy-providers/:id/mihomo.yaml", serveProvider);
app.get("/subs/:id/:filename", serveSubscription);
app.use(
  "/api/*",
  async (c, next): Promise<Response | void> => {
    if (!c.env.SUB_STORE_API_TOKEN) return c.text("Unauthorized", 401);
    return bearerAuth<{ Bindings: Env }>({ token: c.env.SUB_STORE_API_TOKEN })(
      c,
      next,
    );
  },
  bodyLimit({ maxSize: MAX_UPLOAD_BYTES }),
);
app.put("/api/proxy-providers/:id", uploadProvider);
app.put("/api/profiles/:id/artifacts", uploadArtifacts);

export default app;
