import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readableApiError } from "@/lib/api/error-message";

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("Seat Management invitation workflow", () => {
  const page = read("app/dashboard/seats/page.tsx");
  const route = read("app/api/admin/seats/invite/route.ts");
  const migration = read("supabase/migrations/20270109010000_seat_invitations_allow_unassigned_users.sql");
  const lifecycleMigration = read("supabase/migrations/20270110010000_seat_invitation_lifecycle.sql");
  const deactivateMigration = read("supabase/migrations/20270111010000_seat_deactivation_inactive_status.sql");
  const schemaFixture = read("tests/phase0/fixtures/catalog-public-tables.sql");
  const resendRoute = read("app/api/admin/seats/invitations/[id]/resend/route.ts");

  it("keeps Invite User available without plants or quota remaining and allows optional assignment", () => {
    expect(page).toContain("onClick={() => setModalOpen(true)}");
    expect(page).toContain("Plant assignment (optional)");
    expect(page).toContain("Production-line assignment (optional)");
    expect(page).not.toContain("form.plant_ids.length === 0");
    expect(page).toContain("line_ids: [] as string[]");
  });

  it("validates emails, roles, plant and line company scope, permission and seat entitlement", () => {
    expect(route).toContain("EMAIL_PATTERN.test(email)");
    expect(route).toContain("VALID_ROLES.has(role)");
    expect(route).toContain("Your role cannot invite users.");
    expect(route).toContain("Seat quota exceeded");
    expect(route).toContain("Duplicate invitation");
    expect(route).toContain('admin.rpc("get_company_entitlement_snapshot"');
    expect(route).toContain("resolved.companyId");
    expect(route).toContain('.eq("company_id", resolved.companyId).eq(\'status\', \'active\').in("id", plantIds)');
    expect(route).toContain('.eq("company_id", resolved.companyId).in("id", lineIds).eq("is_active", true)');
    expect(route).toContain('admin.rpc("create_seat_invitation_atomic"');
  });

  it("returns the stable invitation response and exposes a readable link after refresh", () => {
    expect(route).toContain('message: deliveryStatus === "sent" ? "Invitation sent successfully"');
    expect(route).toContain("invitationLink,");
    expect(page).toContain("payload.invitationLink || null");
    expect(page).toContain('setSuccess("Invitation sent successfully.")');
    expect(page).toContain("Copy invitation link");
    expect(page).toContain("Resend invitation");
    expect(route).toContain("invitationId: rpcPayload.invitation_id");
    expect(resendRoute).toContain("admin.rpc('resend_seat_invitation_atomic'");
    expect(page).toContain("await fetchData();\n      setModalOpen(false);");
    expect(page).toContain("readableApiError(payload,");
    expect(readableApiError({ error: { message: "Seat quota exceeded" } })).toBe("Seat quota exceeded");
    expect(readableApiError({ error: { code: "PGRST500" } })).toBe("Unable to send invitation");
  });

  it("keeps the atomic invitation and token flow while accepting unassigned seats", () => {
    expect(migration).toContain("pg_get_functiondef(routine)");
    expect(migration).toContain("p_plant_ids := ''{}''::uuid[]");
    expect(migration).toContain("Keep entitlement, duplicate-seat, token creation, and company locking behavior");
  });

  it("keeps revoked invites as history and excludes them from uniqueness and seat lifecycle", () => {
    expect(lifecycleMigration).toContain("DROP INDEX IF EXISTS public.seat_invitations_company_email_unique");
    expect(lifecycleMigration).toContain("WHERE status = 'pending'");
    expect(lifecycleMigration).toContain("status='deactivated'");
    expect(lifecycleMigration).toContain("UPDATE public.seat_line_assignments");
    expect(lifecycleMigration).toContain("UPDATE public.seat_plant_assignments SET status='active'");
    expect(lifecycleMigration).toContain("UPDATE public.seat_line_assignments SET status='active'");
    expect(lifecycleMigration).toContain("resend_seat_invitation_atomic");
    expect(page).toContain("payload.deliveryStatus === \"failed\"");
  });

  it("deactivates a seat with a status allowed by the deployed constraint", () => {
    expect(schemaFixture).toContain("seats_status_check");
    expect(schemaFixture).toContain("'pending'::text, 'active'::text, 'inactive'::text, 'revoked'::text");
    expect(deactivateMigration).toContain("SET status = 'inactive'");
    expect(deactivateMigration).not.toMatch(/UPDATE public\.seats\s+SET status = 'deactivated'/);
    expect(deactivateMigration).toContain("SET status = 'revoked'");
    expect(deactivateMigration).toContain("UPDATE public.seat_plant_assignments");
    expect(deactivateMigration).toContain("UPDATE public.seat_line_assignments");
    expect(deactivateMigration).toContain("'SEAT_DEACTIVATED'");
    expect(deactivateMigration).toContain("FOR UPDATE");
    expect(deactivateMigration).toContain("actor_seat.company_id = p_company_id");
  });
});
