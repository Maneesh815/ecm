import { createApp, randomSecret } from './src/app.js';

const env = process.env;
let secret = env.JWT_SECRET;
if (!secret || secret === 'change-me') {
  if (env.NODE_ENV === 'production') {
    console.error('JWT_SECRET must be set to a long random string in production.');
    process.exit(1);
  }
  secret = randomSecret();
  console.warn('[warn] JWT_SECRET not set - using a temporary one. Logins reset on every restart.');
}

const { server } = createApp({
  dbPath: env.DB_PATH || './data/ecms.db',
  secret,
  corsOrigin: env.CORS_ORIGIN || '',
  seedDemo: env.SEED_DEMO_USERS !== 'false',
  trustProxy: env.TRUST_PROXY === 'true',
});

const port = Number(env.PORT) || 3000;
server.listen(port, () => console.log(`E-Courses running at http://localhost:${port}`));

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
