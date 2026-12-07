/** Dedicated bearer authentication for the MCP control surface. */
const encoder = new TextEncoder();

async function digest(value: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}

async function constantEqual(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all([digest(left), digest(right)]);
  let different = 0;
  for (let i = 0; i < a.length; i++) different |= a[i] ^ b[i];
  return different === 0;
}

/**
 * MCP has its own revocable credential. The REST/control-plane AGENT_TOKEN is
 * deliberately not accepted here, preventing a leaked MCP client credential
 * from granting access to the wider REST API (and vice versa).
 */
export async function mcpBearerAuthorized(request: Request, env: Env): Promise<boolean> {
  const match = request.headers.get('authorization')?.match(/^Bearer[ \t]+([^\s]+)$/i);
  const expected = env.MCP_AGENT_TOKEN;
  if (!match || typeof expected !== 'string' || expected.length < 32) return false;
  if (env.AGENT_TOKEN && await constantEqual(match[1], env.AGENT_TOKEN)) return false;
  return constantEqual(match[1], expected);
}
