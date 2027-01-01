// Which read routes a signed-in person may call with the sign-in cookie (D-141). It is every GET
// route of the contract table except these. The list is here, and not in `app.ts` or in the
// contract table, so both can read it without one importing the other.
//
// `GET /v1/account/limits` is for a key: it says what the key may do, and a person has no key.
export const PERSON_READ_EXCLUDED: readonly string[] = ["/v1/account/limits"];

// `path` is the path of the route in the contract style, such as `/v1/emails/{id}`.
export function isPersonReadable(method: string, path: string): boolean {
  return method.toLowerCase() === "get" && !PERSON_READ_EXCLUDED.includes(path);
}

// A call that changes something, with the sign-in cookie (D-146). It is every method but the reads.
// The role gives the write scopes (`writerFor` in core) and core still checks each one, so a role
// that lacks a scope gets `403 missing_scope`. `OPTIONS` and `HEAD` never change anything.
export function isPersonWritable(method: string): boolean {
  return !["get", "head", "options"].includes(method.toLowerCase());
}
