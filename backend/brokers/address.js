/**
 * Where to ask a broker: at its own address, or at the practice brokers of dev/fakeBrokers.js when BROKER_TEST_SERVER names them.
 * They only ever run on this computer, so any other server is ignored, and on Vercel every one is.
 */
export function brokerAddress(address) {
  const { protocol, hostname, origin } = URL.parse(process.env.BROKER_TEST_SERVER) ?? {};
  const isHere = protocol === 'http:' && ['localhost', '127.0.0.1'].includes(hostname);
  return isHere && !process.env.VERCEL ? address.replace('https:/', origin) : address;
}
