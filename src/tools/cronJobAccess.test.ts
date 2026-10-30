import { describe, expect, it } from "vitest";
import assert from "node:assert/strict";
import {
  canViewFull,
  canEdit,
  canDelete,
  canToggleShared,
  canRunNow,
  canToggleCreatorOnly,
  isPrivateTarget,
  scheduleRebind,
} from "./cronJobAccess.js";
import type { CronJob } from "../cronJobs.js";
import type { UserRole } from "../roles.js";

function makeJob(overrides: Partial<CronJob>): CronJob {
  const defaults: CronJob = {
    id: "test-job",
    cronExpression: "0 9 * * *",
    prompt: "test",
    createdBy: "U001",
    createdAt: new Date().toISOString(),
    enabled: true,
    timezone: "UTC",
  };
  return { ...defaults, ...overrides };
}

describe("cronJobAccess", () => {
  describe("canViewFull", () => {
    it("admin can view any job", () => {
      const admin = { userId: "U999", role: "admin" as UserRole };
      const job = makeJob({ createdBy: "U001" });
      assert.equal(canViewFull(job, admin), true);
    });

    it("owner can view any job", () => {
      const owner = { userId: "U999", role: "owner" as UserRole };
      const job = makeJob({ createdBy: "U001" });
      assert.equal(canViewFull(job, owner), true);
    });

    it("creator can view their own job", () => {
      const creator = { userId: "U001", role: "member" as UserRole };
      const job = makeJob({ createdBy: "U001" });
      assert.equal(canViewFull(job, creator), true);
    });

    it("non-creator cannot view unless editableByAnyone or pluginManaged", () => {
      const viewer = { userId: "U002", role: "member" as UserRole };
      const job = makeJob({ createdBy: "U001" });
      assert.equal(canViewFull(job, viewer), false);
    });

    it("anyone can view when editableByAnyone is true", () => {
      const viewer = { userId: "U002", role: "member" as UserRole };
      const job = makeJob({ createdBy: "U001", editableByAnyone: true });
      assert.equal(canViewFull(job, viewer), true);
    });

    it("anyone can view plugin-managed jobs", () => {
      const viewer = { userId: "U002", role: "member" as UserRole };
      const job = makeJob({
        createdBy: null,
        systemActor: "plugin:trivia",
        pluginManaged: true,
      });
      assert.equal(canViewFull(job, viewer), true);
    });

    it("non-admin cannot view creator-only job with editableByAnyone absent", () => {
      const viewer = { userId: "U002", role: "dev" as UserRole };
      const job = makeJob({ createdBy: "U001" });
      assert.equal(canViewFull(job, viewer), false);
    });

    it("member can view when editableByAnyone is true even if not creator", () => {
      const viewer = { userId: "U002", role: "member" as UserRole };
      const job = makeJob({
        createdBy: "U001",
        editableByAnyone: true,
      });
      assert.equal(canViewFull(job, viewer), true);
    });
  });

  describe("canEdit", () => {
    it("admin can edit any job", () => {
      const admin = { userId: "U999", role: "admin" as UserRole };
      const job = makeJob({ createdBy: "U001" });
      assert.equal(canEdit(job, admin), true);
    });

    it("owner can edit any job", () => {
      const owner = { userId: "U999", role: "owner" as UserRole };
      const job = makeJob({ createdBy: "U001" });
      assert.equal(canEdit(job, owner), true);
    });

    it("creator can edit their own job", () => {
      const creator = { userId: "U001", role: "member" as UserRole };
      const job = makeJob({ createdBy: "U001" });
      assert.equal(canEdit(job, creator), true);
    });

    it("non-creator cannot edit unless editableByAnyone is set", () => {
      const viewer = { userId: "U002", role: "dev" as UserRole };
      const job = makeJob({ createdBy: "U001" });
      assert.equal(canEdit(job, viewer), false);
    });

    it("anyone can edit when editableByAnyone is true", () => {
      const viewer = { userId: "U002", role: "member" as UserRole };
      const job = makeJob({ createdBy: "U001", editableByAnyone: true });
      assert.equal(canEdit(job, viewer), true);
    });

    it("pluginManaged does NOT grant edit permission to non-admins (differs from canViewFull)", () => {
      const viewer = { userId: "U002", role: "member" as UserRole };
      const job = makeJob({
        createdBy: null,
        systemActor: "plugin:trivia",
        pluginManaged: true,
      });
      assert.equal(canEdit(job, viewer), false);
    });

    it("admin can edit plugin-managed jobs", () => {
      const admin = { userId: "U999", role: "admin" as UserRole };
      const job = makeJob({
        createdBy: null,
        systemActor: "plugin:trivia",
        pluginManaged: true,
      });
      assert.equal(canEdit(job, admin), true);
    });

    it("non-admin cannot edit pluginManaged job even with editableByAnyone true", () => {
      const viewer = { userId: "U002", role: "member" as UserRole };
      const job = makeJob({
        createdBy: null,
        systemActor: "plugin:trivia",
        pluginManaged: true,
        editableByAnyone: true,
      });
      assert.equal(canEdit(job, viewer), false);
    });
  });

  describe("canEdit implies canViewFull", () => {
    const roles: UserRole[] = ["system", "owner", "admin", "dev", "member"];
    const flags = [undefined, false, true];
    for (const role of roles) {
      for (const isCreator of [true, false]) {
        for (const editableByAnyone of flags) {
          for (const pluginManaged of flags) {
            it(`role=${role} creator=${isCreator} shared=${editableByAnyone} plugin=${pluginManaged}`, () => {
              const viewer = { userId: "U002", role };
              const job = makeJob({
                createdBy: isCreator ? "U002" : "U001",
                editableByAnyone,
                pluginManaged,
              });
              expect(!canEdit(job, viewer) || canViewFull(job, viewer)).toBe(true);
            });
          }
        }
      }
    }
  });

  describe("scheduleRebind", () => {
    const creator = { userId: "U001", role: "member" as UserRole };
    const stranger = { userId: "U002", role: "member" as UserRole };
    const admin = { userId: "U999", role: "admin" as UserRole };

    it("re-binds on a prompt change by a non-creator and checks the current channel", () => {
      const job = makeJob({ channel: "C1" });
      assert.deepEqual(scheduleRebind(job, stranger, { prompt: "new" }), {
        rebind: true,
        accessCheckChannel: "C1",
      });
    });

    it("re-binds on a channel change by a non-creator and checks the new channel", () => {
      const job = makeJob({ channel: "C1" });
      assert.deepEqual(scheduleRebind(job, stranger, { channel: "C2" }), {
        rebind: true,
        accessCheckChannel: "C2",
      });
    });

    it("re-binds for an admin who is not the creator", () => {
      const job = makeJob({ channel: "C1" });
      assert.deepEqual(scheduleRebind(job, admin, { prompt: "new" }), {
        rebind: true,
        accessCheckChannel: "C1",
      });
    });

    it("re-binds a channelless job with no channel to check", () => {
      const job = makeJob({ channel: undefined });
      assert.deepEqual(scheduleRebind(job, stranger, { prompt: "new" }), {
        rebind: true,
        accessCheckChannel: undefined,
      });
    });

    it("does not re-bind when the prompt and channel are resubmitted unchanged", () => {
      const job = makeJob({ channel: "C1", prompt: "same" });
      assert.deepEqual(scheduleRebind(job, stranger, { prompt: "same", channel: "C1" }), {
        rebind: false,
        accessCheckChannel: undefined,
      });
    });

    it("does not re-bind when neither prompt nor channel is supplied", () => {
      const job = makeJob({ channel: "C1" });
      assert.deepEqual(scheduleRebind(job, stranger, {}), {
        rebind: false,
        accessCheckChannel: undefined,
      });
    });

    it("does not re-bind the creator's own edit, but checks a new channel", () => {
      const job = makeJob({ channel: "C1" });
      assert.deepEqual(scheduleRebind(job, creator, { prompt: "new" }), {
        rebind: false,
        accessCheckChannel: undefined,
      });
      assert.deepEqual(scheduleRebind(job, creator, { channel: "C2" }), {
        rebind: false,
        accessCheckChannel: "C2",
      });
    });

    it("never re-binds a plugin-managed job, but checks a new channel", () => {
      const job = makeJob({ channel: "C1", createdBy: null, pluginManaged: true });
      assert.deepEqual(scheduleRebind(job, admin, { prompt: "new" }), {
        rebind: false,
        accessCheckChannel: undefined,
      });
      assert.deepEqual(scheduleRebind(job, admin, { channel: "C2" }), {
        rebind: false,
        accessCheckChannel: "C2",
      });
    });

    it("never re-binds a core system job", () => {
      const job = makeJob({ channel: "C1", createdBy: null, systemActor: "memory" });
      assert.deepEqual(scheduleRebind(job, admin, { prompt: "new" }), {
        rebind: false,
        accessCheckChannel: undefined,
      });
    });
  });

  describe("canToggleShared", () => {
    it("admin can toggle shared on any channel-targeted job", () => {
      const admin = { userId: "U999", role: "admin" as UserRole };
      const job = makeJob({ createdBy: "U001", channel: "C123456789" });
      assert.equal(canToggleShared(job, admin), true);
    });

    it("owner can toggle shared on any channel-targeted job", () => {
      const owner = { userId: "U999", role: "owner" as UserRole };
      const job = makeJob({ createdBy: "U001", channel: "C123456789" });
      assert.equal(canToggleShared(job, owner), true);
    });

    it("creator can toggle shared on their own channel-targeted job", () => {
      const creator = { userId: "U001", role: "member" as UserRole };
      const job = makeJob({ createdBy: "U001", channel: "C123456789" });
      assert.equal(canToggleShared(job, creator), true);
    });

    it("non-creator cannot toggle shared on channel-targeted job", () => {
      const viewer = { userId: "U002", role: "dev" as UserRole };
      const job = makeJob({ createdBy: "U001", channel: "C123456789" });
      assert.equal(canToggleShared(job, viewer), false);
    });

    it("non-creator cannot toggle shared even on editableByAnyone channel-targeted job", () => {
      const viewer = { userId: "U002", role: "dev" as UserRole };
      const job = makeJob({ createdBy: "U001", channel: "C123456789", editableByAnyone: true });
      assert.equal(canToggleShared(job, viewer), false);
    });

    it("stranger cannot toggle shared on private job (DM channel)", () => {
      const viewer = { userId: "U002", role: "dev" as UserRole };
      const job = makeJob({ createdBy: "U001", channel: "D123456789" });
      assert.equal(canToggleShared(job, viewer), false);
    });

    it("owner cannot toggle shared on their own DM-targeted job", () => {
      const creator = { userId: "U001", role: "member" as UserRole };
      const job = makeJob({ createdBy: "U001", channel: "D123456789" });
      assert.equal(canToggleShared(job, creator), false);
    });

    it("admin cannot toggle shared on DM-targeted job", () => {
      const admin = { userId: "U999", role: "admin" as UserRole };
      const job = makeJob({ createdBy: "U001", channel: "D123456789" });
      assert.equal(canToggleShared(job, admin), false);
    });

    it("creator cannot toggle shared on channelless non-plugin job", () => {
      const creator = { userId: "U001", role: "member" as UserRole };
      const job = makeJob({ createdBy: "U001", channel: undefined, pluginManaged: undefined });
      assert.equal(canToggleShared(job, creator), false);
    });
  });

  describe("canRunNow", () => {
    const creator = { userId: "U001", role: "member" as UserRole };
    const admin = { userId: "U999", role: "admin" as UserRole };
    const editor = { userId: "U002", role: "member" as UserRole };

    it("follows canEdit when creatorOnlyRun is off", () => {
      const job = makeJob({ channel: "C1", editableByAnyone: true });
      expect([canRunNow(job, creator), canRunNow(job, admin), canRunNow(job, editor)]).toEqual([
        true,
        true,
        true,
      ]);
    });

    it("lets only the creator run a creatorOnlyRun job", () => {
      const job = makeJob({ channel: "C1", creatorOnlyRun: true });
      expect([canRunNow(job, creator), canRunNow(job, admin)]).toEqual([true, false]);
    });

    it("refuses a shared editor on a creatorOnlyRun job, who can still edit it", () => {
      const job = makeJob({ channel: "C1", editableByAnyone: true, creatorOnlyRun: true });
      expect([canRunNow(job, editor), canEdit(job, editor)]).toEqual([false, true]);
    });

    it("refuses a non-editor even when creatorOnlyRun is off", () => {
      const job = makeJob({ channel: "C1" });
      expect(canRunNow(job, editor)).toBe(false);
    });

    it("lets an admin run a system job", () => {
      const job = makeJob({ createdBy: null, systemActor: "plugin:trivia", pluginManaged: true });
      expect(canRunNow(job, admin)).toBe(true);
    });

    it("ignores a creatorOnlyRun flag on a job without a creator", () => {
      const job = makeJob({
        createdBy: null,
        systemActor: "plugin:trivia",
        pluginManaged: true,
        creatorOnlyRun: true,
      });
      expect(canRunNow(job, admin)).toBe(true);
    });
  });

  describe("canToggleCreatorOnly", () => {
    it("allows the creator only", () => {
      const job = makeJob({ channel: "C1", editableByAnyone: true });
      expect([
        canToggleCreatorOnly(job, { userId: "U001", role: "member" }),
        canToggleCreatorOnly(job, { userId: "U999", role: "admin" }),
        canToggleCreatorOnly(job, { userId: "U002", role: "member" }),
      ]).toEqual([true, false, false]);
    });

    it("refuses everyone on a system job", () => {
      const job = makeJob({ createdBy: null, systemActor: "plugin:trivia", pluginManaged: true });
      expect(canToggleCreatorOnly(job, { userId: "U999", role: "owner" })).toBe(false);
    });
  });

  describe("canRemove", () => {
    it("admin can always remove", () => {
      const admin = { userId: "U999", role: "admin" as UserRole };
      const job = makeJob({ createdBy: "U001" });
      assert.equal(canDelete(job, admin), true);
    });

    it("owner can always remove", () => {
      const owner = { userId: "U999", role: "owner" as UserRole };
      const job = makeJob({ createdBy: "U001" });
      assert.equal(canDelete(job, owner), true);
    });

    it("creator can remove their own job", () => {
      const creator = { userId: "U001", role: "member" as UserRole };
      const job = makeJob({ createdBy: "U001" });
      assert.equal(canDelete(job, creator), true);
    });

    it("non-creator CANNOT remove even with editableByAnyone true", () => {
      const viewer = { userId: "U002", role: "dev" as UserRole };
      const job = makeJob({ createdBy: "U001", editableByAnyone: true });
      assert.equal(canDelete(job, viewer), false);
    });

    it("non-creator CANNOT remove plugin-managed jobs", () => {
      const viewer = { userId: "U002", role: "dev" as UserRole };
      const job = makeJob({
        createdBy: null,
        systemActor: "plugin:trivia",
        pluginManaged: true,
      });
      assert.equal(canDelete(job, viewer), false);
    });

    it("member cannot remove a creator-only job", () => {
      const viewer = { userId: "U002", role: "member" as UserRole };
      const job = makeJob({ createdBy: "U001" });
      assert.equal(canDelete(job, viewer), false);
    });
  });

  describe("isPrivateTarget", () => {
    it("DM-targeted jobs (D prefix) are private", () => {
      const job = makeJob({ channel: "D123456789" });
      assert.equal(isPrivateTarget(job), true);
    });

    it("channelless non-plugin jobs are private", () => {
      const job = makeJob({ channel: undefined, pluginManaged: undefined });
      assert.equal(isPrivateTarget(job), true);
    });

    it("channelless plugin-managed jobs are NOT private", () => {
      const job = makeJob({
        channel: undefined,
        createdBy: null,
        systemActor: "plugin:trivia",
        pluginManaged: true,
      });
      assert.equal(isPrivateTarget(job), false);
    });

    it("public channel jobs (C prefix) are NOT private", () => {
      const job = makeJob({ channel: "C123456789" });
      assert.equal(isPrivateTarget(job), false);
    });

    it("private channel jobs (G prefix) are NOT private", () => {
      const job = makeJob({ channel: "G123456789" });
      assert.equal(isPrivateTarget(job), false);
    });
  });
});
