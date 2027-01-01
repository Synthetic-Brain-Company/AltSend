import { type OutboxBucket, readFromTestOutbox } from "@altsend/email";
import { errorBody, statusFor } from "./errors.js";

// The read door of the test outbox (D-143): `GET /test/outbox/{message ID}` gives back the raw email
// that the queue Worker saved instead of sending it. The Worker mounts this door only when `ENV` is
// exactly `test` (see `index.ts`). In any other environment the path is an unknown route, the same as
// any other.
//
// It has no key, because a test environment holds made-up people only (CLAUDE.md, rule 6). It reads
// and changes nothing, and nothing is written to the activity log.
export const TEST_OUTBOX_PATH = "/test/outbox/";

export async function serveTestOutbox(request: Request, bucket: OutboxBucket): Promise<Response> {
  if (request.method !== "GET") {
    return Response.json(
      errorBody({
        code: "method_not_allowed",
        message: "This route only answers GET. Use GET.",
      }),
      { status: statusFor("method_not_allowed"), headers: { Allow: "GET" } },
    );
  }
  const messageId = new URL(request.url).pathname.slice(TEST_OUTBOX_PATH.length);
  const mime = await readFromTestOutbox(bucket, messageId);
  if (mime === null) {
    return Response.json(
      errorBody({
        code: "message_not_found",
        message: "No email with this ID in the test outbox. Check the ID and try again.",
        field: "id",
      }),
      { status: statusFor("message_not_found"), headers: { "Cache-Control": "no-store" } },
    );
  }
  return new Response(mime, {
    status: 200,
    headers: { "Content-Type": "message/rfc822", "Cache-Control": "no-store" },
  });
}
