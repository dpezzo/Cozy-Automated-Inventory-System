import bcrypt from "bcryptjs";
import { getRepository, type UserRecord, type UserRole } from "../db";
import { ValidationError } from "../errors";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface CreateUserRequest {
  email: string;
  role: UserRole;
  displayName?: string | null;
  password?: string;
}

export async function listUsers(): Promise<UserRecord[]> {
  return getRepository().listUsers();
}

export async function createUser(input: CreateUserRequest, actorId: string): Promise<UserRecord> {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    throw new ValidationError("INVALID_EMAIL", "A valid email address is required.");
  }
  if (input.role !== "admin" && input.role !== "member") {
    throw new ValidationError("INVALID_ROLE", "role must be 'admin' or 'member'.");
  }
  const repo = getRepository();
  const existing = await repo.findUserByEmail(email);
  if (existing) {
    throw new ValidationError("EMAIL_IN_USE", "A user with that email already exists.");
  }
  const passwordHash = input.password ? await bcrypt.hash(input.password, 12) : null;
  const user = await repo.createUser({
    email,
    role: input.role,
    displayName: input.displayName ?? null,
    passwordHash,
  });
  await repo.insertAuditLog({
    actorId,
    action: "USER_CREATED",
    entityType: "user",
    entityId: user.id,
    details: { email: user.email, role: user.role },
  });
  return user;
}

export interface UpdateUserRequest {
  email?: string;
  role?: UserRole;
  isActive?: boolean;
  displayName?: string | null;
  password?: string;
  /** Any admin may set it (audit-logged); see standingApprovalService.ts. */
  isFinalApprover?: boolean;
}

/** Prevents an admin from demoting or deactivating their own account, which would lock everyone out with no admin left to fix it. */
function assertNotSelfLockout(targetId: string, actorId: string, patch: UpdateUserRequest): void {
  if (targetId !== actorId) return;
  if (patch.role === "member") {
    throw new ValidationError("SELF_DEMOTION_FORBIDDEN", "You cannot remove your own admin access.");
  }
  if (patch.isActive === false) {
    throw new ValidationError("SELF_DEACTIVATION_FORBIDDEN", "You cannot deactivate your own account.");
  }
}

export async function updateUser(targetId: string, patch: UpdateUserRequest, actorId: string): Promise<UserRecord> {
  assertNotSelfLockout(targetId, actorId, patch);
  const repo = getRepository();
  const existing = await repo.findUserById(targetId);
  if (!existing) {
    throw new ValidationError("USER_NOT_FOUND", "User not found.");
  }

  let email: string | undefined;
  if (patch.email !== undefined) {
    email = patch.email.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      throw new ValidationError("INVALID_EMAIL", "A valid email address is required.");
    }
    if (email !== existing.email) {
      const emailOwner = await repo.findUserByEmail(email);
      if (emailOwner && emailOwner.id !== targetId) {
        throw new ValidationError("EMAIL_IN_USE", "A user with that email already exists.");
      }
    }
  }

  let passwordHash: string | undefined;
  if (patch.password !== undefined) {
    if (patch.password.length < 8) {
      throw new ValidationError("PASSWORD_TOO_SHORT", "Password must be at least 8 characters.");
    }
    passwordHash = await bcrypt.hash(patch.password, 12);
  }

  const user = await repo.updateUser(targetId, {
    email,
    role: patch.role,
    isActive: patch.isActive,
    displayName: patch.displayName,
    passwordHash,
    isFinalApprover: patch.isFinalApprover,
  });
  await repo.insertAuditLog({
    actorId,
    action: "USER_UPDATED",
    entityType: "user",
    entityId: user.id,
    // Never log the raw password -- only whether it changed.
    details: { email: patch.email, role: patch.role, isActive: patch.isActive, displayName: patch.displayName, isFinalApprover: patch.isFinalApprover, passwordChanged: patch.password !== undefined },
  });
  return user;
}

export async function deactivateUser(targetId: string, actorId: string): Promise<void> {
  assertNotSelfLockout(targetId, actorId, { isActive: false });
  const repo = getRepository();
  const existing = await repo.findUserById(targetId);
  if (!existing) {
    throw new ValidationError("USER_NOT_FOUND", "User not found.");
  }
  await repo.deleteUser(targetId);
  await repo.insertAuditLog({
    actorId,
    action: "USER_DEACTIVATED",
    entityType: "user",
    entityId: targetId,
  });
}
