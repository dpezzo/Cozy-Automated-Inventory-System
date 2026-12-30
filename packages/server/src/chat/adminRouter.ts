import express, { type NextFunction, type Request, type Response } from "express";
import type { ChatAdminStore } from "./adminStore";
import {
  getAlertEmails,
  getCapBufferUsd,
  getMonthlyCapUsd,
  getRetentionDays,
  isChatEnabled,
  setAlertEmails,
  setCapBufferUsd,
  setChatEnabled,
  setMonthlyCapUsd,
  setRetentionDays,
} from "./chatSettings";
import { convertReplitKnowledge, editableContentSchema } from "./content";
import { monthStartIso } from "./service";
import { contrastProblems, DEFAULT_STYLES, getStyle, isStyleCustomized, resetStyle, setStyle, StyleError } from "./style";
import type { ChatStore } from "./store";
import { CHAT_TARGETS, environmentOf, isChatTarget, storeOf, targetLabel, type ChatTarget } from "./targets";

export interface AdminUser {
  email: string;
  role: string;
  isFinalApprover: boolean;
}

export interface ChatAdminDeps {
  store: ChatStore;
  admin: ChatAdminStore;
  /** Finds the signed-in person. The route is mounted behind the hub's sign-in, so this is only the permission check. */
  resolveUser: (req: Request) => Promise<AdminUser | null>;
  now?: () => number;
  /** Tries one question against a version's content without saving a transcript. Absent when chat could not start. */
  testChat?: (target: ChatTarget, input: { contentJson: string; messages: unknown; key: string; modelName?: string }) => Promise<{ status: number; body: Record<string, unknown> }>;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHLY_CAP_CONFIRM = "MONTHLY CAP";

class Refusal extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Cale (final approver) and Darren (admin) are the only people who may use the chatbot screens. */
export function mayUseChatAdmin(user: AdminUser | null): boolean {
  return !!user && (user.role === "admin" || user.isFinalApprover);
}

function intParam(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export function createChatAdminRouter(deps: ChatAdminDeps) {
  const { store, admin } = deps;
  const now = deps.now ?? Date.now;
  const router = express.Router();
  router.use(express.json({ limit: "2mb" }));
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  // Permission gate: every chatbot admin route needs an allowed person.
  router.use(async (req, res, next) => {
    try {
      const user = await deps.resolveUser(req);
      if (!mayUseChatAdmin(user)) {
        res.status(403).json({ error: "FORBIDDEN", message: "Only Cale and Darren can use the chatbot screens." });
        return;
      }
      (req as Request & { chatUser?: AdminUser }).chatUser = user!;
      next();
    } catch (err) {
      next(err);
    }
  });

  const actorOf = (req: Request) => (req as Request & { chatUser?: AdminUser }).chatUser!.email;

  // Every route below works on exactly one target, taken from the URL and checked against the four known targets.
  function targetOf(req: Request): ChatTarget {
    const t = req.params.target;
    if (!isChatTarget(t)) throw new Refusal(404, "UNKNOWN_TARGET", "That is not one of the four chatbot targets.");
    return t;
  }

  /** Dangerous actions need the store and environment typed back, for example "ALPINE LIVE". */
  function requireConfirm(target: ChatTarget, body: Record<string, unknown>, alsoOnDev = true) {
    if (!alsoOnDev && environmentOf(target) === "dev") return;
    if (String(body.confirmTarget ?? "").trim().toUpperCase() !== targetLabel(target)) {
      throw new Refusal(400, "CONFIRM_REQUIRED", `Type ${targetLabel(target)} to confirm this change.`);
    }
  }

  const wrap =
    (fn: (req: Request, res: Response) => Promise<void>) =>
    (req: Request, res: Response, next: NextFunction) => {
      fn(req, res).catch((err) => {
        if (err instanceof Refusal) {
          res.status(err.status).json({ error: err.code, message: err.message });
          return;
        }
        next(err);
      });
    };

  router.get(
    "/targets",
    wrap(async (_req, res) => {
      const month = monthStartIso(now());
      const targets = [];
      for (const target of CHAT_TARGETS) {
        targets.push({
          target,
          label: targetLabel(target),
          store: storeOf(target),
          environment: environmentOf(target),
          enabled: await isChatEnabled(target),
          retentionDays: await getRetentionDays(target),
        });
      }
      res.json({ targets, monthlyCapUsd: await getMonthlyCapUsd(), spendThisMonthUsd: await store.spendSince(month) });
    }),
  );

  router.put(
    "/monthly-cap",
    wrap(async (req, res) => {
      if (String(req.body?.confirm ?? "").trim().toUpperCase() !== MONTHLY_CAP_CONFIRM) {
        throw new Refusal(400, "CONFIRM_REQUIRED", `Type ${MONTHLY_CAP_CONFIRM} to confirm this change.`);
      }
      const before = await getMonthlyCapUsd();
      const bufferBefore = await getCapBufferUsd();
      const emailsBefore = await getAlertEmails();
      let usd: number;
      let bufferUsd = bufferBefore;
      let alertEmails = emailsBefore;
      try {
        usd = await setMonthlyCapUsd(Number(req.body?.usd));
        if (req.body?.bufferUsd !== undefined) bufferUsd = await setCapBufferUsd(Number(req.body.bufferUsd));
        if (req.body?.alertEmails !== undefined) alertEmails = await setAlertEmails(req.body.alertEmails);
      } catch (err) {
        throw new Refusal(400, "INVALID_VALUE", err instanceof Error ? err.message : "Invalid amount.");
      }
      await store.audit("all", actorOf(req), "monthly-cap", `Changed the monthly AI spend cap from $${before} to $${usd}`);
      if (bufferUsd !== bufferBefore) await store.audit("all", actorOf(req), "cap-extra-room", `Changed the extra room past the cap from $${bufferBefore} to $${bufferUsd}`);
      if (alertEmails.join(",") !== emailsBefore.join(",")) await store.audit("all", actorOf(req), "alert-emails", `Changed who is emailed about chatbot spending: ${alertEmails.join(", ")}`);
      res.json({ monthlyCapUsd: usd, capBufferUsd: bufferUsd, alertEmails });
    }),
  );

  router.get(
    "/:target/overview",
    wrap(async (req, res) => {
      const target = targetOf(req);
      const since = new Date(now() - 30 * DAY_MS).toISOString();
      res.json({
        target,
        label: targetLabel(target),
        store: storeOf(target),
        environment: environmentOf(target),
        enabled: await isChatEnabled(target),
        retentionDays: await getRetentionDays(target),
        monthlyCapUsd: await getMonthlyCapUsd(),
        capBufferUsd: await getCapBufferUsd(),
        alertEmails: await getAlertEmails(),
        spendThisMonthUsd: await store.spendSince(monthStartIso(now())),
        last30Days: await admin.stats(target, since),
        topQuestions: await admin.topQuestions(target, since, 15),
        hasPublished: (await admin.latestPublished(target)) !== null,
        hasDraft: (await admin.latestDraft(target)) !== null,
      });
    }),
  );

  router.get(
    "/:target/conversations",
    wrap(async (req, res) => {
      const target = targetOf(req);
      const q = req.query;
      res.json(
        await admin.listConversations(target, {
          search: typeof q.search === "string" && q.search.trim() ? q.search.trim().slice(0, 200) : undefined,
          flaggedOnly: q.flagged === "1",
          contactOnly: q.contact === "1",
          limit: intParam(q.limit, 50, 1, 200),
          offset: intParam(q.offset, 0, 0, 1_000_000),
        }),
      );
    }),
  );

  router.get(
    "/:target/conversations/:id",
    wrap(async (req, res) => {
      const found = await admin.getConversation(targetOf(req), String(req.params.id));
      if (!found) throw new Refusal(404, "NOT_FOUND", "That conversation is not in this target.");
      res.json(found);
    }),
  );

  router.delete(
    "/:target/conversations/:id",
    wrap(async (req, res) => {
      const target = targetOf(req);
      requireConfirm(target, req.body ?? {});
      const id = String(req.params.id);
      if (!(await admin.deleteConversation(target, id))) throw new Refusal(404, "NOT_FOUND", "That conversation is not in this target.");
      await store.audit(target, actorOf(req), "delete-conversation", `Deleted conversation ${id}`);
      res.json({ ok: true });
    }),
  );

  router.post(
    "/:target/messages/:messageId/flag",
    wrap(async (req, res) => {
      const target = targetOf(req);
      const flagged = req.body?.flagged !== false;
      const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 500) || null : null;
      if (!(await admin.flagMessage(target, String(req.params.messageId), flagged, note))) {
        throw new Refusal(404, "NOT_FOUND", "That message is not in this target.");
      }
      res.json({ ok: true });
    }),
  );

  router.get(
    "/:target/content",
    wrap(async (req, res) => {
      const target = targetOf(req);
      res.json({
        published: await admin.latestPublished(target),
        draft: await admin.latestDraft(target),
        versions: await admin.listVersions(target, 50),
      });
    }),
  );

  router.get(
    "/:target/content/versions/:id",
    wrap(async (req, res) => {
      const version = await admin.getVersion(targetOf(req), String(req.params.id));
      if (!version) throw new Refusal(404, "NOT_FOUND", "That version is not in this target.");
      res.json(version);
    }),
  );

  router.put(
    "/:target/content/draft",
    wrap(async (req, res) => {
      const target = targetOf(req);
      const parsed = editableContentSchema.safeParse(req.body?.content);
      if (!parsed.success) {
        throw new Refusal(400, "INVALID_CONTENT", `The content is not valid: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
      }
      const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 300) : "";
      const id = await store.saveContentVersion({ target, status: "draft", content: JSON.stringify(parsed.data), note: note || undefined, createdBy: actorOf(req) });
      await store.audit(target, actorOf(req), "save-draft", note || "Saved a draft");
      res.json({ id });
    }),
  );

  /** Makes a version the live answer set by saving a copy of it as a new published version, so the history only ever grows. */
  async function publishCopy(req: Request, res: Response, action: "publish" | "restore") {
    const target = targetOf(req);
    requireConfirm(target, req.body ?? {}, false);
    const version = await admin.getVersion(target, String(req.body?.versionId ?? ""));
    if (!version) throw new Refusal(404, "NOT_FOUND", "That version is not in this target.");
    if (action === "publish" && version.status !== "draft") throw new Refusal(400, "NOT_A_DRAFT", "Only a draft can be published. Use restore for an old published version.");
    if (action === "restore" && version.status !== "published") throw new Refusal(400, "NOT_PUBLISHED", "Only a previously published version can be restored.");
    const note = action === "restore" ? `Restored version from ${version.createdAt}` : version.note ?? undefined;
    const id = await store.saveContentVersion({ target, status: "published", content: version.content, note, createdBy: actorOf(req) });
    await store.audit(target, actorOf(req), action, `${action === "restore" ? "Restored" : "Published"} version ${version.id} as ${id}`);
    res.json({ id });
  }

  /** The test box: asks the bot a question using the draft (or the published answers) and never saves a transcript. */
  router.post(
    "/:target/test-chat",
    wrap(async (req, res) => {
      const target = targetOf(req);
      if (!deps.testChat) throw new Refusal(503, "UNAVAILABLE", "Chat could not start on this server, so the test box is off.");
      const source = req.body?.source === "published" ? "published" : "draft";
      const version = source === "published" ? await admin.latestPublished(target) : await admin.latestDraft(target);
      if (!version) {
        throw new Refusal(409, "NO_VERSION", source === "draft" ? "There is no saved draft to try. Save a draft first, or test the published answers." : "Nothing has been published for this target yet.");
      }
      const modelName = typeof req.body?.model === "string" && req.body.model ? req.body.model : undefined;
      const result = await deps.testChat(target, { contentJson: version.content, messages: req.body?.messages, key: actorOf(req), modelName });
      if (result.status !== 200) {
        // The screens show `message`, so a refusal such as "no AI key yet" reads as a sentence rather than a status text.
        res.status(result.status).json({ error: "TEST_FAILED", message: String(result.body.error ?? "The test could not be run.") });
        return;
      }
      res.json({ ...result.body, tested: { source, versionId: version.id, savedAt: version.createdAt } });
    }),
  );

  /**
   * Turns an old Replit bot knowledge file into a DRAFT for this target. It never publishes, so it cannot change what
   * the bot says until someone reviews the draft and publishes it. The previous draft stays in the version history.
   */
  router.post(
    "/:target/content/import-replit",
    wrap(async (req, res) => {
      const target = targetOf(req);
      const knowledge = req.body?.knowledge;
      if (!knowledge || typeof knowledge !== "object" || Array.isArray(knowledge)) {
        throw new Refusal(400, "INVALID_FILE", "That file is not a bot knowledge file. Choose the alpine-knowledge.json file from the Replit export.");
      }
      let converted: ReturnType<typeof convertReplitKnowledge>;
      try {
        converted = convertReplitKnowledge(knowledge);
      } catch (e) {
        const why = e instanceof Error ? e.message.replace(/\s+/g, " ").slice(0, 200) : "unreadable";
        throw new Refusal(400, "INVALID_FILE", `That file could not be read as bot answers (${why}).`);
      }
      const { content, changes, phoneNumbersToConfirm } = converted;
      if (content.products.length === 0 && content.faqs.length === 0 && content.dataSheet.length === 0 && content.competitor.length === 0) {
        throw new Refusal(400, "EMPTY_FILE", "That file has no products, questions or facts in it, so nothing was imported.");
      }
      const note = typeof req.body?.note === "string" && req.body.note.trim() ? req.body.note.trim().slice(0, 300) : "Imported from a Replit knowledge file";
      const id = await store.saveContentVersion({ target, status: "draft", content: JSON.stringify(content), note, createdBy: actorOf(req) });
      const counts = { products: content.products.length, faqs: content.faqs.length, dataSheet: content.dataSheet.length, competitor: content.competitor.length };
      await store.audit(target, actorOf(req), "import-draft", `Imported ${counts.products} products, ${counts.faqs} FAQs into draft ${id}`);
      res.json({ id, counts, changes, phoneNumbersToConfirm });
    }),
  );

  router.post("/:target/content/publish", wrap((req, res) => publishCopy(req, res, "publish")));
  router.post("/:target/content/restore", wrap((req, res) => publishCopy(req, res, "restore")));

  /** Copies the published answers of the other store into this one as a draft only, never straight to live. */
  router.post(
    "/:target/content/copy-from",
    wrap(async (req, res) => {
      const target = targetOf(req);
      const from = req.body?.fromTarget;
      if (!isChatTarget(from) || storeOf(from) === storeOf(target)) {
        throw new Refusal(400, "INVALID_SOURCE", "Copy from a target of the other store.");
      }
      const source = await admin.latestPublished(from);
      if (!source) throw new Refusal(404, "NOTHING_TO_COPY", `${targetLabel(from)} has no published answers yet.`);
      const id = await store.saveContentVersion({ target, status: "draft", content: source.content, note: `Copied from ${targetLabel(from)}`, createdBy: actorOf(req) });
      await store.audit(target, actorOf(req), "copy-from", `Copied the published answers of ${targetLabel(from)} into a draft`);
      res.json({ id });
    }),
  );

  router.put(
    "/:target/settings",
    wrap(async (req, res) => {
      const target = targetOf(req);
      requireConfirm(target, req.body ?? {});
      const changes: string[] = [];
      if (typeof req.body?.enabled === "boolean") {
        const before = await isChatEnabled(target);
        await setChatEnabled(target, req.body.enabled);
        if (before !== req.body.enabled) changes.push(`Chat turned ${req.body.enabled ? "ON" : "OFF"}`);
      }
      if (req.body?.retentionDays !== undefined) {
        const before = await getRetentionDays(target);
        try {
          await setRetentionDays(target, Number(req.body.retentionDays));
        } catch (err) {
          throw new Refusal(400, "INVALID_VALUE", err instanceof Error ? err.message : "Invalid retention.");
        }
        if (before !== Number(req.body.retentionDays)) changes.push(`Kept chats changed from ${before} to ${Number(req.body.retentionDays)} days`);
      }
      for (const c of changes) await store.audit(target, actorOf(req), "settings", c);
      res.json({ enabled: await isChatEnabled(target), retentionDays: await getRetentionDays(target), changes });
    }),
  );


  // ---- Look: colors, font, name and greeting of the widget on each website. Each target has its own. ----
  router.get(
    "/:target/style",
    wrap(async (req, res) => {
      const target = targetOf(req);
      const style = await getStyle(target);
      res.json({ style, defaults: DEFAULT_STYLES[storeOf(target)], customized: await isStyleCustomized(target), problems: contrastProblems(style) });
    }),
  );

  async function saveStyle(req: Request, target: ChatTarget, input: unknown, action: string, detail: string) {
    requireConfirm(target, req.body ?? {}, false);
    try {
      const saved = await setStyle(target, input);
      await store.audit(target, actorOf(req), action, detail);
      return saved;
    } catch (err) {
      if (err instanceof StyleError) throw new Refusal(400, "INVALID_STYLE", err.message);
      throw err;
    }
  }

  router.put(
    "/:target/style",
    wrap(async (req, res) => {
      const target = targetOf(req);
      const before = await getStyle(target);
      const saved = await saveStyle(req, target, req.body?.style, "style", "Changed the look of the chat widget");
      const changed = (Object.keys(saved) as (keyof typeof saved)[]).filter((k) => saved[k] !== before[k]);
      if (changed.length > 0) await store.audit(target, actorOf(req), "style-fields", `Changed: ${changed.join(", ")}`);
      res.json({ style: saved });
    }),
  );

  router.post(
    "/:target/style/reset",
    wrap(async (req, res) => {
      const target = targetOf(req);
      requireConfirm(target, req.body ?? {}, false);
      await resetStyle(target);
      await store.audit(target, actorOf(req), "style-reset", "Put the chat widget look back to the default");
      res.json({ style: await getStyle(target) });
    }),
  );

  router.post(
    "/:target/style/copy-from",
    wrap(async (req, res) => {
      const target = targetOf(req);
      const from = req.body?.fromTarget;
      if (!isChatTarget(from) || from === target) throw new Refusal(400, "INVALID_SOURCE", "Pick a different target to copy the look from.");
      const source = await getStyle(from);
      const saved = await saveStyle(req, target, source, "style-copy", `Copied the look of ${targetLabel(from)}`);
      res.json({ style: saved });
    }),
  );

  router.get(
    "/:target/audit",
    wrap(async (req, res) => {
      res.json({ rows: await admin.listAudit(targetOf(req), intParam(req.query.limit, 100, 1, 500)) });
    }),
  );

  return router;
}
