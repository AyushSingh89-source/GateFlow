import { createClient } from "redis";
process.loadEnvFile();
const client = createClient({
  socket: {
    host: "127.0.0.1",
    port: Number(process.env.REDIS_PORT ?? 56379),
    reconnectStrategy: false,
  },
});
await client.connect();
try {
  console.log(
    "Public cache generation",
    await client.incr("gf:public:generation"),
  );
} finally {
  client.destroy();
}
