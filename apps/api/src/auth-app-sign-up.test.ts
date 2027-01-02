import { describe, expect, it } from "vitest";
import { createAuthApp } from "./auth-app.js";

// How the door answers a refusal of sign-up (D-154). The library answers 403 with its own code.
const refuse = (code: string) =>
  Response.json({ code, message: "Library words that we do not show." }, { status: 403 });

async function signUp(handle: () => Response) {
  const app = createAuthApp({ handle: async () => handle() });
  const body = JSON.stringify({ name: "A", email: "a@example.org", password: "x".repeat(12) });
  const response = await app.request("/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(body.length) },
    body,
  });
  return {
    status: response.status,
    json: (await response.json()) as { error: Record<string, string> },
  };
}

describe("a refused sign-up", () => {
  it("answers 403 sign_up_closed with words that say what to do", async () => {
    const out = await signUp(() => refuse("SIGN_UP_CLOSED"));
    expect(out.status).toBe(403);
    expect(out.json.error.code).toBe("sign_up_closed");
    expect(out.json.error.message).toContain("invite");
    expect(out.json.error.message).not.toContain("Library words");
  });

  it("keeps 403 invalid_origin for any other 403", async () => {
    for (const code of ["INVALID_ORIGIN", "EMAIL_NOT_VERIFIED_X", "other"]) {
      const out = await signUp(() => refuse(code));
      expect(out.json.error.code, code).toBe("invalid_origin");
    }
  });

  it("does not take the code from a status that is not 403", async () => {
    const out = await signUp(() =>
      Response.json({ code: "SIGN_UP_CLOSED", message: "x" }, { status: 400 }),
    );
    expect(out.json.error.code).not.toBe("sign_up_closed");
  });
});
