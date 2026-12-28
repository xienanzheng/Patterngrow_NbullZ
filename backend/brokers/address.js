/** Where the practice brokers of dev/fakeBrokers.js listen, or null when the real ones are asked. */
function readTestServer() {
  const setting = process.env.BROKER_TEST_SERVER;
  const { protocol, hostname, origin } = URL.parse(setting) ?? {};
  const isHere = protocol === 'http:' && ['localhost', '127.0.0.1'].includes(hostname);
  if (isHere && !process.env.VERCEL) return origin;
  if (setting) {
    console.warn('BROKER_TEST_SERVER is filled in but not used, so this server asks the real brokers. It has to begin with http://localhost or http://127.0.0.1, and Vercel never uses it.');
  }
  return null;
}

export const TEST_SERVER = readTestServer();

/**
 * Where to ask a broker: at its own address, or at the practice brokers of dev/fakeBrokers.js when BROKER_TEST_SERVER names them.
 * They only ever run on this computer, so any other server is ignored, and on Vercel every one is.
 */
export const brokerAddress = (address) => (TEST_SERVER ? address.replace('https:/', TEST_SERVER) : address);
