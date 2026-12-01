/** The suite opens fake sockets and needs no network: the WhatsApp Web version lookup fails at once, as it does offline. */
const real = globalThis.fetch;
globalThis.fetch = (input, init) =>
  String(input) === "https://web.whatsapp.com/sw.js" ? Promise.reject(new TypeError("no network in tests")) : real(input, init);
