import Test from 'supertest/lib/test.js';

// Fake credentials so supabaseClient.js module-level guard passes,
// and VERCEL=1 so importing index.js never calls app.listen in tests.
process.env.SUPABASE_URL = process.env.SUPABASE_URL ?? 'https://test-project.supabase.co';
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY ?? 'test-service-key';
process.env.VERCEL = '1';

// supertest opens a server on a random port of every address, then calls 127.0.0.1. The system may
// pick a port that another program (an editor, say) holds on 127.0.0.1 alone, and that program answers.
// Calling the IPv6 loopback reaches our own server.
const { serverAddress } = Test.prototype;
Test.prototype.serverAddress = function loopbackAddress(app, path) {
  const url = serverAddress.call(this, app, path);
  return app.address().family === 'IPv6' ? url.replace('127.0.0.1', '[::1]') : url;
};
