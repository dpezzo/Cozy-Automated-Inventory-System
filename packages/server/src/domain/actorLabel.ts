import { getRepository } from "../db";

const AUTOPILOT_EMAIL = "autopilot@service.invalid";

/**
 * Turns a user id into what people see next to a file or run: "Autopilot" for
 * the mailbox / scheduled downloads, otherwise the person's name (or the part
 * of their email before the @). Null when the id is unknown.
 */
export async function actorLabeler(): Promise<(id: string | null | undefined) => string | null> {
  const users = new Map((await getRepository().listUsers()).map((u) => [u.id, u]));
  return (id) => {
    const u = id ? users.get(id) : undefined;
    if (!u) return null;
    return u.email === AUTOPILOT_EMAIL ? "Autopilot" : (u.displayName ?? u.email.split("@")[0]!);
  };
}
