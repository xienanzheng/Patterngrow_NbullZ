import { getBrokerPortal, startBrokerSignIn } from '../services/api.js';

/** Goes to the page whose address the server gives. It takes the place of this one. */
async function goTo(answer) {
  const { url } = await answer;
  window.location.assign(url);
}

export const goToSignIn = (broker, token) => goTo(startBrokerSignIn(broker, token));

/** To the page of SnapTrade where a brokerage is added, or repaired when `reconnect` names its connection. */
export const goToSnapTrade = (reconnect, token) => goTo(getBrokerPortal('snaptrade', reconnect, token));
