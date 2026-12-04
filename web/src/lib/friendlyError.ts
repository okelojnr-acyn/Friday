import { toast } from "../ui/feedback";

type Friendly = { title: string; text: string; tone: "warn" | "error" };

/** Plain words for the failures whose server text means nothing to a person.
 * 400/404/409/422 are left alone: their text says what to fix and the
 * screen shows it beside the button. 401 has its own sign-in path. */
export function friendlyError(status: number): Friendly | null {
  if (status === 0)
    return { title: "Couldn't reach Friday", text: "That wasn't saved. Check your connection and try again.", tone: "warn" };
  if (status === 403)
    return { title: "Not allowed", text: "Your role can't do that. Ask the owner or an admin.", tone: "error" };
  if (status === 429)
    return { title: "Slow down a little", text: "Too many tries in a row. Wait a moment, then try again.", tone: "warn" };
  if (status === 502 || status === 503 || status === 504)
    return { title: "Friday is busy", text: "It may be restarting or updating. Give it a minute and try again.", tone: "warn" };
  if (status >= 500)
    return { title: "Something went wrong", text: "That's on our side, not yours. Try again; if it keeps happening, tell support.", tone: "error" };
  return null;
}

// One popup per kind per few seconds: a page that fires six reads at a
// failing server shouldn't stack six identical notes.
const lastShown = new Map<string, number>();

export function notifyFailure(status: number, now = Date.now()) {
  const f = friendlyError(status);
  if (!f) return;
  if (now - (lastShown.get(f.title) ?? 0) < 8000) return;
  lastShown.set(f.title, now);
  toast(f.text, f.tone, f.title);
}
