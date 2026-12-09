import { webcrypto } from "node:crypto";

export const ACCESS_AUD = "406f05b4c16d920b757e84bdaea69bb79b96260f263de8f1a86c618ebbe8839a";
export const ACCESS_TEAM = "falling-mountain-3235.cloudflareaccess.com";
export const SERVICE_CLIENT_ID = "amphetamin-machine-test.access";
const now = Math.floor(Date.now() / 1000);
const pair = await webcrypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"]
);
const jwk = { ...(await webcrypto.subtle.exportKey("jwk", pair.publicKey)), kid: "shared-test-key", alg: "RS256", use: "sig" };
const b64url = value => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const header = b64url({ alg: "RS256", typ: "JWT", kid: "shared-test-key" });
const payload = b64url({
  iss: `https://${ACCESS_TEAM}`,
  aud: ACCESS_AUD,
  exp: now + 3600,
  nbf: now - 30,
  common_name: SERVICE_CLIENT_ID
});
const signingInput = `${header}.${payload}`;
const signature = await webcrypto.subtle.sign(
  { name: "RSASSA-PKCS1-v1_5" },
  pair.privateKey,
  new TextEncoder().encode(signingInput)
);
export const accessHeaders = {
  "Cf-Access-Jwt-Assertion": `${signingInput}.${Buffer.from(signature).toString("base64url")}`
};
export const accessContext = { access: { aud: ACCESS_AUD } };
export const accessEnv = {
  AMPHETAMIN_ACCESS_AUD: ACCESS_AUD,
  AMPHETAMIN_ACCESS_TEAM_DOMAIN: ACCESS_TEAM,
  AMPHETAMIN_SERVICE_TOKEN_CLIENT_ID: SERVICE_CLIENT_ID
};
export function installAccessJwks(t) {
  t.mock.method(globalThis, "fetch", async url => {
    if (String(url) !== `https://${ACCESS_TEAM}/cdn-cgi/access/certs`) {
      throw new Error("unexpected test fetch target");
    }
    return Response.json({ keys: [jwk] });
  });
}
